/**
 * 图表：自绘 SVG，零依赖。
 * 几何计算是纯函数（可在 node 里测），DOM 部分在浏览器里跑。
 *
 * 与油价看板的差别：
 * - 每条序列**自带日期轴**（各家发布日历不同，共享日期轴会把曲线切成断续线段）；
 * - X 轴范围取所有可见序列日期的**并集**，每条线只在自己的数据点上取值；
 * - **没有右轴叠加**：国际图与国内图各自单轴、单位不同，绝不同轴比较；
 * - 当日进行中的那一个点画成**空心圆**。
 */

import { dateTime, buildSmoothPath } from './logic.js?v=20261205.1';
import { SERIES } from '../scripts/lib/series.mjs?v=20261205.1';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 品牌序列用的 12 色板：全部在浅色底与深色底上满足 ≥ 3:1 非文本对比度。 */
const BRAND_PALETTE = [
  '#a0522d',
  '#2f7d8c',
  '#b14d84',
  '#4a7c2e',
  '#8a5fc8',
  '#c1552a',
  '#0f7a70',
  '#8a6d1f',
  '#4169b0',
  '#b83f8e',
  '#2f7d3a',
  '#6d7a12',
];

/** 线型轮转：多序列不只靠颜色区分。 */
const DASH_PATTERNS = [null, '7 4', '2 4', '10 4 2 4', '4 3', '12 5', '1 4', '6 3 2 3'];

/** 9 条关键序列的专用色（与品牌色板不重叠）。 */
const KEY_COLORS = {
  'intl.spot': '#a8641a',
  'intl.comex': '#1c6f92',
  'cn.au9999': '#c2407a',
  'cn.td': '#3f7d34',
  'cn.shfeAu': '#7d5ac4',
  'cn.au9995': '#c03a1c',
  'brand.zdf': '#1c7568',
  'brand.lfx': '#8a6209',
  'brand.zss': '#3b6cb8',
};

/**
 * 序列 id → 颜色。
 * 关键序列手工定色（进对比度校验）；其余渠道按索引从色板取，
 * 并配合线型轮转（每 12 条换一种线型），保证颜色+线型组合不重复。
 */
export const SERIES_COLORS = {};
/** 序列 id → 线型（null 为实线）。 */
export const SERIES_DASH = {};

{
  let keyIndex = 0;
  for (const [id, color] of Object.entries(KEY_COLORS)) {
    SERIES_COLORS[id] = color;
    SERIES_DASH[id] = DASH_PATTERNS[keyIndex % DASH_PATTERNS.length];
    keyIndex += 1;
  }
  let brandIndex = 0;
  for (const item of SERIES) {
    if (SERIES_COLORS[item.id]) continue;
    SERIES_COLORS[item.id] = BRAND_PALETTE[brandIndex % BRAND_PALETTE.length];
    SERIES_DASH[item.id] =
      DASH_PATTERNS[Math.floor(brandIndex / BRAND_PALETTE.length) % DASH_PATTERNS.length];
    brandIndex += 1;
  }
}

const DEFAULT_PAD = { top: 30, right: 54, bottom: 26, left: 54 };

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** 生成可读的刻度值（含首尾）。 */
export function niceTicks(min, max, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const raw = (max - min) / Math.max(1, count - 1);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  let stepFactor;
  if (normalized <= 1) stepFactor = 1;
  else if (normalized <= 2) stepFactor = 2;
  else if (normalized <= 2.5) stepFactor = 2.5;
  else if (normalized <= 5) stepFactor = 5;
  else stepFactor = 10;
  const step = stepFactor * magnitude;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step)) + 1);
  const start = Math.floor(min / step + 1e-9) * step;
  const end = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let v = start; v <= end + step / 1000; v += step) {
    ticks.push(roundTo(v, decimals));
  }
  return ticks;
}

function collectValues(series) {
  const values = [];
  for (const entry of series) {
    for (const [, value] of entry.points ?? []) {
      if (value === null || value === undefined || !Number.isFinite(value)) continue;
      values.push(value);
    }
  }
  return values;
}

function collectDates(series) {
  const dates = [];
  for (const entry of series) {
    for (const [date] of entry.points ?? []) dates.push(date);
  }
  return dates;
}

/**
 * x 轴标签预算：画布越窄，能放下的标签越少。
 *
 * 375px 手机上画布只有 ~317px，固定 6 个 "26/11/03" 这样的标签会互相压字。
 * 纯函数，便于在 node 里测。
 */
export function axisLabelBudget(width) {
  if (!Number.isFinite(width) || width <= 0) return 3;
  if (width < 300) return 3;
  if (width < 470) return 4;
  if (width < 700) return 5;
  return 6;
}

/**
 * 计算坐标映射。
 * 输入：{ series, width, height, pad }
 * series 每项：{ id, points: [[date, value]], inProgressDate? }
 * 输出：{ x, y, ticks, width, height, plot }
 */
export function buildScales({ series = [], width = 320, height = 260, pad } = {}) {
  const p = { ...DEFAULT_PAD, ...(pad ?? {}) };
  const plot = {
    left: p.left,
    right: Math.max(p.left + 1, width - p.right),
    top: p.top,
    bottom: Math.max(p.top + 1, height - p.bottom),
  };
  plot.width = Math.max(1, plot.right - plot.left);
  plot.height = Math.max(1, plot.bottom - plot.top);

  // 不用 Math.min(...times)：全部序列 + 近三年区间时元素可达数万个，展开成实参有爆栈风险
  const times = collectDates(series).map((date) => dateTime(date));
  let tMin = 0;
  let tMax = 1;
  if (times.length) {
    tMin = times[0];
    tMax = times[0];
    for (const t of times) {
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
  }

  const x = (date) => {
    const t = dateTime(date);
    if (tMax === tMin) return plot.left + plot.width / 2;
    return plot.left + ((t - tMin) / (tMax - tMin)) * plot.width;
  };

  const values = collectValues(series);
  let min = 0;
  let max = 1;
  if (values.length) {
    min = values[0];
    max = values[0];
    for (const value of values) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  // 没有数据时不画刻度（空图不该出现 0–1 的假坐标轴）
  const ticks = values.length ? niceTicks(min, max, 5) : [];
  const yMin = ticks[0] ?? 0;
  const yMax = ticks[ticks.length - 1] ?? 1;
  const y = (value) => {
    if (yMax === yMin) return plot.top + plot.height / 2;
    return plot.top + ((yMax - value) / (yMax - yMin)) * plot.height;
  };

  return { x, y, ticks, width, height, plot, series };
}

/**
 * 生成图表绘制模型（纯函数，不碰 DOM，可在 node 里测）。
 * renderChart 只是把这份模型画到 SVG 上。
 */
export function buildChartModel({ series = [], width = 320, height = 260, maxLabels = 6 } = {}) {
  const scales = buildScales({ series, width, height });
  const { plot, ticks } = scales;

  const paths = series.map((entry) => ({
    id: entry.id,
    d: buildSmoothPath(entry.points ?? [], scales.x, scales.y),
    markers: (entry.points ?? [])
      .filter(([, value]) => value !== null && value !== undefined && Number.isFinite(value))
      .map(([date, value]) => ({
        date,
        value,
        x: scales.x(date),
        y: scales.y(value),
        inProgress: Boolean(entry.inProgressDate) && date === entry.inProgressDate,
      })),
  }));

  // X 轴标签取**所有序列日期的并集**（不是第一条序列）
  const union = [...new Set(collectDates(series))].sort();
  const xLabels = pickLabelIndices(union.length, Math.max(2, maxLabels)).map((index) => {
    const date = union[index];
    return { x: scales.x(date), text: date.slice(2).replace(/-/g, '/') };
  });

  // 十字线 / 键盘导航用：并集日期轴（升序），带像素横坐标
  const dateAxis = union.map((date) => ({ date, x: scales.x(date) }));

  // 大数值不带小数：国际金价是 4 位数，带小数会被左边距截断（"2200.00" → "200.00"）
  const yLabels = ticks.map((tick) => ({
    y: scales.y(tick),
    text: Math.abs(tick) >= 1000 ? tick.toFixed(0) : tick.toFixed(2),
  }));

  // width / height 必须随模型一起返回：十字线要用 model.width / rect.width 换算缩放，
  // 缺了它算出来是 NaN，nearestByX 永远命中不到，tooltip 会静默失效（首版就踩过这个坑）。
  return { scales, plot, paths, xLabels, yLabels, dateAxis, width, height };
}

function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

function cssVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * x 轴标签抽稀：最多 maxLabels 个。
 *
 * **均分**而不是按固定步长取点：步长取整会让末尾标签和前一个挨得很近，
 * 窄屏上两个 "26/11/03" 直接压在一起。
 */
function pickLabelIndices(count, maxLabels) {
  if (count <= maxLabels) return Array.from({ length: count }, (_, i) => i);
  const indices = [];
  const step = (count - 1) / (maxLabels - 1);
  for (let i = 0; i < maxLabels; i += 1) indices.push(Math.round(i * step));
  return indices;
}

/**
 * 渲染图表。
 * series: [{ id, points, inProgressDate? }]，points: [[date, value], ...]
 * unit: 左轴单位文案（'美元/盎司' 或 '元/克'）
 */
export function renderChart(svg, options = {}) {
  if (typeof document === 'undefined' || !svg || typeof svg.replaceChildren !== 'function') return null;

  const { width = 320, height = 260, unit = '' } = options;
  // x 轴标签数量随宽度自适应：固定 6 个在 375px 上会互相压字
  const maxLabels = axisLabelBudget(width);
  const model = buildChartModel({ ...options, maxLabels });
  const { plot, scales } = model;

  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));

  const fgMuted = cssVar('--fg-muted', '#5b636c');
  const grid = cssVar('--outline-soft', '#c4c7ce');

  // 颜色一律走 style（CSS 属性）：light-dark() 是 CSS 函数，写成 SVG 属性不解析
  const paint = (node, { stroke, fill } = {}) => {
    if (stroke) {
      node.style.stroke = stroke;
      node.style.color = stroke;
    }
    if (fill) node.style.fill = fill;
    return node;
  };

  // 网格线与左轴刻度
  for (const label of model.yLabels) {
    const line = el('line', { x1: plot.left, y1: label.y, x2: plot.right, y2: label.y, 'stroke-width': 1 });
    paint(line, { stroke: grid });
    svg.append(line);
    const text = el('text', { x: plot.left - 8, y: label.y + 4, 'text-anchor': 'end', 'font-size': 11 });
    paint(text, { fill: fgMuted });
    text.textContent = label.text;
    svg.append(text);
  }

  // 左轴单位
  if (unit) {
    const unitText = el('text', { x: plot.left - 8, y: 12, 'text-anchor': 'end', 'font-size': 10 });
    paint(unitText, { fill: fgMuted });
    unitText.textContent = unit;
    svg.append(unitText);
  }

  // x 轴刻度
  for (const label of model.xLabels) {
    const text = el('text', { x: label.x, y: plot.bottom + 16, 'text-anchor': 'middle', 'font-size': 11 });
    paint(text, { fill: fgMuted });
    text.textContent = label.text;
    svg.append(text);
  }

  // 趋势曲线 + 数据点（当日进行中的点画空心）
  for (const path of model.paths) {
    const color = cssVar(`--series-${path.id}`, SERIES_COLORS[path.id] ?? '#9c560d');
    const dash = SERIES_DASH[path.id];
    if (path.d) {
      const line = el('path', {
        d: path.d,
        fill: 'none',
        'stroke-width': 2.5,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        ...(dash ? { 'stroke-dasharray': dash } : {}),
      });
      paint(line, { stroke: color });
      svg.append(line);
    }
    for (const marker of path.markers) {
      const dot = el('circle', {
        cx: marker.x,
        cy: marker.y,
        r: marker.inProgress ? 4.5 : 3.5,
        'stroke-width': marker.inProgress ? 2 : 1.5,
      });
      if (marker.inProgress) {
        // 空心：进行中的那一个点，填充用 surface 以免和线重叠看不清
        paint(dot, { fill: 'none', stroke: color });
        dot.style.fill = cssVar('--surface', '#ffffff');
        dot.style.fillOpacity = '0.35';
      } else {
        paint(dot, { fill: color, stroke: cssVar('--surface', '#ffffff') });
      }
      svg.append(dot);
    }
  }

  // 供读屏与 tooltip 使用的元信息
  svg.dataset.pointCount = String(model.paths.reduce((sum, p) => sum + p.markers.length, 0));
  svg.dataset.seriesCount = String(model.paths.length);
  svg.__chartModel = model;
  return model;
}
