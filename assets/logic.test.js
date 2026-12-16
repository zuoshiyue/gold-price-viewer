import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RANGES,
  STALE_HOURS,
  DATA_STALE_DAYS,
  parseDateOnly,
  selectRange,
  sliceSeries,
  buildSmoothPath,
  formatPrice,
  formatDelta,
  deltaClass,
  isStale,
  isDataStale,
  nearestByX,
  formatStamp,
  formatPercent,
  summarizeSeries,
  dateTime,
  formatBeijingStamp,
  ageText,
  describeFreshness,
} from './logic.js';

test('区间常量含四档', () => {
  assert.deepEqual(RANGES, { week: 7, month: 30, year: 365, year3: 1095 });
  assert.equal(STALE_HOURS, 6);
  assert.equal(DATA_STALE_DAYS, 10);
});

test('日期按北京时间零点解析，不因 UTC 前移一天', () => {
  const d = parseDateOnly('2026-11-30');
  // 用绝对时刻断言：北京时间 11-30 零点 = UTC 11-29 16:00。
  // 断言不能用 getDate() 这类本地时间 getter —— 那是**测试自身**的时区依赖，
  // 在 UTC 的 CI runner 上会读成 29 号（GitHub runner 就是 UTC）。
  assert.equal(d.toISOString(), '2026-11-29T16:00:00.000Z');
  // 换算回北京时间应该还是 11-30
  assert.equal(new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10), '2026-11-30');
});

test('日期解析与时区无关（换 TZ 结果不变）', () => {
  const original = process.env.TZ;
  const results = [];
  for (const tz of ['UTC', 'America/New_York', 'Asia/Shanghai']) {
    process.env.TZ = tz;
    const d = parseDateOnly('2026-11-30');
    results.push([d.getTime(), new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10)]);
  }
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
  assert.equal(results[0][0], results[1][0]);
  assert.equal(results[0][0], results[2][0]);
  assert.equal(results[0][1], '2026-11-30');
  assert.equal(results[1][1], '2026-11-30');
  assert.equal(results[2][1], '2026-11-30');
});

test('切片以数据锚点为基准，不是浏览器时钟', () => {
  const dates = ['2026-11-01', '2026-11-20', '2026-11-28', '2026-11-30'];
  const out = selectRange(dates, 'week', '2026-11-30');
  assert.equal(out.rangeStartIdx, 2);
  assert.equal(out.startIdx, 1);
  assert.equal(out.endIdx, 3);
});

test('切片：快照落后时仍能切出内容，不渲染空图', () => {
  const dates = ['2026-11-01', '2026-11-20', '2026-11-28', '2026-11-30'];
  const out = selectRange(dates, 'week', '2026-12-05');
  assert.ok(out.rangeStartIdx < dates.length);
  assert.ok(sliceSeries(dates, [1, 2, 3, 4], out.startIdx, out.endIdx).length >= 1);
});

test('切片：未知区间回落���近一月', () => {
  const dates = ['2026-11-01', '2026-11-30'];
  const out = selectRange(dates, 'nope', '2026-11-30');
  assert.equal(out.rangeStartIdx, 0);
});

test('切片：区间内没有数据时 rangeStartIdx 指向末尾', () => {
  const dates = ['2020-01-01', '2020-02-01'];
  const out = selectRange(dates, 'week', '2026-11-30');
  assert.equal(out.rangeStartIdx, dates.length);
  assert.equal(out.startIdx, dates.length - 1);
});

test('截取序列长度与索引区间一致', () => {
  const dates = ['2026-11-01', '2026-11-20', '2026-11-28', '2026-11-30'];
  const out = sliceSeries(dates, [1, 2, 3, 4], 1, 3);
  assert.deepEqual(out, [['2026-11-20', 2], ['2026-11-28', 3], ['2026-11-30', 4]]);
});

test('平滑曲线不过冲：所有控制点 y 落在数据值域内', () => {
  let seed = 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let round = 0; round < 20; round += 1) {
    const points = [];
    let value = 100;
    for (let i = 0; i < 12; i += 1) {
      value += (rand() - 0.4) * 40;
      points.push([`2026-11-${String(i + 1).padStart(2, '0')}`, value]);
    }
    const values = points.map(([, v]) => v);
    const min = Math.min(...values);
    const max = Math.max(...values);
    // y 用恒等映射，这样路径里的 y 坐标就等于数据值，可直接比对值域
    const d = buildSmoothPath(points, (date) => indexOf(date), (v) => v);
    for (const y of pathYs(d)) {
      assert.ok(y >= min - 0.01 && y <= max + 0.01, `曲线 y=${y} 越出值域 [${min}, ${max}]`);
    }
  }
});

/** 取出路径里所有控制点的 y 值（M: x y；C: x1 y1 x2 y2 x y）。 */
function pathYs(d) {
  const ys = [];
  for (const token of d.match(/[MC][^MC]*/g) ?? []) {
    const nums = token.slice(1).trim().split(/[,\s]+/).map(Number).filter((n) => !Number.isNaN(n));
    for (let i = 1; i < nums.length; i += 2) ys.push(nums[i]);
  }
  return ys;
}

function indexOf(date) {
  return Number(date.slice(-2)) - 1;
}

test('平滑曲线：两点返回一段线，空数组返回空串', () => {
  const two = buildSmoothPath([['2026-11-01', 1], ['2026-11-02', 2]], () => 0, (v) => v);
  assert.ok(two.startsWith('M'));
  assert.ok(two.includes('C'));
  assert.equal(buildSmoothPath([], () => 0, (v) => v), '');
});

test('价格格式化：两位小数，空值显示破折号', () => {
  assert.equal(formatPrice(1103), '1103.00');
  assert.equal(formatPrice(null), '—');
  assert.equal(formatPrice(undefined), '—');
  assert.equal(formatPrice(Number.NaN), '—');
});

test('涨跌格式化：带箭头，不单靠颜色表达', () => {
  assert.equal(formatDelta(1.5), '↑1.50');
  assert.equal(formatDelta(-1.5), '↓1.50');
  assert.equal(formatDelta(0), '持平');
  assert.equal(formatDelta(null), '—');
});

test('涨跌语义类名', () => {
  assert.equal(deltaClass(1), 'up');
  assert.equal(deltaClass(-1), 'down');
  assert.equal(deltaClass(0), 'flat');
  assert.equal(deltaClass(null), 'flat');
});

test('快照过期判定', () => {
  const now = new Date('2026-11-30T15:20:00+08:00');
  assert.equal(isStale('2026-11-30T13:20:00+08:00', now), false);
  assert.equal(isStale('2026-11-30T08:00:00+08:00', now), true);
  assert.equal(isStale(null, now), true);
  assert.equal(isStale('不是时间', now), true);
});

test('数据本身陈旧的判定（覆盖春节长假）', () => {
  const now = new Date('2026-11-30T15:20:00+08:00');
  assert.equal(isDataStale('2026-11-29', now), false);
  assert.equal(isDataStale('2026-11-20', now), false);
  assert.equal(isDataStale('2026-11-19', now), true);
  assert.equal(isDataStale('2026-11-15', now), true);
});

test('十字线取最近的数据点', () => {
  const items = [{ x: 10 }, { x: 30 }, { x: 50 }];
  assert.equal(nearestByX(items, 28).x, 30);
  assert.equal(nearestByX([], 10), null);
  assert.equal(nearestByX(null, 10), null);
});

test('抓取时间格式化', () => {
  assert.match(formatStamp('2026-11-30T15:20:11+08:00'), /11-30\s+15:20/);
});

/* ---------- 涨跌幅与区间统计 ---------- */

test('formatPercent：比率 ×100，正数带 + 号', () => {
  assert.equal(formatPercent(0.0256), '+2.56%');
  assert.equal(formatPercent(-0.01799), '-1.80%');
  assert.equal(formatPercent(0), '0.00%');
  assert.equal(formatPercent(null), '—');
  assert.equal(formatPercent(NaN), '—');
  assert.equal(formatPercent(0.123456, 1), '+12.3%');
});

test('summarizeSeries：首尾、涨跌、最高、最低、点数', () => {
  const stats = summarizeSeries([
    ['2026-11-27', 100],
    ['2026-11-28', 120],
    ['2026-11-30', 90],
    ['2026-12-01', 110],
  ]);
  assert.equal(stats.count, 4);
  assert.equal(stats.change, 10);
  assert.equal(stats.changePercent, 0.1);
  assert.deepEqual(stats.high, { date: '2026-11-28', value: 120 });
  assert.deepEqual(stats.low, { date: '2026-11-30', value: 90 });
});

test('summarizeSeries：跳过空值，只有一个点时涨跌为 null', () => {
  const stats = summarizeSeries([
    ['2026-11-27', null],
    ['2026-11-28', 120],
  ]);
  assert.equal(stats.count, 1);
  assert.equal(stats.change, null);
  assert.equal(stats.changePercent, null);

  const single = summarizeSeries([['2026-11-27', 100]]);
  assert.equal(single.count, 1);
  assert.equal(single.change, null);
});

test('summarizeSeries：没有有效点返回 null', () => {
  assert.equal(summarizeSeries([]), null);
  assert.equal(summarizeSeries([['2026-11-27', null]]), null);
  assert.equal(summarizeSeries(undefined), null);
});

test('dateTime：与 parseDateOnly 同值，且缓存后重复调用不再构造 Date', () => {
  assert.equal(dateTime('2026-11-30'), parseDateOnly('2026-11-30').getTime());
  const first = dateTime('2026-12-04');
  const second = dateTime('2026-12-04');
  assert.equal(first, second);
  // 缓存不能把不同日期串在一起
  assert.notEqual(dateTime('2026-12-03'), dateTime('2026-12-04'));
});

/* ---------- 数据新鲜度 ---------- */

test('formatBeijingStamp 用北京时间展示快照时间', () => {
  assert.equal(formatBeijingStamp('2026-12-14T01:00:00Z'), '12-14 09:00');
  assert.equal(formatBeijingStamp(null), '未知');
  assert.equal(formatBeijingStamp('不是时间'), '不是时间');
});

test('ageText 输出相对时间', () => {
  const now = Date.parse('2026-12-14T02:00:00Z');
  assert.equal(ageText('2026-12-14T01:59:30Z', now), '刚刚');
  assert.equal(ageText('2026-12-14T01:30:00Z', now), '30 分钟前');
  assert.equal(ageText('2026-12-14T01:00:00Z', now), '1 小时前');
  assert.equal(ageText('2026-12-11T02:00:00Z', now), '3 天前');
  assert.equal(ageText('乱写', now), '');
});

test('describeFreshness 把实时部分与快照部分分开说', () => {
  const now = Date.parse('2026-12-14T02:00:00Z');
  const snapshotAt = '2026-12-14T01:00:00Z';

  const withLive = describeFreshness({ snapshotAt, liveAt: '2026-12-14T01:58:00Z', now });
  assert.match(withLive.text, /国际现货实时/);
  assert.match(withLive.text, /其余快照/);
  assert.match(withLive.text, /1 小时前/);
  assert.equal(withLive.state, 'live');

  const noLive = describeFreshness({ snapshotAt, now });
  assert.match(noLive.text, /抓取于/);
  assert.equal(noLive.state, 'ok');

  // 快照本身过期时不给绿字
  const staleLive = describeFreshness({ snapshotAt: '2026-12-11T02:00:00Z', liveAt: '2026-12-14T01:58:00Z', now });
  assert.equal(staleLive.state, 'stale');

  const stale = describeFreshness({ snapshotAt: '2026-12-11T02:00:00Z', now });
  assert.equal(stale.state, 'stale');
});


test('describeFreshness: 过期判定看 checkedAt 而不是 generatedAt', () => {
  const now = Date.parse('2026-12-14T02:00:00Z');
  const result = describeFreshness({
    snapshotAt: '2026-12-10T01:00:00Z',
    checkedAt: '2026-12-14T01:30:00Z',
    now,
  });
  assert.equal(result.state, 'ok');
  assert.match(result.text, /抓取于/);
  assert.match(result.text, /校验于/);
  assert.match(result.text, /30 分钟前/);
});

test('describeFreshness: 实时价存在但校验已过期仍判 stale', () => {
  const now = Date.parse('2026-12-14T02:00:00Z');
  const result = describeFreshness({
    snapshotAt: '2026-12-10T01:00:00Z',
    checkedAt: '2026-12-13T10:00:00Z',
    liveAt: '2026-12-14T01:58:00Z',
    now,
  });
  assert.equal(result.state, 'stale');
  assert.match(result.text, /国际现货实时/);
});
