/**
 * 前端状态与渲染：读快照 → deriveView（纯函数）→ 渲染 DOM → 腾讯实时补齐。
 *
 * 纯函数（可在 node 里测）：deriveView / applyLiveUpdate / parseTencentText。
 * DOM 部分只在浏览器里跑。
 */

import {
  selectRange,
  sliceSeries,
  formatPrice,
  formatDelta,
  deltaClass,
  isStale,
  isDataStale,
  nearestByX,
  formatStamp,
  beijingDate,
} from './logic.js?v=20261130.2';
import { renderChart, SERIES_COLORS, SERIES_DASH } from './chart.js?v=20261130.2';
import { SERIES, SERIES_BY_ID, SUMMARY_CARD_IDS, DEFAULT_CHART_IDS, BASELINE_ID } from '../scripts/lib/series.mjs?v=20261130.2';
import { pickBaseline } from '../scripts/lib/transform.mjs?v=20261130.2';

const SNAPSHOT_URL = './data/gold-prices.json';
const TENCENT_URL = 'https://qt.gtimg.cn/q=hf_XAU,hf_GC';
const TENCENT_TO_SERIES = { hf_XAU: 'intl.spot', hf_GC: 'intl.comex' };
const TENCENT_EXPECTED = { hf_XAU: '伦敦金（现货黄金）', hf_GC: '纽约黄金' };
const STORAGE_KEY = 'gold-price-viewer:color-scheme';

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
  const tableRows = Object.keys(seriesMap)
    .filter((id) => seriesMap[id].group === 'brand')
    .filter((id) => {
      if (!search) return true;
      const entry = seriesMap[id];
      return (
        entry.label.toLowerCase().includes(search) ||
        String(entry.field).toLowerCase().includes(search)
      );
    })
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

  // —— 摘要卡 ——
  const summaryIds = SUMMARY_CARD_IDS.filter((id) => seriesMap[id]);
  const summaryRows = summaryIds
    .map((id) => tableRows.find((row) => row.id === id))
    .filter((row) => row && Number.isFinite(row.price));

  const premiums = summaryRows
    .map((row) => row.premium)
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);

  const cards = {
    intl: {
      ...(currentMap['intl.spot'] ?? {}),
      label: SERIES_BY_ID.get('intl.spot')?.label ?? '伦敦金现',
      secondary: currentMap['intl.comex']
        ? { ...currentMap['intl.comex'], label: SERIES_BY_ID.get('intl.comex')?.label ?? 'COMEX 纽约黄金' }
        : null,
    },
    au9999: { ...(currentMap['cn.au9999'] ?? {}), label: SERIES_BY_ID.get('cn.au9999')?.label ?? '上金所 Au99.99' },
    brandRange: {
      min: summaryRows.length ? Math.min(...summaryRows.map((row) => row.price)) : null,
      max: summaryRows.length ? Math.max(...summaryRows.map((row) => row.price)) : null,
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
    fetchStale: isStale(snapshot?.meta?.generatedAt, now),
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

function renderCards(view) {
  const intl = view.cards.intl ?? {};
  $('intl-price').textContent = formatPrice(intl.price);
  const intlMeta = [];
  intlMeta.push(deltaMarkup(intl.change));
  if (Number.isFinite(intl.changePercent)) {
    intlMeta.push(`${(intl.changePercent * 100).toFixed(2)}%`);
  }
  if (intl.nightSession) intlMeta.push('<span class="badge-night">夜盘</span>');
  if (intl.live) {
    intlMeta.push(`<span class="badge-live">实时 · 腾讯 ${intl.live.time}</span>`);
  }
  intlMeta.push(intl.asOf ?? '');
  $('intl-meta').innerHTML = intlMeta.filter(Boolean).join(' ');

  const sub = view.cards.intl?.secondary;
  $('intl-sub').innerHTML = sub
    ? `COMEX ${formatPrice(sub.price)} ${formatDelta(sub.change)}（${sub.asOf ?? ''}）`
    : '';

  const au = view.cards.au9999 ?? {};
  $('au-price').textContent = formatPrice(au.price);
  const auMeta = [deltaMarkup(au.change)];
  if (Number.isFinite(au.changePercent)) auMeta.push(`${(au.changePercent * 100).toFixed(2)}%`);
  if (au.nightSession) auMeta.push('<span class="badge-night">夜盘</span>');
  auMeta.push(au.asOf ?? '');
  $('au-meta').innerHTML = auMeta.filter(Boolean).join(' ');

  const range = view.cards.brandRange ?? {};
  $('brand-range-value').textContent =
    range.min === null || range.max === null
      ? '—'
      : `${compactPrice(range.min)}–${compactPrice(range.max)}`;
  const brandMeta = [];
  if (Number.isFinite(range.medianPremium)) {
    brandMeta.push(`较 Au99.99 中位溢价 ${formatPrice(range.medianPremium)} 元/克`);
  }
  brandMeta.push(`${range.count ?? 0} 家全国连锁零售品牌`);
  if (range.baselineDate) brandMeta.push(`基准日 ${range.baselineDate}`);
  $('brand-range-meta').textContent = brandMeta.join(' · ');
}

function renderTable(view) {
  const tbody = $('brand-tbody');
  tbody.innerHTML = '';

  let lastScope = null;
  for (const row of view.tableRows) {
    if (row.scope !== lastScope) {
      lastScope = row.scope;
      const label = { retail: '零售饰品', bar: '投资金条', wholesale: '批发基准' }[row.scope] ?? row.scope;
      const groupRow = document.createElement('tr');
      groupRow.innerHTML = `<td colspan="6"><span class="brand-table__scope" data-scope="${row.scope}">${label}</span></td>`;
      tbody.append(groupRow);
    }

    const tr = document.createElement('tr');
    const baseNote =
      row.baselineDate && row.baselineDate !== row.asOf
        ? `<span class="premium__base">基准 ${row.baselineDate}</span>`
        : '';
    tr.innerHTML = `
      <th scope="row">${row.label}${row.stale ? ' <span class="badge-stale">数据陈旧</span>' : ''}</th>
      <td class="brand-table__field">${row.field}</td>
      <td>${formatPrice(row.price)}</td>
      <td>${deltaMarkup(row.change)}</td>
      <td>${row.premium === null ? '—' : formatPrice(row.premium)}${baseNote}</td>
      <td class="brand-table__note">${row.asOf ?? ''}</td>
    `;
    tbody.append(tr);
  }

  $('brand-table-note').textContent = view.tableRows.length
    ? `共 ${view.tableRows.length} 条渠道 · 溢价为各渠道价格相对上金所 Au99.99 收盘价（就近取基准日）的差额（元/克）`
    : '没有匹配的渠道。';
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

function renderBrandChips(state, onChange) {
  const box = $('brand-chips');
  const brands = SERIES.filter((item) => item.group === 'brand');
  if (box.dataset.ready === '1') {
    for (const item of brands) {
      const input = box.querySelector(`input[value="${item.id}"]`);
      if (input) input.checked = state.selectedBrands.includes(item.id);
    }
    return;
  }
  box.innerHTML = '';
  for (const chip of buildBrandChips(brands, state.selectedBrands)) {
    const label = document.createElement('label');
    label.className = 'chip';
    label.htmlFor = `chip-${chip.id}`;
    label.innerHTML = `<input type="checkbox" id="chip-${chip.id}" name="brand" value="${chip.id}" />`
      + `<span>${chip.label}</span>`;
    const input = label.querySelector('input');
    input.checked = chip.checked;
    input.addEventListener('change', onChange);
    box.append(label);
  }
  box.dataset.ready = '1';
}

function renderLegends(view) {
  const fill = (boxId, series) => {
    const box = $(boxId);
    box.innerHTML = '';
    for (const entry of series) {
      const meta = SERIES_BY_ID.get(entry.id);
      const item = document.createElement('span');
      item.className = 'legend__item';
      item.dataset.series = entry.id;
      const swatch = document.createElement('span');
      swatch.className = 'legend__swatch';
      const dash = SERIES_DASH[entry.id];
      if (dash) swatch.dataset.dash = 'dashed';
      swatch.style.color = SERIES_COLORS[entry.id] ?? 'currentcolor';
      item.append(swatch, document.createTextNode(meta?.label ?? entry.id));
      box.append(item);
    }
  };
  fill('chart-intl-legend', view.charts.intl);
  fill('chart-domestic-legend', view.charts.domestic);
}

function renderCharts(view) {
  const width = (id) => document.getElementById(id)?.parentElement?.clientWidth ?? 320;
  const intlWidth = width('chart-intl');
  const domesticWidth = width('chart-domestic');

  renderChart($('chart-intl'), {
    series: view.charts.intl,
    width: intlWidth,
    height: intlWidth < 480 ? 260 : 340,
    unit: '美元/盎司',
  });
  renderChart($('chart-domestic'), {
    series: view.charts.domestic,
    width: domesticWidth,
    height: domesticWidth < 480 ? 260 : 340,
    unit: '元/克',
  });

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

/* ---------- 十字线 tooltip ---------- */

function bindTooltip(chartId, cursorId, tooltipId, viewRef) {
  const wrap = document.getElementById(chartId)?.parentElement;
  const svg = document.getElementById(chartId);
  const cursor = document.getElementById(cursorId);
  const tooltip = document.getElementById(tooltipId);
  if (!wrap || !svg || !cursor || !tooltip) return;

  const hide = () => {
    cursor.hidden = true;
    tooltip.hidden = true;
  };

  wrap.addEventListener('pointermove', (event) => {
    const model = svg.__chartModel;
    const view = viewRef();
    if (!model || !view) return;
    const rect = svg.getBoundingClientRect();
    const scale = model.width / (rect.width || model.width);
    const x = (event.clientX - rect.left) * scale;

    const markers = model.paths.flatMap((path) =>
      path.markers.map((marker) => ({ ...marker, id: path.id })),
    );
    const nearest = nearestByX(markers, x);
    if (!nearest) {
      hide();
      return;
    }

    cursor.hidden = false;
    cursor.style.left = `${nearest.x / scale}px`;

    const rows = model.paths
      .map((path) => {
        const hit = path.markers.find((marker) => marker.date === nearest.date);
        if (!hit) return null;
        const meta = SERIES_BY_ID.get(path.id);
        return `<div>${meta?.label ?? path.id}：${formatPrice(hit.value)}</div>`;
      })
      .filter(Boolean);

    tooltip.hidden = false;
    tooltip.innerHTML = `<div>${nearest.date}${nearest.inProgress ? '（进行中）' : ''}</div>${rows.join('')}`;
  });

  wrap.addEventListener('pointerleave', hide);
}

/* ============================================================
   主题切换
   ============================================================ */

function currentScheme() {
  return document.querySelector('meta[name="color-scheme"]')?.content ?? 'light dark';
}

/**
 * 两态切换：系统 ↔ 与当前渲染相反。
 * 切回系统时**删除** localStorage 记录（不能把系统方案钉死）。
 */
export function nextScheme(current, systemPrefersDark) {
  const rendered = current === 'light dark' ? (systemPrefersDark ? 'dark' : 'light') : current;
  if (rendered === 'dark') return 'light';
  return 'dark';
}

function applyScheme(scheme) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (!meta) return;
  meta.content = scheme;
  try {
    if (scheme === 'light' || scheme === 'dark') localStorage.setItem(STORAGE_KEY, scheme);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* 隐私模式下忽略 */
  }
}

/* ============================================================
   启动
   ============================================================ */

async function fetchTencentLive() {
  const response = await fetch(TENCENT_URL);
  // 腾讯是 GBK：必须显式解码，用 response.text() 会让品种名乱码导致校验失败
  const buffer = await response.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buffer);
  const parsed = parseTencentText(text);

  const out = {};
  for (const [symbol, id] of Object.entries(TENCENT_TO_SERIES)) {
    const fields = parsed[symbol];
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
    out[id] = {
      price,
      changePercent: Number(fields[1]),
      prevClose: Number(fields[7]),
      date,
      time: fields[6],
      source: `tencent:${symbol}`,
    };
  }
  return out;
}

function bootstrap() {
  const state = {
    range: 'month',
    selectedSeries: ['intl.spot', 'intl.comex', 'cn.au9999'],
    selectedBrands: [...DEFAULT_CHART_IDS],
    search: '',
  };

  let snapshot = null;
  let view = null;
  const viewRef = () => view;

  const render = () => {
    if (!snapshot) return;
    view = deriveView(snapshot, state);

    $('meta-fetched').textContent = `抓取于 ${formatStamp(snapshot.meta.generatedAt)}`;
    // 夜盘归属下一个交易日，数据日期可能比"当天"晚一天 —— 标出来免得看着像未来日期
    const night = view.anchorDate && view.anchorDate > beijingDate(new Date());
    $('meta-latest').innerHTML = night
      ? `最新报价 ${view.anchorDate} <span class="badge-night">夜盘</span>`
      : `最新报价 ${view.anchorDate ?? '—'}`;
    const metaBar = $('meta-bar');
    metaBar.dataset.state = view.fetchStale || view.dataStale ? 'stale' : 'ok';

    renderCards(view);
    renderTable(view);
    renderLegends(view);
    renderCharts(view);
  };

  const reload = async () => {
    try {
      const response = await fetch(SNAPSHOT_URL, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      snapshot = await response.json();
      render();
      maybeRefreshLive();
    } catch (error) {
      $('meta-fetched').textContent = '数据加载失败，点「刷新」重试';
      $('meta-bar').dataset.state = 'error';
      $('status-live').textContent = `数据加载失败：${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const maybeRefreshLive = async (force = false) => {
    if (!snapshot) return;
    const stale = isStale(snapshot.meta.generatedAt, new Date());
    if (!force && !stale) return;
    try {
      const live = await fetchTencentLive();
      view = applyLiveUpdate(view, live);
      renderCards(view);
      $('status-live').textContent = '国际现货已更新为实时价';
    } catch (error) {
      $('status-live').textContent = `数据源暂不可用，当前显示 ${formatStamp(snapshot.meta.generatedAt)} 的快照`;
    }
  };

  // —— 筛选交互 ——
  $('range-tabs').addEventListener('change', (event) => {
    state.range = event.target.value;
    render();
  });
  $('series-chips').addEventListener('change', (event) => {
    const id = event.target.value;
    const set = new Set(state.selectedSeries);
    if (event.target.checked) set.add(id);
    else set.delete(id);
    state.selectedSeries = [...set];
    render();
  });
  renderBrandChips(state, () => {
    const set = new Set();
    for (const input of $('brand-chips').querySelectorAll('input:checked')) set.add(input.value);
    state.selectedBrands = [...set];
    render();
  });
  $('brand-search').addEventListener('input', (event) => {
    state.search = event.target.value;
    render();
  });
  $('refresh-btn').addEventListener('click', () => {
    $('status-live').textContent = '正在刷新…';
    maybeRefreshLive(true);
  });

  // —— 主题切换 ——
  $('theme-toggle').addEventListener('click', () => {
    const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    const scheme = nextScheme(currentScheme(), systemDark);
    applyScheme(scheme);
    $('status-live').textContent = scheme === 'light dark' ? '已跟随系统主题' : `已切换到${scheme === 'dark' ? '深色' : '浅色'}主题`;
  });

  bindTooltip('chart-intl', 'chart-intl-cursor', 'chart-intl-tooltip', viewRef);
  bindTooltip('chart-domestic', 'chart-domestic-cursor', 'chart-domestic-tooltip', viewRef);

  window.addEventListener('resize', () => {
    if (view) renderCharts(view);
  });

  reload();
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}
