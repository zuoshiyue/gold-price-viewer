/**
 * 上游字段语义自检：防上游改字段语义后我们静默画错图。
 *
 * 硬断言失败 → 该序列降级为 stale（必需序列则整轮失败）；
 * 软断言失败 → 只记警告。
 *
 * 上游的 change / percent **不作为数据来源**，只作为"它有没有漂移"的探针：
 * 我们的涨跌是自己从收盘价算的（见 scripts/lib/transform.mjs）。
 */

const DAY_MS = 86400000;
const DEFAULT_MAX_AGE_DAYS = 12;
const CHANGE_TOLERANCE = 0.02;
const PERCENT_TOLERANCE = 1e-6;

/** 把上游的 `YYYY/MM/DD` 归一成 `YYYY-MM-DD`。 */
function normalizeDate(day) {
  return String(day).replaceAll('/', '-');
}

/** 两个 YYYY-MM-DD 相差几天（按 UTC 零点算，避免时区毛刺）。 */
export function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.NaN;
  return Math.round((b - a) / DAY_MS);
}

/**
 * 校验一条序列的语义。
 *
 * @param {Array} bars 清洗后的 bar（cleanBars 的输出）
 * @param {{ today?: string, maxAgeDays?: number }} opts
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function verifySeries(bars, opts = {}) {
  const { today = null, maxAgeDays = DEFAULT_MAX_AGE_DAYS } = opts;
  const errors = [];
  const warnings = [];
  const list = bars ?? [];

  if (list.length < 30) {
    errors.push(`序列点数不足：只有 ${list.length} 根（至少需要 30 根）`);
    return { errors, warnings };
  }

  // —— 日期严格升序、无重复 ——
  const dates = list.map((b) => normalizeDate(b.day));
  for (let i = 1; i < dates.length; i += 1) {
    if (!(dates[i] > dates[i - 1])) {
      errors.push(`日期未严格升序或重复：${dates[i - 1]} → ${dates[i]}`);
      break;
    }
  }

  // —— 末根 bar 是否陈旧 ——
  if (today) {
    const age = daysBetween(dates[dates.length - 1], today);
    if (Number.isFinite(age) && age > maxAgeDays) {
      errors.push(`末根 bar 陈旧：${dates[dates.length - 1]} 距 ${today} 已 ${age} 天（上限 ${maxAgeDays} 天）`);
    }
  }

  // —— 上游 change / percent 是否与我们重算的一致 ——
  let changeCompared = 0;
  let percentCompared = 0;
  let missingChange = 0;

  for (let i = 1; i < list.length; i += 1) {
    const bar = list[i];
    const prevClose = list[i - 1].close;
    const expectedChange = bar.close - prevClose;
    const expectedPercent = prevClose === 0 ? 0 : expectedChange / prevClose;

    if (bar.prevZero) {
      // 它的上一根是被丢弃的占位 bar，上游的 change 相对 0 算，本来就是失真的
      continue;
    }
    if (bar.chainBroken) {
      // 它的上游 change 所指的前驱被同日期去重丢了，同样是失真的
      continue;
    }

    if (bar.change === null || bar.change === undefined || !Number.isFinite(bar.change)) {
      missingChange += 1;
      continue;
    }
    changeCompared += 1;
    if (Math.abs(bar.change - expectedChange) > CHANGE_TOLERANCE) {
      errors.push(
        `上游涨跌字段漂移：${normalizeDate(bar.day)} 上游 change=${bar.change}，重算=${expectedChange}`,
      );
      break;
    }

    if (bar.percent === null || bar.percent === undefined || !Number.isFinite(bar.percent)) continue;
    percentCompared += 1;
    if (Math.abs(bar.percent - expectedPercent) > PERCENT_TOLERANCE) {
      errors.push(
        `上游 percent 字段漂移：${normalizeDate(bar.day)} 上游 percent=${bar.percent}，重算=${expectedPercent}（上游是比率不是百分数）`,
      );
      break;
    }
  }

  if (missingChange > 0) {
    warnings.push(`上游未提供 change 字段的 bar 有 ${missingChange} 根（不影响取数，涨跌由收盘价自算）`);
  }
  if (changeCompared === 0 && missingChange === 0) {
    warnings.push('序列没有可比的 bar，跳过涨跌字段漂移检查');
  }
  if (percentCompared === 0 && changeCompared > 0) {
    warnings.push('上游未提供 percent 字段，跳过 percent 漂移检查');
  }

  return { errors, warnings };
}

/** 腾讯品种名校验：一致返回 null，不一致返回一句说明。 */
export function verifyTencentName(name, expected) {
  if (!expected) return null;
  if (name === expected) return null;
  return `腾讯品种名不符：实际「${name}」，预期「${expected}」`;
}

/** 上游口径字段名校验（软）：不一致只提示，字段名是展示用元数据。 */
export function verifyFieldName(upstreamName, staticField) {
  if (!upstreamName || !staticField) return null;
  if (upstreamName === staticField) return null;
  return `上游口径字段名与静态表不一致：上游「${upstreamName}」，静态表「${staticField}」`;
}

/**
 * 上游单位校验（硬）：不一致说明 code 写错了或上游换了品种。
 *
 * 上游对错误的 code **静默返回完全不相干的商品**（JO_42672 实为「高浓度复合肥」元/公斤），
 * 不报错、也不为空，只是数据完全不是黄金 —— 所以单位必须硬校验。
 */
export function verifyUnit(upstreamUnit, staticUnit) {
  if (!upstreamUnit || !staticUnit) return null;
  if (upstreamUnit === staticUnit) return null;
  return `上游单位与静态表不一致：上游「${upstreamUnit}」，静态表「${staticUnit}」—— code 可能写错或上游换了品种`;
}
