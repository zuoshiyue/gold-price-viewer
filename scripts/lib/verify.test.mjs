import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  verifySeries,
  verifyTencentName,
  verifyFieldName,
  verifyUnit,
} from './verify.mjs';

const DAY = 86400000;

/** 造一段"正常"的日线：change = close − 上一根 close，percent = change / 上一根 close。 */
function goodBars(count = 40, endDate = '2026-11-30') {
  const bars = [];
  let prevClose = 100;
  for (let i = 0; i < count; i += 1) {
    const close = prevClose + 1;
    const change = i === 0 ? 0 : close - prevClose;
    const percent = i === 0 ? 0 : change / prevClose;
    const day = new Date(`${endDate}T00:00:00Z`).getTime() - (count - 1 - i) * DAY;
    bars.push({
      day: new Date(day).toISOString().slice(0, 10).replaceAll('-', '/'),
      open: close, high: close, low: close, close, change, percent,
    });
    prevClose = close;
  }
  return bars;
}

test('自检：正常序列没有错误', () => {
  const out = verifySeries(goodBars(), { today: '2026-11-30' });
  assert.deepEqual(out.errors, []);
});

test('自检：上游 change 与重算值不符则报错', () => {
  const bars = goodBars();
  bars[10].change = bars[10].change + 0.5;
  const out = verifySeries(bars, { today: '2026-11-30' });
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0], /涨跌/);
});

test('自检：上游 percent 写成百分数则报错', () => {
  const bars = goodBars();
  bars[10].percent = bars[10].percent * 100;
  const out = verifySeries(bars, { today: '2026-11-30' });
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0], /percent/i);
});

test('自检：点数不足 30 则报错', () => {
  const out = verifySeries(goodBars(29), { today: '2026-11-30' });
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0], /点数|不足/);
});

test('自检：末根 bar 距今超过 12 天则报错，11 天不报', () => {
  const old = verifySeries(goodBars(40, '2026-11-17'), { today: '2026-11-30' });
  assert.equal(old.errors.length, 1);
  assert.match(old.errors[0], /陈旧|距今/);

  const recent = verifySeries(goodBars(40, '2026-11-19'), { today: '2026-11-30' });
  assert.deepEqual(recent.errors, []);
});

test('自检：日期重复则报错', () => {
  const bars = goodBars();
  bars[5] = { ...bars[5], day: bars[4].day };
  const out = verifySeries(bars, { today: '2026-11-30' });
  assert.ok(out.errors.length >= 1);
  assert.match(out.errors.join(' '), /日期|升序|重复/);
});

test('自检：上游 change 整体缺失只记警告，不算错误', () => {
  const bars = goodBars().map((b) => ({ day: b.day, open: b.open, high: b.high, low: b.low, close: b.close }));
  const out = verifySeries(bars, { today: '2026-11-30' });
  assert.deepEqual(out.errors, []);
  assert.ok(out.warnings.length >= 1);
  assert.match(out.warnings[0], /change/);
});

test('自检：prevZero 标记的 bar 不参与 change/percent 比对', () => {
  const bars = goodBars();
  bars[10] = { ...bars[10], change: 999, percent: 9, prevZero: true };
  const out = verifySeries(bars, { today: '2026-11-30' });
  assert.deepEqual(out.errors, []);
});

test('自检：chainBroken 标记的 bar 不参与 change/percent 比对', () => {
  const bars = goodBars();
  bars[10] = { ...bars[10], change: 999, percent: 9, chainBroken: true };
  const out = verifySeries(bars, { today: '2026-11-30' });
  assert.deepEqual(out.errors, []);
});

test('自检：末根 bar 日期不是今天不算错误（不能假设最后一根就是今天）', () => {
  const out = verifySeries(goodBars(40, '2026-11-27'), { today: '2026-11-30' });
  assert.deepEqual(out.errors, []);
});

test('品种名校验：一致返回 null，不一致返回说明', () => {
  assert.equal(verifyTencentName('纽约黄金', '纽约黄金'), null);
  assert.match(verifyTencentName('伦敦金现', '伦敦金（现货黄金）'), /品种/);
});

test('口径字段名校验：一致返回 null，不一致返回说明', () => {
  assert.equal(verifyFieldName('黄金价格', '黄金价格'), null);
  assert.match(verifyFieldName('黄金9999', '黄金T+D'), /字段名/);
});

test('单位校验：一致返回 null，不一致返回说明（防止 code 写错静默返回无关商品）', () => {
  assert.equal(verifyUnit('元/克', '元/克'), null);
  assert.match(verifyUnit('元/公斤', '元/克'), /单位/);
});
