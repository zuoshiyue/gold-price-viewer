import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanBars,
  recomputeChanges,
  mergeUnion,
  buildCurrent,
  pickBaseline,
  computePremium,
  contentFingerprint,
  stabilizeSnapshot,
  HEARTBEAT_HOURS,
} from './transform.mjs';

const bar = (day, close, extra = {}) => ({ day, open: close, high: close, low: close, close, ...extra });

test('清洗：丢弃 close 为 0 的占位 bar', () => {
  const out = cleanBars([bar('2026/11/27', 100), bar('2026/11/28', 0), bar('2026/11/30', 110)]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((b) => b.day), ['2026/11/27', '2026/11/30']);
});

test('清洗：丢弃 close 为 null / undefined 的 bar', () => {
  const out = cleanBars([bar('2026/11/27', 100), { day: '2026/11/28', close: null }, bar('2026/11/30', 110)]);
  assert.equal(out.length, 2);
});

test('清洗：潮宏基式场景 —— 连续零值后接真实值', () => {
  const out = cleanBars([bar('2026/07/01', 0), bar('2026/07/02', 0), bar('2026/07/03', 100), bar('2026/07/04', 110)]);
  assert.deepEqual(out.map((b) => b.close), [100, 110]);
});

test('清洗：被丢弃零值 bar 的后继打上 prevZero 标记（其上游 change 相对 0 算，必然失真）', () => {
  const out = cleanBars([bar('2026/07/01', 0), bar('2026/07/02', 100), bar('2026/07/03', 110)]);
  assert.equal(out[0].prevZero, true);
  assert.equal(out[1].prevZero, undefined);
});

test('清洗：无占位 bar 时不产生 prevZero 标记', () => {
  const out = cleanBars([bar('2026/07/01', 100), bar('2026/07/02', 110)]);
  assert.equal(out[0].prevZero, undefined);
});

test('清洗：同一日期出现多次只保留最后一次出现的值', () => {
  const out = cleanBars([
    bar('2026/07/01', 100),
    bar('2026/07/02', 1285.396, { change: -2.44 }),
    bar('2026/07/02', 1276.626, { change: -8.77 }),
    bar('2026/07/03', 1273.1, { change: -3.526 }),
  ]);
  assert.deepEqual(out.map((b) => b.day), ['2026/07/01', '2026/07/02', '2026/07/03']);
  assert.equal(out[1].close, 1276.626);
});

test('清洗：去重导致链断裂的那根标记 chainBroken（其上游 change 相对被丢弃的 bar）', () => {
  const out = cleanBars([
    bar('2026/07/01', 1287.84),
    bar('2026/07/02', 1285.396, { change: -2.44 }),
    bar('2026/07/02', 1276.626, { change: -8.77 }),
    bar('2026/07/03', 1273.1, { change: -3.526 }),
  ]);
  assert.equal(out[1].chainBroken, true);
  assert.equal(out[2].chainBroken, undefined);
});

test('清洗：没有去重时不产生 chainBroken 标记', () => {
  const out = cleanBars([
    bar('2026/07/01', 100),
    bar('2026/07/02', 110, { change: 10 }),
    bar('2026/07/03', 99, { change: -11 }),
  ]);
  for (const b of out) assert.equal(b.chainBroken, undefined);
});

test('重算涨跌：三根序列', () => {
  const out = recomputeChanges([bar('2026/11/26', 100), bar('2026/11/27', 110), bar('2026/11/30', 99)]);
  assert.deepEqual(out.changes, [0, 10, -11]);
  assert.deepEqual(out.percents, [0, 0.1, -0.1]);
});

test('重算涨跌：单根序列', () => {
  const out = recomputeChanges([bar('2026/11/30', 100)]);
  assert.deepEqual(out.changes, [0]);
  assert.deepEqual(out.percents, [0]);
});

test('重算涨跌：日期与值与输入等长同序', () => {
  const input = [bar('2026/11/26', 100), bar('2026/11/30', 110)];
  const out = recomputeChanges(input);
  assert.equal(out.dates.length, 2);
  assert.equal(out.values.length, 2);
  assert.equal(out.dates[0], '2026-11-26');
  assert.equal(out.values[1], 110);
});

test('重算涨跌：日期归一为 YYYY-MM-DD', () => {
  const out = recomputeChanges([bar('2026/11/26', 100), bar('2026/11/30', 110)]);
  assert.deepEqual(out.dates, ['2026-11-26', '2026-11-30']);
});

test('合并：日期取并集，同日期以新值为准', () => {
  const out = mergeUnion(
    { dates: ['2026-11-27', '2026-11-28'], values: [784, 785] },
    { dates: ['2026-11-28', '2026-11-30'], values: [999, 786] },
  );
  assert.deepEqual(out.dates, ['2026-11-27', '2026-11-28', '2026-11-30']);
  assert.deepEqual(out.values, [784, 999, 786]);
});

test('合并：上游撤回当日 bar 时日期轴不变短', () => {
  const out = mergeUnion(
    { dates: ['2026-11-28', '2026-11-30'], values: [1093, 1103] },
    { dates: ['2026-11-30'], values: [1103] },
  );
  assert.deepEqual(out.dates, ['2026-11-28', '2026-11-30']);
  assert.equal(out.values.length, 2);
});

test('合并：超过上限时只保留最近的上限个日期', () => {
  const out = mergeUnion(
    null,
    { dates: ['2026-11-26', '2026-11-27', '2026-11-28'], values: [1, 2, 3] },
    2,
  );
  assert.deepEqual(out.dates, ['2026-11-27', '2026-11-28']);
  assert.deepEqual(out.values, [2, 3]);
});

test('合并：既有为空时直接用新的', () => {
  const out = mergeUnion(null, { dates: ['2026-11-30'], values: [786] }, 900);
  assert.deepEqual(out.dates, ['2026-11-30']);
  assert.deepEqual(out.values, [786]);
});

test('当前价：两点序列', () => {
  const out = buildCurrent({ dates: ['2026-11-27', '2026-11-30'], values: [784, 786] }, '2026-11-30');
  assert.equal(out.price, 786);
  assert.equal(out.prevClose, 784);
  assert.equal(out.change, 2);
  assert.ok(Math.abs(out.changePercent - 2 / 784) < 1e-6);
  assert.equal(out.asOf, '2026-11-30');
  assert.equal(out.inProgress, true);
});

test('当前价：单点序列没有昨收', () => {
  const out = buildCurrent({ dates: ['2026-11-30'], values: [786] }, '2026-11-30');
  assert.equal(out.price, 786);
  assert.equal(out.prevClose, null);
  assert.equal(out.change, null);
  assert.equal(out.changePercent, null);
});

test('当前价：末日期不是今天则不是进行中', () => {
  const out = buildCurrent({ dates: ['2026-11-27'], values: [784] }, '2026-11-30');
  assert.equal(out.inProgress, false);
  assert.equal(out.asOf, '2026-11-27');
});

test('当前价：涨跌额四舍五入到 2 位小数（避免浮点噪声）', () => {
  const out = buildCurrent({ dates: ['2026-11-27', '2026-11-30'], values: [3653.72, 3644.84] }, '2026-11-30');
  assert.equal(out.change, -8.88);
  assert.ok(Math.abs(out.changePercent - (-8.88 / 3653.72)) < 1e-6);
});

test('当前价：夜盘归属下一交易日，数据日期晚于当天时仍是进行中', () => {
  const out = buildCurrent({ dates: ['2026-11-30', '2026-12-01'], values: [784.93, 784.99] }, '2026-11-30');
  assert.equal(out.inProgress, true);
  assert.equal(out.nightSession, true);
  assert.equal(out.asOf, '2026-12-01');
});

test('当前价：数据日期就是当天时不是夜盘', () => {
  const out = buildCurrent({ dates: ['2026-11-27', '2026-11-30'], values: [784, 785] }, '2026-11-30');
  assert.equal(out.inProgress, true);
  assert.equal(out.nightSession, false);
});

test('基准取值：目标日期存在则精确命中', () => {
  const out = pickBaseline({ dates: ['2026-11-27', '2026-11-30'], values: [784, 786] }, '2026-11-30');
  assert.deepEqual(out, { close: 786, date: '2026-11-30' });
});

test('基准取值：目标日期不存在则取之前最近的一根', () => {
  const out = pickBaseline({ dates: ['2026-11-27', '2026-11-30'], values: [784, 786] }, '2026-11-28');
  assert.deepEqual(out, { close: 784, date: '2026-11-27' });
});

test('基准取值：目标日期早于全部数据则返回 null', () => {
  const out = pickBaseline({ dates: ['2026-11-27'], values: [784] }, '2026-11-01');
  assert.equal(out, null);
});

test('溢价：渠道价减基准价', () => {
  const out = computePremium(
    { dates: ['2026-11-27', '2026-11-30'], values: [1093, 1103] },
    { dates: ['2026-11-27', '2026-11-30'], values: [784, 785.5] },
  );
  assert.equal(out.premium, 1103 - 785.5);
  assert.equal(out.baselineDate, '2026-11-30');
});

test('溢价：基准缺失时返回 null 而不是 0', () => {
  const out = computePremium(
    { dates: ['2026-11-27'], values: [1093] },
    { dates: ['2026-11-30'], values: [785.5] },
  );
  assert.equal(out.premium, null);
  assert.equal(out.baselineDate, null);
});

function fakeSnapshot(generatedAt, { checkedAt = generatedAt, price = 100, liveTime = '10:00:00' } = {}) {
  return {
    meta: {
      generatedAt,
      checkedAt,
      latestDataDate: '2026-11-30',
      schemaVersion: 4,
      sources: [{ name: 's', url: 'https://example.test' }],
      notes: { priceBasis: 'x' },
      staleSeries: [],
    },
    series: {
      'cn.au9999': { label: 'Au9999', group: 'cn', scope: null, field: '黄金9999', unit: '元/克', dates: ['2026-11-30'], values: [price] },
    },
    current: {
      'cn.au9999': {
        price, prevClose: 99, change: price - 99, changePercent: 0.01,
        asOf: '2026-11-30', inProgress: true, nightSession: false,
        live: { price, time: liveTime, source: 'tencent:hf_XAU' },
      },
    },
  };
}

test('contentFingerprint: 忽略时间戳与 current.live 报价', () => {
  const a = fakeSnapshot('2026-11-30T15:00:00+08:00', { liveTime: '10:00:00' });
  const b = fakeSnapshot('2026-11-30T16:00:00+08:00', { liveTime: '11:00:00' });
  assert.equal(contentFingerprint(a), contentFingerprint(b));
  const c = fakeSnapshot('2026-11-30T16:00:00+08:00', { price: 101 });
  assert.notEqual(contentFingerprint(a), contentFingerprint(c));
});

test('stabilizeSnapshot: 数据没变且心跳未到时不写盘，保留 generatedAt/checkedAt', () => {
  const existing = fakeSnapshot('2026-11-30T15:00:00+08:00');
  const fresh = fakeSnapshot('2026-11-30T15:30:00+08:00');
  const decided = stabilizeSnapshot(existing, fresh, { nowIso: '2026-11-30T15:30:00+08:00' });
  assert.equal(decided.changed, false);
  assert.equal(decided.wrote, false);
  assert.equal(decided.snapshot.meta.generatedAt, '2026-11-30T15:00:00+08:00');
  assert.equal(decided.snapshot.meta.checkedAt, '2026-11-30T15:00:00+08:00');
});

test('stabilizeSnapshot: 心跳到点只刷 checkedAt，generatedAt 不变', () => {
  const existing = fakeSnapshot('2026-11-30T15:00:00+08:00');
  const later = '2026-11-30T18:30:00+08:00';
  const decided = stabilizeSnapshot(existing, fakeSnapshot(later), { nowIso: later, heartbeatHours: HEARTBEAT_HOURS });
  assert.equal(decided.changed, false);
  assert.equal(decided.wrote, true);
  assert.equal(decided.snapshot.meta.generatedAt, '2026-11-30T15:00:00+08:00');
  assert.equal(decided.snapshot.meta.checkedAt, later);
});

test('stabilizeSnapshot: 价格变化时刷新 generatedAt 并写盘', () => {
  const existing = fakeSnapshot('2026-11-30T15:00:00+08:00');
  const later = '2026-11-30T15:30:00+08:00';
  const decided = stabilizeSnapshot(existing, fakeSnapshot(later, { price: 101 }), { nowIso: later });
  assert.equal(decided.changed, true);
  assert.equal(decided.wrote, true);
  assert.equal(decided.snapshot.meta.generatedAt, later);
});

test('stabilizeSnapshot: 无既有快照或缺少 checkedAt 时首次必须写盘', () => {
  const fresh = fakeSnapshot('2026-11-30T15:00:00+08:00');
  assert.equal(stabilizeSnapshot(null, fresh, { nowIso: fresh.meta.generatedAt }).wrote, true);
  const legacy = fakeSnapshot('2026-11-30T15:00:00+08:00');
  delete legacy.meta.checkedAt;
  assert.equal(stabilizeSnapshot(legacy, fresh, { nowIso: fresh.meta.generatedAt }).wrote, true);
});
