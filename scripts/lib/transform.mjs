/**
 * 清洗、推导与合并：全是纯函数，不碰网络也不碰文件系统。
 *
 * 上游的三个坑在这里被一次性处理掉（见 spec §6.3）：
 * 1. 响应里可能有 `close = 0` 的占位 bar —— 丢弃；
 * 2. 被丢弃 bar 的**后继**，上游给的 change 是相对 0 算的（失真）—— 标记出来，自检时跳过；
 * 3. 上游的 change / percent 本身不采信 —— 一律用清洗后的收盘价自己算。
 */

/** 把上游的 `YYYY/MM/DD` 归一成 `YYYY-MM-DD`。 */
export function normalizeDate(day) {
  return String(day).replaceAll('/', '-');
}

/**
 * 丢弃占位 bar（close 为 0 / null / undefined / NaN），同日期去重（保留最后一次出现），
 * 并标记两处"上游派生字段不可信"的地方。
 *
 * 上游的日线里同一天会出现两根（实测：两个数据流交织，同日 close 不同，各自语��自洽）。
 * 处理：
 * 1. 占位 bar（close = 0 等）—— 丢弃；
 * 2. 同日期 —— 保留**最后一次**出现（上游后写的通常是修正值）；
 * 3. `prevZero` —— 上一根被丢弃的占位 bar 的后继，其上游 change 相对 0 算，失真；
 * 4. `chainBroken` —— 去重后上游 change 所指的前驱不在序列里（那根被去重丢了），失真。
 *
 * 标记为 true 的 bar 不参与涨跌字段漂移检查（见 scripts/lib/verify.mjs）——
 * 但我们自己的涨跌**始终由收盘价重算**，所以图表永远自洽。
 */
export function cleanBars(bars) {
  // —— 1. 丢弃占位 bar，并标记其后继 ——
  const kept = [];
  let pendingPrevZero = false;
  for (const bar of bars ?? []) {
    const close = bar?.close;
    const isPlaceholder = close === null || close === undefined || !Number.isFinite(close) || close === 0;
    if (isPlaceholder) {
      pendingPrevZero = true;
      continue;
    }
    kept.push(pendingPrevZero ? { ...bar, prevZero: true } : bar);
    pendingPrevZero = false;
  }

  // —— 2. 同日期去重：保留最后一次出现 ——
  const posByDate = new Map();
  const deduped = [];
  for (const bar of kept) {
    const date = normalizeDate(bar.day);
    const pos = posByDate.get(date);
    if (pos === undefined) {
      posByDate.set(date, deduped.length);
      deduped.push(bar);
    } else {
      const previous = deduped[pos];
      deduped[pos] = {
        ...bar,
        prevZero: bar.prevZero ?? previous.prevZero,
      };
    }
  }

  // —— 3. 标记链断裂 ——
  return deduped.map((bar, i) => {
    if (i === 0) return bar;
    const change = bar.change;
    if (change === null || change === undefined || !Number.isFinite(change)) return bar;
    const upstreamPrev = bar.close - change;
    if (Math.abs(upstreamPrev - deduped[i - 1].close) < 0.02) return bar;
    return { ...bar, chainBroken: true };
  });
}

/**
 * 从清洗后的收盘价序列重算涨跌。
 * changes[i] = values[i] − values[i−1]；percents[i] = changes[i] / values[i−1]（比率）。
 */
export function recomputeChanges(bars) {
  const dates = [];
  const values = [];
  for (const bar of bars ?? []) {
    dates.push(normalizeDate(bar.day));
    values.push(bar.close);
  }

  const changes = values.map((_, i) => (i === 0 ? 0 : values[i] - values[i - 1]));
  const percents = values.map((_, i) => (i === 0 ? 0 : changes[i] / values[i - 1]));
  return { dates, values, changes, percents };
}

/**
 * 合并既有快照与新抓的数据：日期取并集、同日期以新值为准，结果只保留最近 limit 个日期。
 *
 * 为什么是并集而不是替换：上游的「当日进行中 bar」会被撤回（今天有、明天没了），
 * 纯替换会让日期轴忽进忽退；并集让日期轴单调不减，撤回只会让那一日的值暂时保留，
 * 等官方 bar 到达时被覆盖。
 */
export function mergeUnion(existing, incoming, limit = 900) {
  const map = new Map();
  if (existing?.dates?.length) {
    existing.dates.forEach((date, i) => map.set(date, existing.values?.[i]));
  }
  if (incoming?.dates?.length) {
    incoming.dates.forEach((date, i) => map.set(date, incoming.values?.[i]));
  }

  const entries = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const kept = entries.length > limit ? entries.slice(entries.length - limit) : entries;
  return { dates: kept.map(([date]) => date), values: kept.map(([, value]) => value) };
}

/**
 * 由序列末端算出当前价 / 昨收 / 涨跌。
 *
 * today 形如 'YYYY-MM-DD'（北京时间当天）。
 *
 * **夜盘归属下一交易日**：交易所夜盘（20:00 开盘）会被标成**下一个交易日**，
 * 所以数据日期可能晚于"当天"（实测：11-30 晚 21 点，Au99.99 的末日期是 12-01）。
 * 这种 bar 同样是"进行中"的，标记 nightSession 供页面加「夜盘」角标。
 */
export function buildCurrent(series, today) {
  const dates = series?.dates ?? [];
  const values = series?.values ?? [];
  if (!dates.length) {
    return {
      price: null, prevClose: null, change: null, changePercent: null,
      asOf: null, inProgress: false, nightSession: false,
    };
  }

  const last = values.length - 1;
  const price = values[last];
  const hasPrev = last > 0 && Number.isFinite(values[last - 1]);
  const prevClose = hasPrev ? values[last - 1] : null;
  const change = hasPrev ? round(price - prevClose, 2) : null;
  const changePercent = hasPrev && prevClose !== 0 ? round(change / prevClose, 6) : null;
  const asOf = dates[last];
  const nightSession = asOf > today;

  return {
    price,
    prevClose,
    change,
    changePercent,
    asOf,
    inProgress: asOf >= today,
    nightSession,
  };
}

/** 四舍五入到 n 位小数（避免 3644.84 - 3653.72 = -8.879999999999654 这类浮点噪声）。 */
function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 取基准序列在 date 当日**或之前最近**的一根 bar 的收盘价。
 * 品牌可能在上���所休市日发布，价格日期没有对应的交易所 bar —— 这时退到之前最近的一根。
 */
export function pickBaseline(series, date) {
  const dates = series?.dates ?? [];
  const values = series?.values ?? [];
  let bestIndex = -1;
  for (let i = 0; i < dates.length; i += 1) {
    if (dates[i] <= date) bestIndex = i;
    else break;
  }
  if (bestIndex < 0) return null;
  return { close: values[bestIndex], date: dates[bestIndex] };
}

/**
 * 渠道价相对基准（Au99.99）的溢价。
 * 基准按该渠道**自己的价格日期**就近取值；基准缺失返回 null（页面显示 —），不写 0。
 */
export function computePremium(brandSeries, baselineSeries) {
  const brandDates = brandSeries?.dates ?? [];
  if (!brandDates.length) return { premium: null, baselineDate: null };

  const brandPrice = brandSeries.values[brandSeries.values.length - 1];
  const baseline = pickBaseline(baselineSeries, brandDates[brandDates.length - 1]);
  if (!baseline || !Number.isFinite(brandPrice)) {
    return { premium: null, baselineDate: null };
  }
  return { premium: brandPrice - baseline.close, baselineDate: baseline.date };
}

/**
 * 数据没变时的最长静默期（小时）：到点才刷一次 checkedAt，避免每轮都提交只改时间戳的 commit。
 * 与油价看板同一语义：generatedAt = 内容更新时刻，checkedAt = 最近一次成功校验上游的时刻。
 */
export const HEARTBEAT_HOURS = 3;

/**
 * 快照内容指纹：忽略 generatedAt / checkedAt 以及 current.* 里 CI 留下的 live 报价
 *（live 每轮都变，但页面会用浏览器实时值覆盖它，不属于"数据内容更新"）。
 */
export function contentFingerprint(snapshot) {
  if (!snapshot) return '';
  const current = {};
  for (const [id, cur] of Object.entries(snapshot.current ?? {})) {
    const { live, ...rest } = cur ?? {};
    void live;
    current[id] = rest;
  }
  return JSON.stringify({
    schemaVersion: snapshot.meta?.schemaVersion ?? null,
    latestDataDate: snapshot.meta?.latestDataDate ?? null,
    sources: snapshot.meta?.sources ?? null,
    notes: snapshot.meta?.notes ?? null,
    staleSeries: snapshot.meta?.staleSeries ?? null,
    series: snapshot.series ?? null,
    current,
  });
}

/**
 * 内容变了 → 刷新 generatedAt / checkedAt 并落盘；
 * 内容没变 → 保留 generatedAt，只在距离上次校验超过 heartbeatHours（或缺失）时刷 checkedAt；
 * 没有既有快照或版本不符 → 当作有变化。
 */
export function stabilizeSnapshot(existing, fresh, { nowIso, heartbeatHours = HEARTBEAT_HOURS } = {}) {
  if (!existing || existing?.meta?.schemaVersion !== fresh?.meta?.schemaVersion) {
    return { snapshot: fresh, changed: true, wrote: true };
  }
  if (contentFingerprint(existing) !== contentFingerprint(fresh)) {
    return { snapshot: fresh, changed: true, wrote: true };
  }
  const nowMs = Date.parse(nowIso);
  const prevCheckedMs = Date.parse(existing.meta?.checkedAt ?? '');
  const heartbeatDue = !Number.isFinite(prevCheckedMs)
    || !Number.isFinite(nowMs)
    || nowMs - prevCheckedMs >= heartbeatHours * 3600000;
  const next = {
    ...fresh,
    meta: {
      ...fresh.meta,
      generatedAt: existing.meta?.generatedAt ?? nowIso,
      checkedAt: heartbeatDue ? nowIso : (existing.meta?.checkedAt ?? nowIso),
    },
  };
  return { snapshot: next, changed: false, wrote: heartbeatDue };
}
