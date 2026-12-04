/**
 * 表格与筛选的视图状态：口径筛选、排序、URL 同步。纯函数，不碰 DOM。
 *
 * 两条硬约束（spec §2 反目标、§7.2 口径警示）：
 * 1. **排序只在口径分组内部进行** —— 零售饰品 / 投资金条 / 批发基准三档绝不混排排名；
 * 2. 序列 id 必须按 group 校验 —— 参考序列与品牌序列各走各的筛选通道。
 */

import { RANGES } from './logic.js?v=20261204.1';
import { SERIES_BY_ID, DEFAULT_CHART_IDS } from '../scripts/lib/series.mjs?v=20261204.1';

/** 口径筛选项。 */
export const SCOPES = ['all', 'retail', 'bar', 'wholesale'];

/** 排序项。'default' 表示沿用 deriveView 的默认序（口径分组 → 现价升序）。 */
export const SORT_KEYS = ['default', 'price', 'change', 'premium'];

const SORT_VALUE = {
  price: (row) => row.price,
  change: (row) => row.change,
  premium: (row) => row.premium,
};

/** 分组顺序：与 deriveView 的默认排序保持一致。 */
const SCOPE_ORDER = ['retail', 'bar', 'wholesale'];

/** 页面初始状态（也是 URL 缺省时的回退值）。 */
export function defaultState() {
  return {
    range: 'month',
    selectedSeries: ['intl.spot', 'intl.comex', 'cn.au9999'],
    selectedBrands: [...DEFAULT_CHART_IDS],
    search: '',
    scope: 'all',
    sort: 'default',
    dir: 'desc',
  };
}

/**
 * 按口径筛选并排序表格行。
 *
 * - 口径分组始终保持连续且顺序固定，排序只在组内生效；
 * - 空值（null / NaN）恒排最后，不随升降序翻转 —— 「—」不该跑到最前面冒充极值。
 */
export function selectTableRows(rows, { scope = 'all', sort = 'default', dir = 'desc' } = {}) {
  const filtered = scope === 'all' ? [...rows] : rows.filter((row) => row.scope === scope);
  const value = SORT_VALUE[sort];
  if (!value) return filtered;

  const factor = dir === 'asc' ? 1 : -1;
  return filtered.sort((a, b) => {
    const byScope = SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope);
    if (byScope !== 0) return byScope;

    const left = value(a);
    const right = value(b);
    const leftMissing = !Number.isFinite(left);
    const rightMissing = !Number.isFinite(right);
    if (leftMissing && rightMissing) return 0;
    if (leftMissing) return 1;
    if (rightMissing) return -1;
    return (left - right) * factor;
  });
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((item) => set.has(item));
}

/** 只保留该分组下真实存在的序列 id（防 URL 注入未知 id）。 */
function validIds(raw, group) {
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => SERIES_BY_ID.get(id)?.group === group);
}

/**
 * 从 URL hash 解析状态。
 *
 * 语义：**参数存在即采用**（哪怕解析成空数组），参数缺失才回退到 fallback。
 * 这样「用户取消勾选全部序列」这种状态才能被分享出去，而不会被默认值悄悄覆盖。
 */
export function parseHashState(hash, fallback = defaultState()) {
  const params = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  const state = { ...fallback };

  const range = params.get('range');
  if (range !== null && Object.hasOwn(RANGES, range)) state.range = range;

  const series = params.get('s');
  if (series !== null) state.selectedSeries = validIds(series, 'intl').concat(validIds(series, 'cn'));

  const brands = params.get('b');
  if (brands !== null) state.selectedBrands = validIds(brands, 'brand');

  const search = params.get('q');
  if (search !== null) state.search = search.slice(0, 40);

  const scope = params.get('scope');
  if (scope !== null && SCOPES.includes(scope)) state.scope = scope;

  const sort = params.get('sort');
  if (sort !== null && SORT_KEYS.includes(sort)) state.sort = sort;

  const dir = params.get('dir');
  if (dir === 'asc' || dir === 'desc') state.dir = dir;

  return state;
}

/** 把状态写成 hash；与 fallback 相同的字段不写，保持链接短。 */
export function serializeHashState(state, fallback = defaultState()) {
  const params = new URLSearchParams();

  if (state.range !== fallback.range) params.set('range', state.range);

  const series = state.selectedSeries ?? [];
  if (!sameSet(series, fallback.selectedSeries)) params.set('s', series.join(','));

  const brands = state.selectedBrands ?? [];
  if (!sameSet(brands, fallback.selectedBrands)) params.set('b', brands.join(','));

  if (state.search) params.set('q', state.search);
  if (state.scope !== fallback.scope) params.set('scope', state.scope);
  if (state.sort !== fallback.sort) params.set('sort', state.sort);
  if (state.sort !== 'default' && state.dir !== fallback.dir) params.set('dir', state.dir);

  const text = params.toString();
  return text ? `#${text}` : '';
}
