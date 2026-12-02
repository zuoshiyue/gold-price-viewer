import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

import { SERIES, SERIES_BY_ID, BASELINE_ID } from '../scripts/lib/series.mjs';

const SNAPSHOT_PATH = new URL('../data/gold-prices.json', import.meta.url);

let raw = '';
try {
  raw = readFileSync(SNAPSHOT_PATH, 'utf8');
} catch {
  raw = '';
}

if (!raw) {
  throw new Error(
    '快照 data/gold-prices.json 不存在 —— 先跑 `node scripts/fetch-gold-prices.mjs` 生成再跑本测试。',
  );
}

const snapshot = JSON.parse(raw);
const seriesEntries = Object.entries(snapshot.series ?? {});

test('快照版本号符合契约', () => {
  assert.equal(snapshot.meta.schemaVersion, 4);
});

test('覆盖 40 条序列且 id 集合与序列清单一致', () => {
  assert.equal(seriesEntries.length, 40);
  assert.deepEqual(
    [...seriesEntries.map(([id]) => id)].sort(),
    SERIES.map((s) => s.id).sort(),
  );
});

test('每条序列的日期与值等长、且不超过 900 个日期', () => {
  for (const [id, entry] of seriesEntries) {
    assert.ok(Array.isArray(entry.dates), `${id} 缺 dates`);
    assert.ok(Array.isArray(entry.values), `${id} 缺 values`);
    assert.equal(entry.dates.length, entry.values.length, `${id} 的 dates/values 长度不匹配`);
    assert.ok(entry.dates.length <= 900, `${id} 的日期数 ${entry.dates.length} 超过 900`);
    assert.ok(entry.dates.length >= 30, `${id} 的日期数 ${entry.dates.length} 不足 30`);
  }
});

test('日期严格升序且无重复', () => {
  for (const [id, entry] of seriesEntries) {
    for (let i = 1; i < entry.dates.length; i += 1) {
      assert.ok(
        entry.dates[i] > entry.dates[i - 1],
        `${id} 日期未升序：${entry.dates[i - 1]} → ${entry.dates[i]}`,
      );
    }
    assert.equal(new Set(entry.dates).size, entry.dates.length, `${id} 日期有重复`);
  }
});

test('所有价格都是正数且没有 null/NaN/Infinity', () => {
  for (const [id, entry] of seriesEntries) {
    for (const value of entry.values) {
      assert.equal(typeof value, 'number', `${id} 出现非数字 ${value}`);
      assert.ok(Number.isFinite(value), `${id} 出现非有限数 ${value}`);
      assert.ok(value > 0, `${id} 出现非正数 ${value}`);
    }
  }
});

test('价格落在合理值域内', () => {
  for (const [id, entry] of seriesEntries) {
    const meta = SERIES_BY_ID.get(id);
    const [min, max] = meta.group === 'intl' ? [1000, 20000] : [100, 3000];
    for (const value of entry.values) {
      assert.ok(
        value >= min && value <= max,
        `${id} 出现异常值 ${value}（应在 ${min}–${max}）`,
      );
    }
  }
});

test('每条序列都带齐标签、单位与口径字段名', () => {
  for (const [id, entry] of seriesEntries) {
    const meta = SERIES_BY_ID.get(id);
    assert.equal(entry.label, meta.label, `${id} 的 label 不一致`);
    assert.equal(entry.unit, meta.unit, `${id} 的 unit 不一致`);
    assert.equal(entry.field, meta.field, `${id} 的 field 不一致`);
    assert.equal(entry.group, meta.group, `${id} 的 group 不一致`);
  }
});

test('current 覆盖全部序列', () => {
  assert.equal(Object.keys(snapshot.current ?? {}).length, 40);
  assert.deepEqual(
    Object.keys(snapshot.current).sort(),
    SERIES.map((s) => s.id).sort(),
  );
});

test('卡片现价 == 序列最后一点，昨收 == 倒数第二点（卡片与图必须一致）', () => {
  for (const [id, entry] of seriesEntries) {
    const cur = snapshot.current[id];
    assert.ok(cur, `${id} 缺 current`);
    assert.equal(cur.price, entry.values.at(-1), `${id} 的 current.price 与序列末值不一致`);
    assert.equal(cur.prevClose, entry.values.at(-2), `${id} 的 current.prevClose 与序列倒数第二点不一致`);
    assert.equal(cur.asOf, entry.dates.at(-1), `${id} 的 current.asOf 与序列末日期不一致`);
  }
});

test('涨跌额与涨跌幅自洽', () => {
  for (const [id, cur] of Object.entries(snapshot.current)) {
    assert.ok(Number.isFinite(cur.change), `${id} 的 change 非有限数`);
    // change 按设计取整到 2 位小数，价格可能有 3 位 → 容差 0.005
    assert.ok(
      Math.abs(cur.change - (cur.price - cur.prevClose)) <= 0.005 + 1e-9,
      `${id} 的 change 与价格差不符`,
    );
    // changePercent 取整到 6 位
    assert.ok(
      Math.abs(cur.changePercent - cur.change / cur.prevClose) <= 1e-5,
      `${id} 的 changePercent 与涨跌额不符`,
    );
  }
});

test('最新报价日等于所有序列末日期的最大值', () => {
  const maxDate = seriesEntries
    .map(([, entry]) => entry.dates.at(-1))
    .sort()
    .at(-1);
  assert.equal(snapshot.meta.latestDataDate, maxDate);
});

test('溢价基准序列存在且是 Au99.99', () => {
  assert.ok(snapshot.series[BASELINE_ID], `缺基准序列 ${BASELINE_ID}`);
});

test('staleSeries 是数组', () => {
  assert.ok(Array.isArray(snapshot.meta.staleSeries));
});

test('快照体积在预算内（原始 ≤ 700KB，gzip ≤ 65KB）', () => {
  const rawBytes = Buffer.byteLength(raw, 'utf8');
  const gzBytes = gzipSync(raw, { level: 9 }).length;
  assert.ok(rawBytes <= 700 * 1024, `原始体积 ${rawBytes} 字节超过 700KB`);
  assert.ok(gzBytes <= 65 * 1024, `gzip 体积 ${gzBytes} 字节超过 65KB`);
});
