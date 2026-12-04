import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SERIES_COLORS,
  SERIES_DASH,
  niceTicks,
  buildScales,
  buildChartModel,
  axisLabelBudget,
} from './chart.js';
import { SERIES } from '../scripts/lib/series.mjs';

const DASH_PATTERNS = [null, '7 4', '2 4', '10 4 2 4', '4 3', '12 5', '1 4', '6 3 2 3'];

test('色板覆盖全部 40 条序列', () => {
  for (const item of SERIES) {
    assert.match(SERIES_COLORS[item.id], /^#[0-9a-f]{6}$/, `${item.id} 缺颜色`);
  }
});

test('线型覆盖全部 40 条序列，且多序列不只靠颜色区分', () => {
  const distinct = new Set();
  for (const item of SERIES) {
    const dash = SERIES_DASH[item.id];
    assert.ok(dash === null || typeof dash === 'string', `${item.id} 的线型非法`);
    distinct.add(`${SERIES_COLORS[item.id]}|${dash}`);
  }
  // 颜色+线型组合的种类要足够多，避免同色同线型的两条线叠在一起
  assert.ok(distinct.size >= 24, `颜色+线型组合只有 ${distinct.size} 种，太少`);
});

test('刻度值可读且含首尾', () => {
  const ticks = niceTicks(0, 100, 5);
  assert.ok(ticks.length >= 4);
  assert.ok(ticks[0] <= 0);
  assert.ok(ticks[ticks.length - 1] >= 100);
  assert.deepEqual(niceTicks(5, 5), [5]);
});

test('Y 轴标签：大数值不带小数，否则 4 位数会被左边距截断', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 1400], ['2026-11-30', 2200]] }],
    width: 400,
    height: 240,
  });
  for (const label of model.yLabels) {
    assert.doesNotMatch(label.text, /\./, `刻度「${label.text}」不该带小数`);
  }
});

test('Y 轴标签：小数值保留两位小数', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 780], ['2026-11-30', 785]] }],
    width: 400,
    height: 240,
  });
  for (const label of model.yLabels) {
    assert.match(label.text, /\.\d\d$/, `刻度「${label.text}」该保留两位小数`);
  }
});

test('左边距够放下 4 位刻度标签', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 1400], ['2026-11-30', 2200]] }],
    width: 400,
    height: 240,
  });
  assert.ok(model.plot.left >= 52, `左边距 ${model.plot.left} 放不下 4 位刻度`);
});

test('X 轴范围覆盖所有序列日期的并集', () => {
  const scales = buildScales({
    series: [
      { id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]] },
      { id: 'b', points: [['2026-11-28', 3], ['2026-12-02', 4]] },
    ],
    width: 400,
    height: 240,
  });
  assert.ok(scales.x('2026-12-02') > scales.x('2026-11-30'));
  assert.ok(scales.x('2026-11-27') < scales.x('2026-11-30'));
});

test('X 轴标签来自并集，不是第一条序列', () => {
  const model = buildChartModel({
    series: [
      { id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]] },
      { id: 'b', points: [['2026-11-28', 3], ['2026-12-02', 4]] },
    ],
    width: 400,
    height: 240,
  });
  const latest = model.xLabels.at(-1);
  assert.equal(latest.text, '26/12/02');
});

test('每个数据点都成为 marker', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]] }],
    width: 400,
    height: 240,
  });
  assert.equal(model.paths[0].markers.length, 2);
});

test('当日进行中的点被标记出来', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]], inProgressDate: '2026-11-30' }],
    width: 400,
    height: 240,
  });
  const markers = model.paths[0].markers;
  assert.equal(markers.at(-1).inProgress, true);
  assert.equal(markers[0].inProgress, false);
});

test('没有 inProgressDate 时没有点被标记', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]] }],
    width: 400,
    height: 240,
  });
  for (const marker of model.paths[0].markers) assert.equal(marker.inProgress, false);
});

test('空序列不抛异常', () => {
  const model = buildChartModel({ series: [], width: 400, height: 240 });
  assert.deepEqual(model.paths, []);
  assert.deepEqual(model.yLabels, []);
});

test('曲线不过冲：所有控制点的像素 y 落在数据值域对应的像素区间内', () => {
  const points = [];
  let value = 100;
  for (let i = 0; i < 14; i += 1) {
    value += (i % 3 === 0 ? 30 : -12);
    points.push([`2026-11-${String(i + 1).padStart(2, '0')}`, value]);
  }
  const model = buildChartModel({ series: [{ id: 'a', points }], width: 400, height: 240 });
  const values = points.map(([, v]) => v);
  const top = model.scales.y(Math.max(...values));
  const bottom = model.scales.y(Math.min(...values));
  for (const y of pathYs(model.paths[0].d)) {
    assert.ok(
      y >= Math.min(top, bottom) - 0.02 && y <= Math.max(top, bottom) + 0.02,
      `控制点 y=${y} 越出值域像素区间 [${Math.min(top, bottom)}, ${Math.max(top, bottom)}]`,
    );
  }
});

function pathYs(d) {
  const ys = [];
  for (const token of d.match(/[MC][^MC]*/g) ?? []) {
    const nums = token.slice(1).trim().split(/[,\s]+/).map(Number).filter((n) => !Number.isNaN(n));
    for (let i = 1; i < nums.length; i += 2) ys.push(nums[i]);
  }
  return ys;
}

test('模型必须带 width / height：十字线缩放依赖它，缺了会算出 NaN 并让 tooltip 静默失效', () => {
  const model = buildChartModel({
    series: [{ id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]] }],
    width: 400,
    height: 240,
  });
  assert.equal(model.width, 400);
  assert.equal(model.height, 240);
  assert.ok(Number.isFinite(model.width), 'width 必须是有限数');
  assert.equal(model.scales.width, 400);
});

test('x 轴标签预算：窄屏自动减少标签数量', () => {
  assert.equal(axisLabelBudget(317), 4, '375px 手机上的画布宽度应给 4 个标签');
  assert.equal(axisLabelBudget(320), 4);
  assert.equal(axisLabelBudget(460), 4);
  assert.equal(axisLabelBudget(600), 5);
  assert.equal(axisLabelBudget(1200), 6);
  assert.equal(axisLabelBudget(0), 3, '非法宽度也要给出安全值');
});

test('窄屏 x 轴标签不压字：相邻标签的像素间距要大于标签文字宽度', () => {
  const points = Array.from({ length: 24 }, (_, i) => [
    `2026-11-${String(i + 1).padStart(2, '0')}`,
    100 + i,
  ]);
  const width = 317; // 375px 屏幕上的实际画布宽
  const model = buildChartModel({
    series: [{ id: 'a', points }],
    width,
    height: 290,
    maxLabels: axisLabelBudget(width),
  });
  assert.ok(model.xLabels.length <= 5, `标签不该多于 5 个，实际 ${model.xLabels.length}`);
  const gaps = model.xLabels.slice(1).map((label, i) => label.x - model.xLabels[i].x);
  const minGap = Math.min(...gaps);
  // "26/11/03" 在 11px 字号下约 42px 宽
  assert.ok(minGap >= 45, `相邻标签最小间距只有 ${minGap.toFixed(1)}px，会压字`);
});

test('dateAxis：升序、覆盖并集、x 为有限数（nearestByX 命中依赖它）', () => {
  const model = buildChartModel({
    series: [
      { id: 'a', points: [['2026-11-27', 1], ['2026-11-30', 2]] },
      { id: 'b', points: [['2026-11-28', 3], ['2026-12-02', 4]] },
    ],
    width: 400,
    height: 240,
  });
  assert.deepEqual(model.dateAxis.map((t) => t.date), [
    '2026-11-27', '2026-11-28', '2026-11-30', '2026-12-02',
  ]);
  for (const tick of model.dateAxis) {
    assert.ok(Number.isFinite(tick.x), `${tick.date} 的 x 不是有限数`);
  }
  const xs = model.dateAxis.map((t) => t.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b), 'x 必须随日期单调递增');
});

test('空序列时 dateAxis 为空数组，不会抛异常', () => {
  const model = buildChartModel({ series: [], width: 400, height: 240 });
  assert.deepEqual(model.dateAxis, []);
});

