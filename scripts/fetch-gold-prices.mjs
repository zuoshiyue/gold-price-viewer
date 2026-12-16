#!/usr/bin/env node
/**
 * 抓取 CLI：抓上游 → 清洗 → 自检 → 与既有快照合并 → 原子写 data/gold-prices.json。
 *
 * 用法：
 *   node scripts/fetch-gold-prices.mjs            # 抓取并写入 data/gold-prices.json
 *   node scripts/fetch-gold-prices.mjs --dry-run  # 只打印摘要，不写文件
 *   node scripts/fetch-gold-prices.mjs --out <path>
 *
 * 失败保护（命中任一 → 不写文件、保留旧快照、退出码非 0）：
 *   1. 必需序列（6 条参考序列）清洗后点数不足或语义自检不过
 *   2. 某序列抓不到且本地也没有历史可沿用
 *   3. 上游单位与静态表不一致（说明 code 写错或上游换了品种）
 *   4. 品牌价与 Au99.99 的比值越界
 *   5. 合并后体积超预算
 *
 * 单序列降级（非必需序列抓失败或自检不过）→ 沿用既有快照的数据并记入 meta.staleSeries。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { SERIES, SERIES_BY_ID, BASELINE_ID } from './lib/series.mjs';
import { fetchKDataList, fetchRealTimeNamed, fetchTencentLive } from './lib/upstream.mjs';
import { cleanBars, recomputeChanges, mergeUnion, buildCurrent, stabilizeSnapshot } from './lib/transform.mjs';
import { verifySeries, verifyFieldName, verifyUnit } from './lib/verify.mjs';

const DEFAULT_OUT = 'data/gold-prices.json';
const SNAPSHOT_LIMIT = 900;
const FALLBACK_LIMIT = 700;
const RAW_BUDGET = 700 * 1024;
const GZIP_BUDGET = 65 * 1024;
const CONCURRENCY = 6;
const TENCENT_SYMBOLS = ['hf_XAU', 'hf_GC'];
const TENCENT_TO_SERIES = { hf_XAU: 'intl.spot', hf_GC: 'intl.comex' };

const USAGE = `用法: node scripts/fetch-gold-prices.mjs [选项]

选项:
  --dry-run      只抓取并打印摘要，不写文件
  --out <path>   输出路径（默认 ${DEFAULT_OUT}）
  --help         显示本帮助
`;

function parseArgs(argv) {
  const opts = { dryRun: false, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--out') {
      opts.out = argv[i + 1];
      i += 1;
      if (!opts.out) throw new Error('--out 缺少路径');
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`未知参数 ${arg}`);
    }
  }
  return opts;
}

/** 简单并发池：最多同时跑 CONCURRENCY 个任务。 */
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 北京时间当天（YYYY-MM-DD）。 */
export function beijingToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

/**
 * 带 +08:00 偏移的 ISO 时间戳。
 *
 * 注意不能写成 `.replace('.000Z', '+08:00')` —— 毫秒不是 000 时替换不生效，
 * 结果时间戳会被当成 UTC 多算 8 小时（页面显示的抓取时间会偏 8 小时）。
 */
export function beijingIso(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().replace('Z', '+08:00');
}

function readExistingSnapshot(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export async function run({ out = DEFAULT_OUT, dryRun = false, now = new Date() } = {}) {
  const outPath = resolve(out);
  const today = beijingToday(now);
  const existing = readExistingSnapshot(outPath);
  const existingSeries = existing?.series ?? {};
  const staleSeries = [];
  const warnings = [];

  // —— 1. 逐条抓日线 ——
  const fetched = await pool(SERIES, CONCURRENCY, async (item) => {
    try {
      const rawBars = await fetchKDataList(item.code);
      const cleaned = cleanBars(rawBars);
      const derived = recomputeChanges(cleaned);
      const check = verifySeries(cleaned, { today });
      return { item, derived, errors: check.errors, warnings: check.warnings, rawBars };
    } catch (error) {
      return {
        item,
        derived: null,
        errors: [`抓取失败：${error instanceof Error ? error.message : String(error)}`],
        warnings: [],
        rawBars: null,
      };
    }
  });

  // —— 2. 口径字段名与单位交叉校验 ——
  let named = {};
  try {
    named = await fetchRealTimeNamed(SERIES.map((item) => item.code));
  } catch (error) {
    warnings.push(`现价快照抓取失败，口径字段名未交叉校验：${error instanceof Error ? error.message : String(error)}`);
  }
  for (const item of SERIES) {
    const meta = named[item.code];
    if (!meta) continue;
    const fieldWarning = verifyFieldName(meta.showName, item.field);
    if (fieldWarning) warnings.push(`${item.id}: ${fieldWarning}`);
    const unitError = verifyUnit(meta.unit, item.unit);
    if (unitError) {
      const found = fetched.find((row) => row.item.id === item.id);
      if (found) found.errors.push(unitError);
    }
  }

  // —— 3. 逐条判定：合并 / 降级 / 整轮失败 ——
  const merged = {};
  for (const row of fetched) {
    const { item } = row;
    const isRequired = item.required;
    const hasExisting = Boolean(existingSeries[item.id]?.dates?.length);

    if (row.errors.length) {
      const message = `${item.id} ${row.errors.join('；')}`;
      if (isRequired || !hasExisting) {
        throw new Error(`必需序列不可用，整轮失败：${message}`);
      }
      staleSeries.push(item.id);
      warnings.push(`${message} → 沿用既有快照数据`);
      merged[item.id] = {
        dates: existingSeries[item.id].dates,
        values: existingSeries[item.id].values,
        meta: item,
      };
      continue;
    }

    const incoming = { dates: row.derived.dates, values: row.derived.values };
    const combined = mergeUnion(
      hasExisting ? { dates: existingSeries[item.id].dates, values: existingSeries[item.id].values } : null,
      incoming,
      SNAPSHOT_LIMIT,
    );
    merged[item.id] = { ...combined, meta: item };
    for (const warning of row.warnings) warnings.push(`${item.id}: ${warning}`);
  }

  // —— 4. 品牌价与 Au99.99 的比值守卫 ——
  const baselineValues = merged[BASELINE_ID]?.values ?? [];
  const baselinePrice = baselineValues.at(-1);
  if (baselinePrice) {
    for (const [id, entry] of Object.entries(merged)) {
      const meta = SERIES_BY_ID.get(id);
      if (!meta || meta.group !== 'brand') continue;
      const price = entry.values.at(-1);
      if (!Number.isFinite(price)) continue;
      const ratio = price / baselinePrice;
      if (ratio < 0.5 || ratio > 3) {
        throw new Error(`${id} 价格 ${price} 与 Au99.99 的比值 ${ratio.toFixed(2)} 越界，判为脏数据，整轮失败`);
      }
    }
  }

  // —— 5. 国际实时价（腾讯）——
  let live = null;
  try {
    const tencent = await fetchTencentLive(TENCENT_SYMBOLS);
    live = Object.fromEntries(
      Object.entries(TENCENT_TO_SERIES).map(([symbol, id]) => [
        id,
        {
          price: tencent[symbol].price,
          changePercent: tencent[symbol].changePercent,
          date: tencent[symbol].date,
          time: tencent[symbol].time,
          source: `tencent:${symbol}`,
        },
      ]),
    );
  } catch (error) {
    warnings.push(`腾讯国际实时价抓取失败：${error instanceof Error ? error.message : String(error)}`);
  }

  // —— 6. 组装快照 ——
  const build = (limit) => {
    const series = {};
    const current = {};
    for (const [id, entry] of Object.entries(merged)) {
      const capped = { dates: entry.dates.slice(-limit), values: entry.values.slice(-limit) };
      const meta = entry.meta;
      series[id] = {
        label: meta.label,
        group: meta.group,
        scope: meta.scope,
        field: meta.field,
        unit: meta.unit,
        dates: capped.dates,
        values: capped.values,
      };
      const cur = buildCurrent(capped, today);
      current[id] = { ...cur };
      if (live?.[id]) current[id].live = live[id];
    }
    const latestDataDate = Object.values(series)
      .map((entry) => entry.dates.at(-1))
      .filter(Boolean)
      .sort()
      .at(-1) ?? null;
    return { series, current, latestDataDate };
  };

  let limit = SNAPSHOT_LIMIT;
  let built = build(limit);
  const stamp = beijingIso(now);
  let payload = {
    meta: {
      generatedAt: stamp,
      checkedAt: stamp,
      latestDataDate: built.latestDataDate,
      schemaVersion: 4,
      sources: [
        { name: '金投网 金投行情（国际/上金所/金店日线）', url: 'https://quote.cngold.org/gjs/' },
        { name: '腾讯财经 外盘期货（伦敦金/纽约黄金）', url: 'https://qt.gtimg.cn/q=hf_XAU,hf_GC' },
      ],
      notes: {
        priceBasis: '国际=美元/盎司；上金所与金店=元/克（金店为零售挂牌价，非成交价）',
        premiumBaseline: BASELINE_ID,
        brandFieldCaution: '品牌价字段口径不一（饰品金价/足金价格/黄金价格/零售价/金条/批发），表内逐行标注上游字段名并分组',
        priceDerivation: '现价=最后一根日线的收盘价；涨跌=由清洗后的收盘价序列重算；昨收=倒数第二根收盘价（三者同源，与图上最后一点严格一致）',
      },
      staleSeries,
    },
    series: built.series,
    current: built.current,
  };

  // —— 7. 体积预算 ——
  let text = JSON.stringify(payload);
  let rawBytes = Buffer.byteLength(text, 'utf8');
  let gzBytes = gzipSync(text, { level: 9 }).length;
  if (rawBytes > RAW_BUDGET || gzBytes > GZIP_BUDGET) {
    warnings.push(`体积超预算（原始 ${rawBytes}B / gzip ${gzBytes}B），降级到 ${FALLBACK_LIMIT} 个日期`);
    limit = FALLBACK_LIMIT;
    built = build(limit);
    payload = { ...payload, series: built.series, current: built.current };
    payload.meta.latestDataDate = built.latestDataDate;
    text = JSON.stringify(payload);
    rawBytes = Buffer.byteLength(text, 'utf8');
    gzBytes = gzipSync(text, { level: 9 }).length;
  }
  if (rawBytes > RAW_BUDGET || gzBytes > GZIP_BUDGET) {
    throw new Error(`快照体积超预算：原始 ${rawBytes}B / gzip ${gzBytes}B`);
  }

  // —— 8. 时间戳语义：数据没变时不写盘，只在心跳到点时刷 checkedAt ——
  const decided = stabilizeSnapshot(existing, payload, { nowIso: stamp });
  const persisted = decided.snapshot;
  text = JSON.stringify(persisted);

  // —— 9. 输出 ——
  const summary = {
    序列数: Object.keys(persisted.series).length,
    日期范围: `${persisted.meta.latestDataDate} 起，每条序列 ≤ ${limit} 个日期`,
    体积: `原始 ${(rawBytes / 1024).toFixed(0)}KB / gzip ${(gzBytes / 1024).toFixed(0)}KB`,
    陈旧序列: staleSeries.length ? staleSeries.join(', ') : '无',
    警告数: warnings.length,
    内容变化: decided.changed ? '是' : '否',
    写入: decided.wrote ? '是' : '否（数据未变，未到心跳）',
  };
  console.log(summary);
  if (warnings.length) {
    for (const warning of warnings.slice(0, 20)) console.warn(`  ⚠ ${warning}`);
    if (warnings.length > 20) console.warn(`  …还有 ${warnings.length - 20} 条警告`);
  }

  if (dryRun) {
    console.log('--dry-run：未写文件');
    return persisted;
  }

  if (decided.wrote) {
    mkdirSync(dirname(outPath), { recursive: true });
    const tmp = `${outPath}.tmp`;
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, outPath);
    console.log(`已写入 ${outPath}`);
  } else {
    console.log('数据未变化且未到心跳时间，跳过写入');
  }
  return persisted;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(USAGE);
    } else {
      await run(opts);
    }
  } catch (error) {
    console.error(`抓取失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
