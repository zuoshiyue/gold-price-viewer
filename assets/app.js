/**
 * 前端状态与渲染：读快照 → deriveView（纯函数）→ 渲染 DOM → 腾讯实时补齐。
 *
 * 纯函数（可在 node 里测）：deriveView / applyLiveUpdate / parseTencentText / buildBrandChips。
 * DOM 部分只在浏览器里跑。
 */

import {
  selectRange,
  sliceSeries,
  formatPrice,
  formatDelta,
  deltaClass,
  formatPercent,
  summarizeSeries,
  isStale,
  isDataStale,
  nearestByX,
  formatStamp,
  beijingDate,
  describeFreshness,
} from './logic.js?v=20261216.1';
import { renderChart, SERIES_COLORS, SERIES_DASH } from './chart.js?v=20261216.1';
import { SERIES, SERIES_BY_ID, SUMMARY_CARD_IDS, BASELINE_ID } from '../scripts/lib/series.mjs?v=20261216.1';
import { pickBaseline } from '../scripts/lib/transform.mjs?v=20261216.1';
import {
  defaultState,
  selectTableRows,
  parseHashState,
  serializeHashState,
} from './view-state.js?v=20261216.1';

const SNAPSHOT_URL = './data/gold-prices.json';
const TENCENT_URL = 'https://qt.gtimg.cn/q=hf_XAU,hf_GC';
const TENCENT_TO_SERIES = { hf_XAU: 'intl.spot', hf_GC: 'intl.comex' };
const TENCENT_EXPECTED = { hf_XAU: '伦敦金（现货黄金）', hf_GC: '纽约黄金' };
const STORAGE_KEY = 'gold-price-viewer:color-scheme';

/** 实时价自动刷新间隔（毫秒）——只在页面可见时计时。 */
const LIVE_INTERVAL_MS = 60_000;

/** 排序表头：点击同一列在「降序 → 升序 → 默认」之间循环。 */
const SORT_CYCLE = ['desc', 'asc', 'default'];

/* ============================================================
   纯函数
   ============================================================ */

/** 把腾讯响应拆成 { symbol: fields[] }。 */
export function parseTencentText(text) {
  const out = {};
  for (const match of String(text).matchAll(/v_(\w+)="([^"]*)"/g)) {
    out[match[1]] = match[2].split(',');
  }
  return out;
}

/**
 * 由快照与筛选状态算出视图。纯函数，不碰 DOM。
 *
 * @param {object} snapshot 快照 JSON
 * @param {{ range: string, selectedSeries: string[], selectedBrands: string[], search: string }} state
 * @param {Date} now
 */
export function deriveView(snapshot, state, now = new Date()) {
  const seriesMap = snapshot?.series ?? {};
  const currentMap = snapshot?.current ?? {};
  const anchorDate = snapshot?.meta?.latestDataDate ?? null;
  const range = state?.range ?? 'month';
  const selectedSeries = new Set(state?.selectedSeries ?? []);
  const selectedBrands = new Set(state?.selectedBrands ?? []);
  const search = String(state?.search ?? '').trim().toLowerCase();

  const cut = (entry) => {
    if (!entry?.dates?.length) return [];
    const { startIdx, endIdx } = selectRange(entry.dates, range, anchorDate);
    return sliceSeries(entry.dates, entry.values, startIdx, endIdx);
  };

  const chartEntry = (id) => {
    const entry = seriesMap[id];
    if (!entry) return null;
    const cur = currentMap[id] ?? {};
    return {
      id,
      points: cut(entry),
      inProgressDate: cur.inProgress ? cur.asOf : undefined,
    };
  };

  const intl = Object.keys(seriesMap)
    .filter((id) => seriesMap[id].group === 'intl' && selectedSeries.has(id))
    .map(chartEntry)
    .filter(Boolean);

  const domestic = Object.keys(seriesMap)
    .filter((id) => {
      const group = seriesMap[id].group;
      if (group === 'cn') return selectedSeries.has(id);
      if (group === 'brand') return selectedBrands.has(id);
      return false;
    })
    .map(chartEntry)
    .filter(Boolean);

  // —— 品牌价对比表 ——
  const baseline = seriesMap[BASELINE_ID];
  const brandRows = Object.keys(seriesMap)
    .filter((id) => seriesMap[id].group === 'brand')
    .map((id) => {
      const entry = seriesMap[id];
      const cur = currentMap[id] ?? {};
      const lastDate = entry.dates.at(-1);
      const base = baseline ? pickBaseline(baseline, lastDate) : null;
      return {
        id,
        label: entry.label,
        field: entry.field,
        scope: entry.scope,
        unit: entry.unit,
        price: cur.price ?? null,
        change: cur.change ?? null,
        changePercent: cur.changePercent ?? null,
        asOf: cur.asOf ?? lastDate ?? null,
        premium: base && Number.isFinite(cur.price) ? cur.price - base.close : null,
        baselineDate: base?.date ?? null,
        stale: (snapshot?.meta?.staleSeries ?? []).includes(id),
      };
    })
    .sort((a, b) => {
      const order = ['retail', 'bar', 'wholesale'];
      const byScope = order.indexOf(a.scope) - order.indexOf(b.scope);
      if (byScope !== 0) return byScope;
      return (a.price ?? Infinity) - (b.price ?? Infinity);
    });

  // 搜索**只过滤表格**：摘要卡的「主流品牌区间」必须始终按 14 家全国连锁品牌统计，
  // 否则搜一个品牌就把区间卡改成单点，读起来像全场只剩它一家。
  const tableRows = search
    ? brandRows.filter(
      (row) =>
        row.label.toLowerCase().includes(search) || String(row.field).toLowerCase().includes(search),
    )
    : brandRows;

  // —— 摘要卡 ——
  const summaryIds = SUMMARY_CARD_IDS.filter((id) => seriesMap[id]);
  const summaryRows = summaryIds
    .map((id) => brandRows.find((row) => row.id === id))
    .filter((row) => row && Number.isFinite(row.price));

  const premiums = summaryRows
    .map((row) => row.premium)
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);

  // 快照里 current.intl.* 带一份 CI 抓取时留下的腾讯报价（`live`）。
  // 那只是抓取瞬间的记录，**不等于此刻的实时价**，不能据此挂「实时」角标 ——
  // 角标只在浏览器真的补齐成功后才出现（applyLiveUpdate 才会写 live）。
  const stripLive = (cur) => {
    const { live, ...rest } = cur ?? {};
    return rest;
  };

  const cards = {
    intl: {
      ...stripLive(currentMap['intl.spot']),
      label: SERIES_BY_ID.get('intl.spot')?.label ?? '伦敦金现',
      secondary: currentMap['intl.comex']
        ? {
          ...stripLive(currentMap['intl.comex']),
          label: SERIES_BY_ID.get('intl.comex')?.label ?? 'COMEX 纽约黄金',
        }
        : null,
    },
    au9999: { ...(currentMap['cn.au9999'] ?? {}), label: SERIES_BY_ID.get('cn.au9999')?.label ?? '上金所 Au99.99' },
    brandRange: {
      min: summaryRows.length ? Math.min(...summaryRows.map((row) => row.price)) : null,
      max: summaryRows.length ? Math.max(...summaryRows.map((row) => row.price)) : null,
      minLabel: summaryRows.length
        ? summaryRows.reduce((a, b) => (b.price < a.price ? b : a), summaryRows[0]).label
        : null,
      maxLabel: summaryRows.length
        ? summaryRows.reduce((a, b) => (b.price > a.price ? b : a), summaryRows[0]).label
        : null,
      medianPremium: premiums.length ? premiums[Math.floor(premiums.length / 2)] : null,
      baselineDate: summaryRows.find((row) => row.baselineDate)?.baselineDate ?? null,
      count: summaryRows.length,
    },
  };

  return {
    anchorDate,
    cards,
    tableRows,
    charts: { intl, domestic },
    stale: snapshot?.meta?.staleSeries ?? [],
    dataStale: isDataStale(anchorDate, now),
    fetchStale: isStale(snapshot?.meta?.checkedAt ?? snapshot?.meta?.generatedAt, now),
  };
}

/**
 * 用腾讯的实时价替换国际卡片的现价与涨跌。
 *
 * **只改国际卡片**：图表数据不动，图表上的点始终是金投网日线收盘价。
 * 涨跌也全部用腾讯自己的口径（现价 − 腾讯昨收），不与金投网的昨收混算。
 *
 * @param {object} view deriveView 的结果（不修改原对象）
 * @param {Record<string, {price:number, changePercent:number, prevClose:number, date:string, time:string}>} liveById
 */
export function applyLiveUpdate(view, liveById) {
  if (!liveById || !Object.keys(liveById).length) return view;
  const cards = { ...view.cards };
  let changed = false;

  for (const [id, live] of Object.entries(liveById)) {
    if (id === 'intl.spot') {
      cards.intl = {
        ...cards.intl,
        price: live.price,
        change: live.price - live.prevClose,
        changePercent: live.changePercent,
        live: { ...live },
      };
      changed = true;
    } else if (id === 'intl.comex' && cards.intl?.secondary) {
      cards.intl = {
        ...cards.intl,
        secondary: {
          ...cards.intl.secondary,
          price: live.price,
          change: live.price - live.prevClose,
          changePercent: live.changePercent,
          live: { ...live },
        },
      };
      changed = true;
    }
  }

  if (!changed) return view;
  return { ...view, cards };
}

/**
 * 生成品牌 chip 的初始状态（纯函数）。
 *
 * 勾选状态**必须**由选中集合初始化：否则 chip 全部显示为未选中，
 * 而用户一旦碰了任意一个 chip，onChange 会按「当前勾选」重算选中集合，
 * 把默认选中的品牌整个清掉。
 */
export function buildBrandChips(brands, selectedIds) {
  const selected = new Set(selectedIds ?? []);
  return brands.map((item) => ({
    id: item.id,
    label: item.label,
    checked: selected.has(item.id),
  }));
}

/**
 * 十字线 tooltip 的行数据（纯函数）。
 *
 * 各家发布日历不同（C11），同一天未必每条序列都有 bar。
 * 所以取「该日期当日**或之前最近**的一根」，并在日期不一致时标出实际取值的日期 ——
 * 这样 tooltip 永远是完整的，而不是缺行。
 */
export function buildTooltipRows(paths, date) {
  const rows = [];
  for (const path of paths ?? []) {
    const markers = path.markers ?? [];
    const index = lastIndexAtOrBefore(markers, date);
    if (index < 0) continue;
    const hit = markers[index];
    const previous = index > 0 ? markers[index - 1] : null;
    rows.push({
      id: path.id,
      label: SERIES_BY_ID.get(path.id)?.label ?? path.id,
      value: hit.value,
      change: previous ? hit.value - previous.value : null,
      date: hit.date,
      inProgress: hit.inProgress,
      carried: hit.date !== date,
    });
  }
  return rows;
}

/** markers 按日期升序，二分找 date 当日或之前最近的下标；没有则 -1。 */
function lastIndexAtOrBefore(markers, date) {
  let low = 0;
  let high = markers.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (markers[mid].date <= date) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/* ============================================================
   DOM 渲染
   ============================================================ */

const $ = (id) => document.getElementById(id);

/** 价格紧凑格式：整数不带小数（1073 而不是 1073.00），避免大数字换行。 */
function compactPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function deltaMarkup(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `<span class="delta delta--${deltaClass(value)}">${formatDelta(value)}</span>`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

/**
 * 写入文本并做一次轻微高亮。
 * 实时价每分钟刷新一次，没有这层反馈用户根本看不出数字动过。
 */
function setText(id, text) {
  const node = $(id);
  if (!node || node.textContent === text) return;
  node.textContent = text;
  node.classList.remove('is-fresh');
  void node.offsetWidth; // 强制回流，让入场动画能重播
  node.classList.add('is-fresh');
}

function renderCards(view) {
  const intl = view.cards.intl ?? {};
  setText('intl-price', formatPrice(intl.price));
  const intlMeta = [];
  intlMeta.push(deltaMarkup(intl.change));
  if (Number.isFinite(intl.changePercent)) {
    intlMeta.push(formatPercent(intl.changePercent));
  }
  if (intl.nightSession) intlMeta.push('<span class="badge-night">夜盘</span>');
  if (intl.live) {
    intlMeta.push(`<span class="badge-live">实时 · 腾讯 ${escapeHtml(intl.live.time)}</span>`);
  }
  intlMeta.push(escapeHtml(intl.asOf ?? ''));
  $('intl-meta').innerHTML = intlMeta.filter(Boolean).join(' ');

  const sub = view.cards.intl?.secondary;
  $('intl-sub').innerHTML = sub
    ? `COMEX ${formatPrice(sub.price)} ${formatDelta(sub.change)}（${escapeHtml(sub.asOf ?? '')}）`
    : '';

  const au = view.cards.au9999 ?? {};
  setText('au-price', formatPrice(au.price));
  const auMeta = [deltaMarkup(au.change)];
  if (Number.isFinite(au.changePercent)) auMeta.push(formatPercent(au.changePercent));
  if (au.nightSession) auMeta.push('<span class="badge-night">夜盘</span>');
  auMeta.push(escapeHtml(au.asOf ?? ''));
  $('au-meta').innerHTML = auMeta.filter(Boolean).join(' ');

  const range = view.cards.brandRange ?? {};
  setText(
    'brand-range-value',
    range.min === null || range.max === null
      ? '—'
      : `${compactPrice(range.min)}–${compactPrice(range.max)}`,
  );
  const brandMeta = [];
  if (range.minLabel) {
    brandMeta.push(
      range.maxLabel && range.maxLabel !== range.minLabel
        ? `${range.minLabel} – ${range.maxLabel}`
        : range.minLabel,
    );
  }
  if (Number.isFinite(range.medianPremium)) {
    brandMeta.push(`中位溢价 ${formatPrice(range.medianPremium)} 元/克`);
  }
  brandMeta.push(`${range.count ?? 0} 家连锁品牌`);
  $('brand-range-meta').textContent = brandMeta.join(' · ');
}

function renderTable(view, state) {
  const tbody = $('brand-tbody');
  const rows = selectTableRows(view.tableRows, state);
  const selectedBrands = new Set(state.selectedBrands);

  // 溢价数据条按**口径分组内**的最大值缩放：三档口径互不比较，
  // 否则批发基准（935）的条会比零售（1100）短，看起来像"更便宜"。
  const groupMax = new Map();
  const groupCount = new Map();
  for (const row of rows) {
    groupCount.set(row.scope, (groupCount.get(row.scope) ?? 0) + 1);
    if (!Number.isFinite(row.premium)) continue;
    const current = groupMax.get(row.scope) ?? -Infinity;
    if (row.premium > current) groupMax.set(row.scope, row.premium);
  }

  const parts = [];
  let lastScope = null;
  for (const row of rows) {
    if (row.scope !== lastScope) {
      lastScope = row.scope;
      const label = { retail: '零售饰品', bar: '投资金条', wholesale: '批发基准' }[row.scope] ?? row.scope;
      parts.push(
        `<tr class="brand-table__group"><td colspan="6">`
        + `<span class="brand-table__scope" data-scope="${escapeHtml(row.scope)}">${escapeHtml(label)}</span>`
        + `<span class="brand-table__count">${groupCount.get(row.scope) ?? 0} 家</span>`
        + `</td></tr>`,
      );
    }

    const baseNote =
      row.baselineDate && row.baselineDate !== row.asOf
        ? `<span class="premium__base">基准 ${escapeHtml(row.baselineDate)}</span>`
        : '';
    const checked = selectedBrands.has(row.id) ? ' checked' : '';
    const percent = Number.isFinite(row.changePercent)
      ? `<span class="brand-table__pct">${formatPercent(row.changePercent)}</span>`
      : '';

    const max = groupMax.get(row.scope);
    const ratio = Number.isFinite(row.premium) && max > 0 ? row.premium / max : 0;
    const barWidth = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    const premiumCell =
      row.premium === null
        ? '<span class="premium-cell">—</span>'
        : `<span class="premium-cell">`
          + `<span class="premium-bar" aria-hidden="true"><span class="premium-bar__fill" style="--v:${barWidth}%"></span></span>`
          + `<span>${formatPrice(row.premium)}</span>`
          + `</span>`;

    const dot = selectedBrands.has(row.id)
      ? `<span class="row-toggle__dot" style="--dot-color:${SERIES_COLORS[row.id] ?? 'currentcolor'}"></span>`
      : '';

    parts.push(
      `<tr>`
      + `<th scope="row">`
      + `<label class="row-toggle">`
      + `<input type="checkbox" data-brand="${escapeHtml(row.id)}"${checked}`
      + ` aria-label="把${escapeHtml(row.label)}加入走势对比" />`
      + `<span class="row-toggle__name">${escapeHtml(row.label)}</span>`
      + dot
      + `${row.stale ? ' <span class="badge-stale">数据陈旧</span>' : ''}`
      + `</label>`
      + `</th>`
      + `<td class="brand-table__field">${escapeHtml(row.field)}</td>`
      + `<td class="brand-table__price">${formatPrice(row.price)}</td>`
      + `<td><span class="cell-pair">${deltaMarkup(row.change)}${percent}</span></td>`
      + `<td>${premiumCell}${baseNote}</td>`
      + `<td class="brand-table__note">${escapeHtml(row.asOf ?? '')}</td>`
      + `</tr>`,
    );
  }
  tbody.innerHTML = parts.join('');

  $('brand-table-note').textContent = rows.length
    ? `共 ${rows.length} 条渠道 · 溢价为各渠道价格相对上金所 Au99.99 收盘价（就近取基准日）的差额（元/克）`
    : '没有匹配的渠道。';

  // 表头排序状态
  for (const button of document.querySelectorAll('#brand-table thead button[data-sort]')) {
    const key = button.dataset.sort;
    const th = button.closest('th');
    if (state.sort === key) {
      th.setAttribute('aria-sort', state.dir === 'asc' ? 'ascending' : 'descending');
      button.dataset.dir = state.dir;
    } else {
      th.setAttribute('aria-sort', 'none');
      delete button.dataset.dir;
    }
  }
}

function renderBrandChips(state, onChange) {
  const box = $('brand-chips');
  const brands = SERIES.filter((item) => item.group === 'brand');
  if (box.dataset.ready === '1') {
    for (const item of brands) {
      const input = box.querySelector(`input[value="${item.id}"]`);
      if (input) input.checked = state.selectedBrands.includes(item.id);
    }
    applyBrandFilter();
    return;
  }
  box.innerHTML = '';
  for (const chip of buildBrandChips(brands, state.selectedBrands)) {
    const label = document.createElement('label');
    label.className = 'chip';
    label.htmlFor = `chip-${chip.id}`;
    label.innerHTML = `<input type="checkbox" id="chip-${chip.id}" name="brand" value="${chip.id}" />`
      + `<span class="chip__dot" style="--dot-color:${SERIES_COLORS[chip.id] ?? 'currentcolor'}"></span>`
      + `<span>${chip.label}</span>`;
    const input = label.querySelector('input');
    input.checked = chip.checked;
    input.addEventListener('change', onChange);
    box.append(label);
  }
  box.dataset.ready = '1';
  applyBrandFilter();
}

/** 按品牌搜索框过滤 chips（34 个品牌直接铺开是一堵墙）。 */
function applyBrandFilter() {
  const box = $('brand-chips');
  const input = $('brand-chip-search');
  const empty = $('brand-chip-empty');
  if (!box || !input) return;
  const query = input.value.trim().toLowerCase();
  let visible = 0;
  for (const chip of box.querySelectorAll('.chip')) {
    const hit = !query || chip.textContent.toLowerCase().includes(query);
    chip.hidden = !hit;
    if (hit) visible += 1;
  }
  if (empty) empty.hidden = visible > 0;
}

/** 序列面板标题上的已选计数。 */
function renderSeriesPanel(state) {
  const node = $('series-panel-count');
  if (!node) return;
  node.textContent = `已选 ${state.selectedSeries.length} 条参考序列 · ${state.selectedBrands.length} 家渠道`;
}

/**
 * 图例：色样 + 名称 + 该序列在当前区间的涨跌幅。
 *
 * 图例项是**按钮**：点一下就把该序列移出 / 放回图表，
 * 不必回到筛选面板再找一次 —— 这��是"看图 → 去掉干扰线 → 再加回来"的最高频动作。
 */
function renderLegends(view, state) {
  const fill = (boxId, candidates, chartGroup) => {
    const box = $(boxId);
    const active = new Map(view.charts[chartGroup].map((entry) => [entry.id, entry]));
    box.innerHTML = '';

    if (!candidates.length) {
      const empty = document.createElement('span');
      empty.className = 'legend__empty';
      empty.textContent = '当前没有选中序列';
      box.append(empty);
    }

    for (const candidate of candidates) {
      const entry = active.get(candidate.id);
      const selected = Boolean(entry);
      const stats = entry ? summarizeSeries(entry.points) : null;

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'legend__item';
      item.dataset.series = candidate.id;
      item.setAttribute('aria-pressed', selected ? 'true' : 'false');
      item.title = selected ? '点击从图中移除' : '点击加入图表';

      const swatch = document.createElement('span');
      swatch.className = 'legend__swatch';
      const dash = SERIES_DASH[candidate.id];
      if (dash) swatch.dataset.dash = 'dashed';
      swatch.style.color = SERIES_COLORS[candidate.id] ?? 'currentcolor';

      const name = document.createElement('span');
      name.className = 'legend__name';
      name.textContent = candidate.label;

      const change = document.createElement('span');
      change.className = 'legend__change';
      // 未选中的序列没有区间数据，留空即可；给固定宽度避免勾选切换时图例抖动
      change.textContent = stats ? formatPercent(stats.changePercent) : '';

      item.append(swatch, name, change);
      box.append(item);
    }

    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'legend__add';
    add.dataset.action = 'open-series';
    add.textContent = '＋ 选择序列';
    box.append(add);
  };

  // 国际图永远列出两条参考序列（勾没勾一眼可见）；
  // 国内图列出四条交易所序列 + 当前已选中的品牌（34 个品牌全列出来是噪音）。
  const intlCandidates = SERIES.filter((item) => item.group === 'intl');
  const domesticCandidates = [
    ...SERIES.filter((item) => item.group === 'cn'),
    ...SERIES.filter((item) => item.group === 'brand' && state.selectedBrands.includes(item.id)),
  ];
  fill('chart-intl-legend', intlCandidates, 'intl');
  fill('chart-domestic-legend', domesticCandidates, 'domestic');
}

/** 区间统计条：以第一条（主）序列为准，给出区间涨跌 / 最高 / 最低 / 数据点数。 */
function renderChartStats(boxId, series, unit) {
  const box = $(boxId);
  if (!box) return;
  const primary = series[0];
  const stats = primary ? summarizeSeries(primary.points) : null;
  if (!stats) {
    box.innerHTML = '';
    box.hidden = true;
    return;
  }

  const label = SERIES_BY_ID.get(primary.id)?.label ?? primary.id;
  const chip = (title, value, extra = '') =>
    `<span class="stat"><span class="stat__label">${title}</span>`
    + `<span class="stat__value">${value}</span>${extra}</span>`;

  box.hidden = false;
  box.innerHTML =
    `<span class="stat stat--head">${escapeHtml(label)} · ${stats.count} 个数据点</span>`
    + chip('区间涨跌', `${formatDelta(stats.change)} <span class="stat__pct">${formatPercent(stats.changePercent)}</span>`)
    + chip('最高', `${formatPrice(stats.high.value)} <span class="stat__date">${stats.high.date.slice(5)}</span>`)
    + chip('最低', `${formatPrice(stats.low.value)} <span class="stat__date">${stats.low.date.slice(5)}</span>`)
    + `<span class="stat stat--unit">${escapeHtml(unit)}</span>`;
}

function renderCharts(view) {
  const width = (id) => document.getElementById(id)?.parentElement?.clientWidth ?? 320;
  const intlWidth = width('chart-intl');
  const domesticWidth = width('chart-domestic');

  renderChart($('chart-intl'), {
    series: view.charts.intl,
    width: intlWidth,
    // 高度必须与 styles.css 里 .chart-wrap 的 SVG 高度一致，
    // 否则 viewBox 的宽高比和盒子对不上，图表会被 preserveAspectRatio 留白。
    height: intlWidth < 760 ? 290 : 360,
    unit: '美元/盎司',
  });
  renderChart($('chart-domestic'), {
    series: view.charts.domestic,
    width: domesticWidth,
    height: domesticWidth < 760 ? 290 : 360,
    unit: '元/克',
  });

  renderChartStats('chart-intl-stats', view.charts.intl, '美元/盎司');
  renderChartStats('chart-domestic-stats', view.charts.domestic, '元/克');

  const intlModel = $('chart-intl').__chartModel;
  const domesticModel = $('chart-domestic').__chartModel;
  $('chart-intl').setAttribute(
    'aria-label',
    ariaLabel(view.charts.intl, intlModel, '美元/盎司'),
  );
  $('chart-domestic').setAttribute(
    'aria-label',
    ariaLabel(view.charts.domestic, domesticModel, '元/克'),
  );
}

function ariaLabel(series, model, unit) {
  if (!series.length) return '暂无数据';
  const first = series[0];
  const last = first.points.at(-1);
  const start = first.points[0];
  if (!last || !start) return '暂无数据';
  return `${start[0]} 至 ${last[0]}，${first.id} ${formatPrice(last[1])} ${unit}，共 ${model?.paths?.[0]?.markers?.length ?? 0} 个数据点`;
}

/* ---------- 十字线 tooltip（指针与键盘共用） ---------- */

function bindTooltip(chartId, cursorId, tooltipId, viewRef, announce) {
  const wrap = document.getElementById(chartId)?.parentElement;
  const svg = document.getElementById(chartId);
  const cursor = document.getElementById(cursorId);
  const tooltip = document.getElementById(tooltipId);
  if (!wrap || !svg || !cursor || !tooltip) return;

  let activeIndex = -1;

  const hide = () => {
    cursor.hidden = true;
    tooltip.hidden = true;
    activeIndex = -1;
  };

  const showAt = (index) => {
    const model = svg.__chartModel;
    if (!model || !model.dateAxis?.length) return;
    const clamped = Math.max(0, Math.min(model.dateAxis.length - 1, index));
    const axis = model.dateAxis[clamped];
    const rows = buildTooltipRows(model.paths, axis.date);
    if (!rows.length) {
      hide();
      return;
    }

    const scale = scaleOf(model);
    if (scale === null) return;

    activeIndex = clamped;
    const rect = svg.getBoundingClientRect();

    cursor.hidden = false;
    cursor.style.left = `${axis.x / scale}px`;

    const body = rows
      .map((row) => {
        const delta = row.change === null
          ? ''
          : `<span class="tooltip__delta delta delta--${deltaClass(row.change)}">${formatDelta(row.change)}</span>`;
        const note = row.carried ? `<span class="tooltip__note">取 ${row.date.slice(5)}</span>` : '';
        return `<div class="tooltip__row"><span class="tooltip__name">${escapeHtml(row.label)}</span>`
          + `<span class="tooltip__value">${formatPrice(row.value)}</span>${delta}${note}</div>`;
      })
      .join('');

    tooltip.hidden = false;
    tooltip.innerHTML =
      `<div class="tooltip__date">${axis.date}${rows.some((row) => row.inProgress) ? '（进行中）' : ''}</div>${body}`;

    // 靠近右边缘时把 tooltip 翻到左侧，避免被裁掉
    tooltip.classList.toggle('chart-tooltip--flip', axis.x / scale > rect.width * 0.55);

    return rows;
  };

  /** 视图坐标 → SVG 坐标的缩放比；算不出有限值时返回 null，调用方必须放弃本次命中。 */
  const scaleOf = (model) => {
    const rect = svg.getBoundingClientRect();
    if (!Number.isFinite(model.width) || !(rect.width > 0)) return null;
    const scale = model.width / rect.width;
    return Number.isFinite(scale) && scale > 0 ? scale : null;
  };

  const indexFromClientX = (clientX) => {
    const model = svg.__chartModel;
    if (!model?.dateAxis?.length) return -1;
    const scale = scaleOf(model);
    if (scale === null) return -1;
    const x = (clientX - svg.getBoundingClientRect().left) * scale;
    if (!Number.isFinite(x)) return -1;
    const nearest = nearestByX(model.dateAxis, x);
    return nearest ? model.dateAxis.indexOf(nearest) : -1;
  };

  wrap.addEventListener('pointermove', (event) => {
    const index = indexFromClientX(event.clientX);
    if (index < 0) return;
    showAt(index);
  });

  wrap.addEventListener('pointerleave', hide);

  // 键盘：图表可聚焦，左右键逐日移动十字线，读屏通过 live region 播报
  wrap.addEventListener('keydown', (event) => {
    const model = svg.__chartModel;
    if (!model?.dateAxis?.length) return;
    const last = model.dateAxis.length - 1;
    let next = activeIndex;
    if (event.key === 'ArrowLeft') next = activeIndex <= 0 ? 0 : activeIndex - 1;
    else if (event.key === 'ArrowRight') next = activeIndex < 0 ? 0 : Math.min(last, activeIndex + 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else if (event.key === 'Escape') { hide(); return; }
    else return;

    event.preventDefault();
    const rows = showAt(next);
    if (rows) {
      announce(`${model.dateAxis[next].date}：${rows.map((row) => `${row.label} ${formatPrice(row.value)}`).join('，')}`);
    }
  });

  wrap.addEventListener('blur', hide);

  return { showAt, hide };
}

/* ============================================================
   主题切换
   ============================================================ */

/** 当前主题：只看 html[data-theme] —— CSS 配色也只认它。 */
function currentScheme() {
  const theme = document.documentElement.getAttribute('data-theme');
  return theme === 'light' || theme === 'dark' ? theme : 'dark';
}

/**
 * 两态切换：dark ↔ light。
 * systemPrefersDark 只在还没落过偏好时用来定起点（首次进入按系统方案走）。
 */
export function nextScheme(current, systemPrefersDark) {
  const rendered =
    current === 'light' || current === 'dark' ? current : systemPrefersDark ? 'dark' : 'light';
  if (rendered === 'dark') return 'light';
  return 'dark';
}

function applyScheme(scheme) {
  const theme = scheme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  // meta 只服务于原生控件（滚动条、表单），与 data-theme 保持一致
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.content = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* 隐私模式下忽略 */
  }
}

/* ============================================================
   启动
   ============================================================ */

/**
 * 把腾讯的 14 字段行解析成实时报价（纯函数，可在 node 里测）。
 *
 * **单位陷阱**：腾讯的 `[1]` 是**百分数**（-1.79 表示 -1.79%），
 * 而快照与页面的 `changePercent` 一律是**比率**（-0.0179）。
 * 这里在边界上统一换算成比率 —— 否则下游格式化成百分比时会再乘一次 100，
 * 实时补齐一成功卡片就会显示成「-179.00%」。
 */
export function buildLiveQuote(symbol, fields) {
  if (!fields || fields.length !== 14) throw new Error(`腾讯响应缺少 ${symbol}`);
  const date = fields[12];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`腾讯日期字段异常：${symbol} ${date}`);
  const name = fields[13];
  if (name !== TENCENT_EXPECTED[symbol]) {
    throw new Error(`腾讯品种名不符：${symbol} 为「${name}」`);
  }
  const high = Number(fields[4]);
  const low = Number(fields[5]);
  if (!(high >= low)) throw new Error(`腾讯最高/最低颠倒：${symbol}`);
  const price = Number(fields[0]);
  if (!(price > 0)) throw new Error(`腾讯最新价非法：${symbol}`);

  const percent = Number(fields[1]);
  return {
    price,
    changePercent: Number.isFinite(percent) ? percent / 100 : null,
    prevClose: Number(fields[7]),
    date,
    time: fields[6],
    source: `tencent:${symbol}`,
  };
}

async function fetchTencentLive() {
  const response = await fetch(TENCENT_URL);
  // 腾讯是 GBK：必须显式解码，用 response.text() 会让品种名乱码导致校验失败
  const buffer = await response.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buffer);
  const parsed = parseTencentText(text);

  const out = {};
  for (const [symbol, id] of Object.entries(TENCENT_TO_SERIES)) {
    out[id] = buildLiveQuote(symbol, parsed[symbol]);
  }
  return out;
}

function bootstrap() {
  const state = parseHashState(window.location.hash, defaultState());

  let snapshot = null;
  let view = null;
  const viewRef = () => view;
  const announce = (message) => { $('status-live').textContent = message; };

  const syncUrl = () => {
    const hash = serializeHashState(state);
    const target = hash || `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, '', target);
  };

  /**
   * 顶部数据说明：国际现货实时的部分标「实时」，其余标快照时间与落后多久。
   */
  function updateMetaBar(view) {
    if (!snapshot) return;
    const freshness = describeFreshness({
      snapshotAt: snapshot.meta?.generatedAt,
      checkedAt: snapshot.meta?.checkedAt ?? null,
      liveAt,
      now: Date.now(),
    });
    const staleNote = view?.stale?.length ? ` · ${view.stale.length} 条序列沿用旧快照` : '';
    $('meta-fetched').textContent = freshness.text + staleNote;
    const metaBar = $('meta-bar');
    if (!metaBar) return;
    if (liveAt) {
      // 有实时数据时用新鲜度状态：快照也过期就标 stale，否则标 live
      metaBar.dataset.state = freshness.state;
    } else {
      const stale = view ? (view.fetchStale || view.dataStale) : false;
      metaBar.dataset.state = stale ? 'stale' : 'ok';
    }
  }

  const render = () => {
    if (!snapshot) return;
    view = deriveView(snapshot, state);

    updateMetaBar(view);
    // 夜盘归属下一个交易日，数据日期可能比"当天"晚一天 —— 标出来免得看着像未来日期
    const night = view.anchorDate && view.anchorDate > beijingDate(new Date());
    $('meta-latest').innerHTML = night
      ? `最新报价 ${view.anchorDate} <span class="badge-night">夜盘</span>`
      : `最新报价 ${view.anchorDate ?? '—'}`;
    renderCards(view);
    renderTable(view, state);
    renderBrandChips(state, () => {
      const set = new Set();
      for (const input of $('brand-chips').querySelectorAll('input:checked')) set.add(input.value);
      state.selectedBrands = [...set];
      render();
      syncUrl();
    });
    renderLegends(view, state);
    renderSeriesPanel(state);
    renderCharts(view);
  };

  /** 搜索只影响表格：重算视图但只重绘表格，避免每敲一个字就重画两张 SVG。 */
  const renderTableOnly = () => {
    if (!snapshot) return;
    view = deriveView(snapshot, state);
    renderTable(view, state);
  };

  const reload = async () => {
    try {
      const response = await fetch(SNAPSHOT_URL, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      snapshot = await response.json();
      render();
      refreshLive();
    } catch (error) {
      $('meta-fetched').textContent = '数据加载失败，点「刷新」重试';
      $('meta-bar').dataset.state = 'error';
      announce(`数据加载失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  let liveInFlight = false;
  let lastLiveAt = 0;
  let liveAt = null;

  const refreshLive = async () => {
    if (!snapshot || liveInFlight) return;
    liveInFlight = true;
    const button = $('refresh-btn');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = '刷新中…';
    try {
      const live = await fetchTencentLive();
      view = applyLiveUpdate(view, live);
      lastLiveAt = Date.now();
      liveAt = new Date().toISOString();
      renderCards(view);
      updateMetaBar(view);
      announce('国际现货已更新为实时价');
    } catch {
      announce(`数据源暂不可用，当前显示 ${formatStamp(snapshot.meta.generatedAt)} 的快照`);
    } finally {
      liveInFlight = false;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = '刷新';
    }
  };

  // —— 筛选交互 ——
  $('range-tabs').addEventListener('change', (event) => {
    state.range = event.target.value;
    render();
    syncUrl();
  });
  $('series-chips').addEventListener('change', (event) => {
    const id = event.target.value;
    const set = new Set(state.selectedSeries);
    if (event.target.checked) set.add(id);
    else set.delete(id);
    state.selectedSeries = [...set];
    render();
    syncUrl();
  });
  $('scope-tabs').addEventListener('change', (event) => {
    state.scope = event.target.value;
    renderTableOnly();
    syncUrl();
  });
  $('brand-tbody').addEventListener('change', (event) => {
    const id = event.target.dataset?.brand;
    if (!id) return;
    const set = new Set(state.selectedBrands);
    if (event.target.checked) set.add(id);
    else set.delete(id);
    state.selectedBrands = [...set];
    render();
    syncUrl();
  });
  $('brand-table').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-sort]');
    if (!button) return;
    const key = button.dataset.sort;
    if (state.sort !== key) {
      state.sort = key;
      state.dir = 'desc';
    } else {
      const next = SORT_CYCLE[(SORT_CYCLE.indexOf(state.dir) + 1) % SORT_CYCLE.length];
      if (next === 'default') {
        state.sort = 'default';
        state.dir = 'desc';
      } else {
        state.dir = next;
      }
    }
    renderTableOnly();
    syncUrl();
  });
  $('brand-search').addEventListener('input', (event) => {
    state.search = event.target.value;
    renderTableOnly();
    syncUrl();
  });
  $('brand-chip-search')?.addEventListener('input', applyBrandFilter);

  // —— 图例：点击即切换序列在图表中的显隐（与 chips、表格行双向同步）——
  const toggleSeries = (id) => {
    const meta = SERIES_BY_ID.get(id);
    const group = meta?.group;
    if (group !== 'intl' && group !== 'cn' && group !== 'brand') return;
    const target = group === 'brand' ? 'selectedBrands' : 'selectedSeries';
    const set = new Set(state[target]);
    const had = set.has(id);
    if (had) set.delete(id);
    else set.add(id);
    state[target] = [...set];
    render();
    syncUrl();
    announce(`${meta?.label ?? id} ${had ? '已移出图表' : '已加入图表'}`);
  };

  for (const legendId of ['chart-intl-legend', 'chart-domestic-legend']) {
    const box = $(legendId);
    if (!box) continue;
    box.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="open-series"]')) {
        const panel = $('series-panel');
        if (!panel) return;
        panel.open = true;
        panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      const button = event.target.closest('button[data-series]');
      if (!button) return;
      toggleSeries(button.dataset.series);
    });
  }

  // —— 区块导航：滚动时高亮当前区块 ——
  const navLinks = [...document.querySelectorAll('.sectionnav a[data-nav]')];
  const navSections = navLinks
    .map((link) => document.getElementById(link.dataset.nav))
    .filter(Boolean);
  let navFrame = 0;
  const updateNav = () => {
    navFrame = 0;
    if (!navSections.length) return;
    const offset = 150;
    let current = navSections[0];
    for (const section of navSections) {
      if (section.getBoundingClientRect().top - offset <= 0) current = section;
    }
    // 滚到底部时最后一个区块还没到视口顶，高亮它比高亮上一个更符合直觉
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4) {
      current = navSections[navSections.length - 1];
    }
    for (const link of navLinks) {
      if (link.dataset.nav === current.id) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  };
  const scheduleNav = () => {
    if (navFrame) return;
    navFrame = window.requestAnimationFrame(updateNav);
  };
  window.addEventListener('scroll', scheduleNav, { passive: true });
  window.addEventListener('resize', scheduleNav);
  updateNav();
  $('refresh-btn').addEventListener('click', () => {
    announce('正在刷新…');
    refreshLive();
  });
  $('copy-link-btn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      announce('已复制当前视图链接');
    } catch {
      announce('复制失败，请手动复制地址栏链接');
    }
  });

  // —— 主题切换 ——
  $('theme-toggle').addEventListener('click', () => {
    const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    const scheme = nextScheme(currentScheme(), systemDark);
    applyScheme(scheme);
    announce(scheme === 'dark' ? '已切换到深色主题' : '已切换到浅色主题');
    // 图表的坐标轴/网格颜色是渲染时从 CSS 变量取的，主题换了得重画一次
    if (view) renderCharts(view);
  });

  bindTooltip('chart-intl', 'chart-intl-cursor', 'chart-intl-tooltip', viewRef, announce);
  bindTooltip('chart-domestic', 'chart-domestic-cursor', 'chart-domestic-tooltip', viewRef, announce);

  // —— 图表重绘：ResizeObserver + rAF 合并，避免拖动窗口时逐帧重算 40 条序列 ——
  let resizeFrame = 0;
  const scheduleChartResize = () => {
    if (resizeFrame) return;
    resizeFrame = window.requestAnimationFrame(() => {
      resizeFrame = 0;
      if (view) renderCharts(view);
    });
  };

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(scheduleChartResize);
    for (const id of ['chart-intl', 'chart-domestic']) {
      const node = document.getElementById(id)?.parentElement;
      if (node) observer.observe(node);
    }
  } else {
    window.addEventListener('resize', scheduleChartResize);
  }

  // —— 实时价自动刷新：只在页面可见时计时，回到前台时补一次 ——
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshLive();
  }, LIVE_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastLiveAt >= LIVE_INTERVAL_MS) refreshLive();
  });

  // 参考序列 chip 的色点：颜色来自图表色板，勾选后能对上图里的线
  for (const dot of document.querySelectorAll('.chip__dot[data-series]')) {
    dot.style.setProperty('--dot-color', SERIES_COLORS[dot.dataset.series] ?? 'currentcolor');
  }

  reload();
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}
