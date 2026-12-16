import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  deriveView,
  applyLiveUpdate,
  parseTencentText,
  buildBrandChips,
  buildTooltipRows,
  buildLiveQuote,
} from './app.js';
import { formatPercent } from './logic.js';

/** 手写的迷你快照：不依赖真实数据文件，测试自洽。 */
function makeSnapshot({ brandLastDate = '2026-11-30' } = {}) {
  return {
    meta: {
      generatedAt: '2026-11-30T15:20:11+08:00',
      latestDataDate: '2026-11-30',
      staleSeries: [],
    },
    series: {
      'cn.au9999': {
        label: '上金所 Au99.99', group: 'cn', scope: null, field: '黄金9999', unit: '元/克',
        dates: ['2026-11-27', '2026-11-28', '2026-11-30'],
        values: [784.0, 785.0, 783.62],
      },
      'intl.spot': {
        label: '伦敦金现', group: 'intl', scope: null, field: '现货黄金', unit: '美元/盎司',
        dates: ['2026-11-27', '2026-11-30'],
        values: [3653.72, 3658.6],
      },
      'brand.zdf': {
        label: '周大福', group: 'brand', scope: 'retail', field: '饰品金价(内地)', unit: '元/克',
        dates: brandLastDate === '2026-11-30' ? ['2026-11-27', '2026-11-30'] : ['2026-11-27', '2026-11-28'],
        values: brandLastDate === '2026-11-30' ? [1093.0, 1103.0] : [1093.0, 1103.0],
      },
    },
    current: {
      'cn.au9999': {
        price: 783.62, prevClose: 785.0, change: -1.38, changePercent: -0.001758,
        asOf: '2026-11-30', inProgress: true, nightSession: false,
      },
      'intl.spot': {
        price: 3658.6, prevClose: 3653.72, change: 4.88, changePercent: 0.001336,
        asOf: '2026-11-30', inProgress: true, nightSession: false,
      },
      'brand.zdf': {
        price: 1103, prevClose: 1093, change: 10, changePercent: 0.009149,
        asOf: '2026-11-30', inProgress: true, nightSession: false,
      },
    },
  };
}

const STATE = {
  range: 'month',
  selectedSeries: ['intl.spot', 'cn.au9999'],
  selectedBrands: ['brand.zdf'],
  search: '',
};

test('锚点取快照的最新报价日，不是浏览器时钟', () => {
  const view = deriveView(makeSnapshot(), STATE);
  assert.equal(view.anchorDate, '2026-11-30');
});

test('摘要卡：Au99.99 与国际金价的现价来自 current', () => {
  const view = deriveView(makeSnapshot(), STATE);
  assert.equal(view.cards.au9999.price, 783.62);
  assert.equal(view.cards.au9999.change, -1.38);
  assert.ok(Math.abs(view.cards.au9999.changePercent - -1.38 / 785.0) < 1e-6);
  assert.equal(view.cards.intl.price, 3658.6);
});

test('摘要卡：品牌价区间只统计零售口径渠道', () => {
  const view = deriveView(makeSnapshot(), STATE);
  assert.equal(view.cards.brandRange.count, 1);
  assert.equal(view.cards.brandRange.min, 1103);
  assert.equal(view.cards.brandRange.max, 1103);
});

test('溢价：基准取该渠道价格同一日期的 Au99.99 收盘价', () => {
  const view = deriveView(makeSnapshot(), STATE);
  const row = view.tableRows.find((r) => r.id === 'brand.zdf');
  assert.equal(row.baselineDate, '2026-11-30');
  assert.ok(Math.abs(row.premium - (1103 - 783.62)) < 1e-9);
});

test('溢价：基准日回退到之前最近的一根（品牌在交易所休市日发布）', () => {
  const view = deriveView(makeSnapshot({ brandLastDate: '2026-11-28' }), STATE);
  const row = view.tableRows.find((r) => r.id === 'brand.zdf');
  assert.equal(row.baselineDate, '2026-11-28');
  assert.ok(Math.abs(row.premium - (1103 - 785.0)) < 1e-9);
});

test('表格行带齐口径字段名与分组', () => {
  const view = deriveView(makeSnapshot(), STATE);
  const row = view.tableRows.find((r) => r.id === 'brand.zdf');
  assert.equal(row.label, '周大福');
  assert.equal(row.field, '饰品金价(内地)');
  assert.equal(row.scope, 'retail');
  assert.equal(row.asOf, '2026-11-30');
});

test('表格可按名称或口径字段搜索', () => {
  const snapshot = makeSnapshot();
  const hit = deriveView(snapshot, { ...STATE, search: '周大' });
  assert.equal(hit.tableRows.length, 1);
  const byField = deriveView(snapshot, { ...STATE, search: '饰品金价' });
  assert.equal(byField.tableRows.length, 1);
  const miss = deriveView(snapshot, { ...STATE, search: '不存在的渠道' });
  assert.equal(miss.tableRows.length, 0);
});

test('图表按区间相对数据锚点切片', () => {
  const view = deriveView(makeSnapshot(), { ...STATE, range: 'week' });
  const zdf = view.charts.domestic.find((s) => s.id === 'brand.zdf');
  assert.ok(zdf.points.some(([date]) => date === '2026-11-30'), '近一周应包含 11-30');
  const month = deriveView(makeSnapshot(), { ...STATE, range: 'month' });
  assert.ok(month.charts.domestic.find((s) => s.id === 'brand.zdf').points.length >= 1);
});

test('图表按序列分组：国际图与国际序列，国内图含交易所与品牌', () => {
  const view = deriveView(makeSnapshot(), STATE);
  assert.deepEqual(view.charts.intl.map((s) => s.id), ['intl.spot']);
  assert.deepEqual(view.charts.domestic.map((s) => s.id), ['cn.au9999', 'brand.zdf']);
});

test('图表条目带 inProgressDate，供空心圆标注', () => {
  const view = deriveView(makeSnapshot(), STATE);
  const spot = view.charts.intl[0];
  assert.equal(spot.inProgressDate, '2026-11-30');
});

test('实时补齐只改国际卡片的现价与涨跌，图表对象不动', () => {
  const view = deriveView(makeSnapshot(), STATE);
  const before = view;
  const after = applyLiveUpdate(view, {
    'intl.spot': {
      price: 3662.39,
      // 腾讯的涨跌幅在边界上已换算成比率（见 buildLiveQuote）
      changePercent: 0.0023,
      prevClose: 3654.15,
      date: '2026-11-30',
      time: '21:12:00',
    },
  });
  assert.equal(after.cards.intl.price, 3662.39);
  assert.equal(after.cards.intl.changePercent, 0.0023);
  assert.equal(formatPercent(after.cards.intl.changePercent), '+0.23%');
  assert.equal(after.cards.intl.change, 3662.39 - 3654.15);
  assert.equal(after.cards.intl.live.date, '2026-11-30');
  assert.equal(after.charts, before.charts, '图表数据不应被实时补齐改动');
  assert.equal(after.cards.au9999.price, before.cards.au9999.price, '国内卡不应被改动');
});

test('腾讯响应拆行', () => {
  const text = 'v_hf_XAU="3662.39,0.23,3662.39,3662.74,3704.27,3646.53,21:12:00,3654.15,3654.39,0,0,0,2026-11-30,伦敦金（现货黄金）";';
  const parsed = parseTencentText(text);
  assert.equal(parsed.hf_XAU[0], '3662.39');
  assert.equal(parsed.hf_XAU[12], '2026-11-30');
  assert.equal(parsed.hf_XAU[13], '伦敦金（现货黄金）');
});

test('腾讯响应拆多行', () => {
  const text = 'v_hf_XAU="1,2,3,4,5,6,7,8,9,0,0,0,2026-11-30,伦敦金（现货黄金）";\n'
    + 'v_hf_GC="10,11,12,13,14,15,16,17,18,0,0,0,2026-11-30,纽约黄金";';
  const parsed = parseTencentText(text);
  assert.equal(parsed.hf_XAU[0], '1');
  assert.equal(parsed.hf_GC[13], '纽约黄金');
});

test('品牌 chip 的勾选状态必须由选中集合初始化（否则用户碰一次 chip 就会清空默认选择）', () => {
  const chips = buildBrandChips(
    [{ id: 'brand.zdf', label: '周大福' }, { id: 'brand.lfx', label: '老凤祥' }, { id: 'brand.cb', label: '菜百' }],
    ['brand.zdf', 'brand.lfx'],
  );
  assert.deepEqual(chips.map((c) => [c.id, c.checked]), [
    ['brand.zdf', true],
    ['brand.lfx', true],
    ['brand.cb', false],
  ]);
});

test('品牌 chip 列表里每一项都有可访问的名字', () => {
  const chips = buildBrandChips([{ id: 'brand.zdf', label: '周大福' }], []);
  assert.equal(chips[0].label, '周大福');
  assert.ok(chips[0].label.length > 0);
});

/* ---------- 实时报价解析 ---------- */

const XAU_FIELDS = [
  '3662.39', '-1.79', '3662.39', '3662.74', '3704.27', '3646.53',
  '21:12:00', '3654.15', '3654.39', '0', '0', '0',
  '2026-11-30', '伦敦金（现货黄金）',
];

test('腾讯报价：涨跌幅百分数换算成比率（否则页面会显示 -179%）', () => {
  const quote = buildLiveQuote('hf_XAU', XAU_FIELDS);
  assert.equal(quote.price, 3662.39);
  assert.equal(quote.changePercent, -1.79 / 100);
  assert.equal(formatPercent(quote.changePercent), '-1.79%');
  assert.equal(quote.prevClose, 3654.15);
  assert.equal(quote.date, '2026-11-30');
  assert.equal(quote.time, '21:12:00');
  assert.equal(quote.source, 'tencent:hf_XAU');
});

test('腾讯报价：字段数不是 14 则报错', () => {
  assert.throws(() => buildLiveQuote('hf_XAU', XAU_FIELDS.slice(0, 13)), /缺少/);
  assert.throws(() => buildLiveQuote('hf_XAU', undefined), /缺少/);
});

test('腾讯报价：品种名不符则报错（防上游 code 漂移）', () => {
  const fields = [...XAU_FIELDS.slice(0, 13), '纽约黄金'];
  assert.throws(() => buildLiveQuote('hf_XAU', fields), /品种名不符/);
});

test('腾讯报价：日期格式、最高最低、最新价都会被校验', () => {
  assert.throws(
    () => buildLiveQuote('hf_XAU', [...XAU_FIELDS.slice(0, 12), '2026/11/30', '伦敦金（现货黄金）']),
    /日期字段异常/,
  );
  const swapped = [...XAU_FIELDS];
  swapped[4] = '3600.00';
  swapped[5] = '3700.00';
  assert.throws(() => buildLiveQuote('hf_XAU', swapped), /最高\/最低颠倒/);
  const zeroPrice = [...XAU_FIELDS];
  zeroPrice[0] = '0';
  assert.throws(() => buildLiveQuote('hf_XAU', zeroPrice), /最新价非法/);
});

/* ---------- 摘要卡与搜索解耦 ---------- */

test('搜索只过滤表格，不改摘要卡的品牌区间', () => {
  const snapshot = makeSnapshot();
  const base = deriveView(snapshot, STATE);
  const searched = deriveView(snapshot, { ...STATE, search: '周大' });
  assert.equal(searched.tableRows.length, 1);
  assert.equal(searched.cards.brandRange.count, base.cards.brandRange.count);
  assert.equal(searched.cards.brandRange.min, base.cards.brandRange.min);
  assert.equal(searched.cards.brandRange.max, base.cards.brandRange.max);
});

test('快照里 CI 留下的腾讯报价不会让卡片挂「实时」角标', () => {
  const snapshot = makeSnapshot();
  snapshot.current['intl.spot'].live = {
    price: 3662.39, changePercent: -1.79, date: '2026-11-30', time: '21:12:00',
  };
  const view = deriveView(snapshot, STATE);
  assert.equal(view.cards.intl.live, undefined, '未做浏览器实时补齐时不应有 live');
  assert.equal(view.cards.intl.price, 3658.6, '主数字仍是日线收盘价');
});

/* ---------- 十字线 tooltip ---------- */

test('tooltip：序列当天没有 bar 时取之前最近的一根，并标出实际日期', () => {
  const paths = [
    {
      id: 'cn.au9999',
      markers: [
        { date: '2026-11-27', value: 784, inProgress: false },
        { date: '2026-11-30', value: 783.62, inProgress: true },
      ],
    },
    {
      id: 'brand.zdf',
      markers: [{ date: '2026-11-27', value: 1093, inProgress: false }],
    },
  ];
  const rows = buildTooltipRows(paths, '2026-11-30');
  assert.equal(rows.length, 2);

  const au = rows.find((r) => r.id === 'cn.au9999');
  assert.equal(au.carried, false);
  assert.equal(au.value, 783.62);
  assert.ok(Math.abs(au.change - (783.62 - 784)) < 1e-9);
  assert.equal(au.inProgress, true);

  const zdf = rows.find((r) => r.id === 'brand.zdf');
  assert.equal(zdf.carried, true);
  assert.equal(zdf.date, '2026-11-27');
  assert.equal(zdf.value, 1093);
});

test('tooltip：区间内第一个点没有前值，涨跌为 null', () => {
  const paths = [{ id: 'cn.au9999', markers: [{ date: '2026-11-27', value: 784, inProgress: false }] }];
  const rows = buildTooltipRows(paths, '2026-11-27');
  assert.equal(rows[0].change, null);
});

test('tooltip：日期早于序列起点则不返回该行', () => {
  const paths = [{ id: 'cn.au9999', markers: [{ date: '2026-11-27', value: 784, inProgress: false }] }];
  assert.deepEqual(buildTooltipRows(paths, '2026-11-26'), []);
  assert.deepEqual(buildTooltipRows([], '2026-11-27'), []);
  assert.deepEqual(buildTooltipRows(undefined, '2026-11-27'), []);
});


test('摘要卡：主流品牌区间同时给出最低/最高价对应的品牌名', () => {
  const snapshot = makeSnapshot();
  snapshot.series['brand.lfx'] = {
    label: '老凤祥', group: 'brand', scope: 'retail', field: '足金价格', unit: '元/克',
    dates: ['2026-11-27', '2026-11-30'],
    values: [1088.0, 1095.0],
  };
  snapshot.current['brand.lfx'] = {
    price: 1095, prevClose: 1088, change: 7, changePercent: 0.006434,
    asOf: '2026-11-30', inProgress: true, nightSession: false,
  };
  const view = deriveView(snapshot, STATE);
  assert.equal(view.cards.brandRange.count, 2);
  assert.equal(view.cards.brandRange.min, 1095);
  assert.equal(view.cards.brandRange.max, 1103);
  assert.equal(view.cards.brandRange.minLabel, '老凤祥');
  assert.equal(view.cards.brandRange.maxLabel, '周大福');
});

test('快照过期判定看 checkedAt：数据旧但刚校验过不算过期', () => {
  const snapshot = makeSnapshot();
  snapshot.meta.generatedAt = '2026-11-10T15:20:11+08:00';
  snapshot.meta.checkedAt = '2026-11-30T15:20:11+08:00';
  const fresh = deriveView(snapshot, STATE, new Date('2026-11-30T16:00:00+08:00'));
  assert.equal(fresh.fetchStale, false);
  const stale = deriveView(snapshot, STATE, new Date('2026-12-01T16:00:00+08:00'));
  assert.equal(stale.fetchStale, true);
});
