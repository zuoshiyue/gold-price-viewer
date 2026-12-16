/**
 * 前端纯逻辑：区间切片、平滑曲线路径、格式化、空态判定。
 * 纯 ESM、无 DOM 依赖 —— node 与浏览器共用同一份实现。
 */

/** 时间区间（天）。 */
export const RANGES = { week: 7, month: 30, year: 365, year3: 1095 };

/** 快照过期阈值（小时）—— CI 心跳停了多久算滞后。 */
export const STALE_HOURS = 6;

/** 数据本身陈旧的阈值（天）—— 覆盖春节约 10 天长假。 */
export const DATA_STALE_DAYS = 10;

/**
 * 按北京时间零点解析 YYYY-MM-DD。
 * 直接 new Date('2026-11-13') 会按 UTC 解析，日期会整体前移一天。
 */
export function parseDateOnly(value) {
  return new Date(`${value}T00:00:00+08:00`);
}

/**
 * parseDateOnly 的毫秒值版本，带缓存。
 *
 * 图表每次重绘（区间切换、窗口缩放）都要把成千上万个日期字符串解析成时间戳，
 * 而日期总数是有限的（≤ 900 个交易日 × 各家发布日历），缓存后重绘少掉大量 Date 构造。
 */
const dateTimeCache = new Map();

export function dateTime(value) {
  let stamp = dateTimeCache.get(value);
  if (stamp === undefined) {
    stamp = parseDateOnly(value).getTime();
    dateTimeCache.set(value, stamp);
  }
  return stamp;
}

/** 把一个时刻转成北京时间的 YYYY-MM-DD。 */
export function beijingDate(value) {
  return new Date(value.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/**
 * 取区间的下标范围。
 *
 * **锚点是数据日期（anchorDate），不是浏览器时钟**：
 * 快照可能合法地落后（周末、长假、上游撤回当日 bar），
 * 若用浏览器时钟，"近 1 周"会渲染成空图。
 *
 * - rangeStartIdx：区间内第一个数据点的下标（区间内没有数据时为 dates.length）
 * - startIdx：图表起点，比 rangeStartIdx 早一个 —— 曲线需要区间前的那个点作为起始段，趋势才完整
 */
export function selectRange(dates, rangeKey, anchorDate) {
  const days = RANGES[rangeKey] ?? RANGES.month;
  const cutoff = parseDateOnly(anchorDate).getTime() - days * 86400000;
  let rangeStartIdx = dates.length;
  for (let i = 0; i < dates.length; i += 1) {
    if (parseDateOnly(dates[i]).getTime() >= cutoff) {
      rangeStartIdx = i;
      break;
    }
  }
  const startIdx = rangeStartIdx === 0 ? 0 : Math.max(0, rangeStartIdx - 1);
  return { startIdx, endIdx: dates.length - 1, rangeStartIdx };
}

/** 截取区间内的价格序列，保持与日期对齐。 */
export function sliceSeries(dates, prices, startIdx, endIdx) {
  const out = [];
  for (let i = Math.max(0, startIdx); i <= Math.min(endIdx, dates.length - 1); i += 1) {
    out.push([dates[i], prices?.[i] ?? null]);
  }
  return out;
}

/**
 * 平滑曲线路径（Fritsch–Carlson 单调三次插值 → 三次贝塞尔）：
 * - 单调约束保证陡变处不过冲、不产生数据里不存在的假峰
 * - 平价数据退化为直线；空值处断开成新的一段
 * 注意：曲线只是趋势的视觉连接，真实数据点由图表上的圆点标记。
 */
export function buildSmoothPath(points, x, y) {
  const segments = [];
  let current = null;
  for (const [date, value] of points) {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      current = null;
      continue;
    }
    const point = [x(date), y(value)];
    if (current === null) {
      current = [point];
      segments.push(current);
    } else {
      current.push(point);
    }
  }

  const round = (n) => Math.round(n * 100) / 100;
  const parts = [];
  for (const segment of segments) {
    if (segment.length === 0) continue;
    parts.push(`M${round(segment[0][0])} ${round(segment[0][1])}`);
    if (segment.length === 1) continue;

    const n = segment.length;
    const dx = [];
    const slope = [];
    for (let i = 0; i < n - 1; i += 1) {
      dx[i] = segment[i + 1][0] - segment[i][0];
      slope[i] = (segment[i + 1][1] - segment[i][1]) / dx[i];
    }
    const tangent = new Array(n);
    tangent[0] = slope[0];
    tangent[n - 1] = slope[n - 2];
    for (let i = 1; i < n - 1; i += 1) {
      if (slope[i - 1] * slope[i] <= 0) {
        tangent[i] = 0;
      } else {
        tangent[i] = (slope[i - 1] + slope[i]) / 2;
      }
    }
    // Fritsch–Carlson 防过冲：切向量限制在 3 倍局部斜率内
    for (let i = 0; i < n - 1; i += 1) {
      const limit = 3 * Math.abs(slope[i]);
      if (Math.abs(tangent[i]) > limit) tangent[i] = Math.sign(tangent[i]) * limit;
      if (Math.abs(tangent[i + 1]) > limit) tangent[i + 1] = Math.sign(tangent[i + 1]) * limit;
    }

    for (let i = 0; i < n - 1; i += 1) {
      const h = dx[i];
      const c1x = segment[i][0] + h / 3;
      const c1y = segment[i][1] + (tangent[i] * h) / 3;
      const c2x = segment[i + 1][0] - h / 3;
      const c2y = segment[i + 1][1] - (tangent[i + 1] * h) / 3;
      parts.push(
        `C${round(c1x)} ${round(c1y)}, ${round(c2x)} ${round(c2y)}, ${round(segment[i + 1][0])} ${round(segment[i + 1][1])}`,
      );
    }
  }
  return parts.join(' ');
}

/** 价格格式化：两位小数，空值显示破折号。 */
export function formatPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

/** 涨跌格式化：带 ↑/↓，不单靠颜色表达。 */
export function formatDelta(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value > 0) return `↑${value.toFixed(2)}`;
  if (value < 0) return `↓${Math.abs(value).toFixed(2)}`;
  return '持平';
}

/** 涨跌对应的语义类名。 */
export function deltaClass(value) {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

/**
 * 涨跌幅格式化。`changePercent` 在快照里是**比率**（0.0256 = 2.56%），展示时 ×100。
 * 正数带 + 号，负数带 - 号；空值显示破折号。
 */
export function formatPercent(ratio, digits = 2) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  const percent = ratio * 100;
  const sign = percent > 0 ? '+' : '';
  return `${sign}${percent.toFixed(digits)}%`;
}

/**
 * 区间统计：首尾、涨跌、最高、最低、点数。
 * points 形如 [[date, value], ...]，空值（null）跳过；一个有效点都没有时返回 null。
 */
export function summarizeSeries(points) {
  const valid = (points ?? []).filter(([, value]) => Number.isFinite(value));
  if (valid.length === 0) return null;

  let high = valid[0];
  let low = valid[0];
  for (const point of valid) {
    if (point[1] > high[1]) high = point;
    if (point[1] < low[1]) low = point;
  }

  const first = valid[0];
  const last = valid[valid.length - 1];
  const hasRange = valid.length > 1;
  const change = hasRange ? last[1] - first[1] : null;
  const changePercent = hasRange && first[1] !== 0 ? change / first[1] : null;

  return {
    first,
    last,
    high: { date: high[0], value: high[1] },
    low: { date: low[0], value: low[1] },
    change,
    changePercent,
    count: valid.length,
  };
}

/** 快照是否过期（CI 心跳停了多久算滞后）。 */
export function isStale(generatedAt, now, hours = STALE_HOURS) {
  if (!generatedAt) return true;
  const stamp = Date.parse(generatedAt);
  if (Number.isNaN(stamp)) return true;
  return now.getTime() - stamp > hours * 3600000;
}

/**
 * 数据本身是否陈旧（最新报价日距今多久）。
 * 阈值按天算，覆盖春节约 10 天长假。
 */
export function isDataStale(latestDataDate, now, days = DATA_STALE_DAYS) {
  if (!latestDataDate) return true;
  const today = Date.parse(`${beijingDate(now)}T00:00:00Z`);
  const data = Date.parse(`${latestDataDate}T00:00:00Z`);
  if (Number.isNaN(today) || Number.isNaN(data)) return true;
  return (today - data) / 86400000 > days;
}

/** 图表十字线用：找横坐标离 x 最近的数据点。 */
export function nearestByX(items, x) {
  if (!Array.isArray(items) || items.length === 0) return null;
  let best = null;
  let bestDistance = Infinity;
  for (const item of items) {
    if (item === null || item === undefined || !Number.isFinite(item.x)) continue;
    const distance = Math.abs(item.x - x);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = item;
    }
  }
  return best;
}

/** 抓取时间格式化：'MM-DD HH:mm'（北京时间）。 */
export function formatStamp(value) {
  if (!value) return '—';
  const stamp = Date.parse(value);
  if (Number.isNaN(stamp)) return '—';
  return new Date(stamp + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ');
}

/**
 * 把 ISO 时间戳格式化成北京时间「MM-DD HH:MM」。
 */
export function formatBeijingStamp(value) {
  if (!value) return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return get('month') + '-' + get('day') + ' ' + get('hour') + ':' + get('minute');
}

/** 「3 小时前」这类相对时间；无法解析时返回空串。 */
export function ageText(value, now = Date.now()) {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return '';
  const minutes = Math.floor(Math.max(0, now - t) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + ' 小时前';
  return Math.floor(hours / 24) + ' 天前';
}

/**
 * 数据新鲜度说明：国际现货走腾讯行情可实时补齐，其余（上金所 / 金店零售 / 日K）
 * 只能靠 CI 快照 —— 分开标注，别让人误以为整站数据都旧了。
 *
 * generatedAt 是数据内容真正更新的时刻，checkedAt 是最近一次成功校验上游的时刻；
 * 过期判定看 checkedAt —— 只要 CI 还在按时校验，快照就不算陈旧。
 *
 * @param {{snapshotAt?: string, checkedAt?: string|null, liveAt?: string|null, now?: number}} input
 * @returns {{text: string, state: 'ok'|'stale'|'live'}}
 */
export function describeFreshness({ snapshotAt, checkedAt = null, liveAt = null, now = new Date() } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const snapStamp = formatBeijingStamp(snapshotAt);
  const checkSource = checkedAt ?? snapshotAt;
  const age = ageText(checkSource, nowMs);
  const stale = isStale(checkSource, nowDate, STALE_HOURS);
  const checkNote = checkedAt && checkedAt !== snapshotAt
    ? ' · 校验于 ' + formatBeijingStamp(checkedAt)
    : '';
  if (liveAt) {
    return {
      text: '国际现货实时 ' + formatBeijingStamp(liveAt) + ' · 其余快照 ' + snapStamp + checkNote + (age ? '（' + age + '）' : ''),
      // 快照本身也过期时不给绿字：实时部分准，但其余部分该提醒还是提醒
      state: stale ? 'stale' : 'live',
    };
  }
  return {
    text: '抓取于 ' + snapStamp + checkNote + (age ? '（' + age + '）' : ''),
    state: stale ? 'stale' : 'ok',
  };
}
