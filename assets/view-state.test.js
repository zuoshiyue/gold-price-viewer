import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SCOPES,
  SORT_KEYS,
  defaultState,
  selectTableRows,
  parseHashState,
  serializeHashState,
} from './view-state.js';
import { SERIES_BY_ID } from '../scripts/lib/series.mjs';

/** 造一行表格数据。 */
function row(id, scope, price, extra = {}) {
  return {
    id,
    label: id,
    field: '黄金价格',
    scope,
    price,
    change: 0,
    premium: null,
    ...extra,
  };
}

test('默认状态：近一月、3 条参考序列、3 家默认品牌', () => {
  const state = defaultState();
  assert.equal(state.range, 'month');
  assert.equal(state.scope, 'all');
  assert.equal(state.sort, 'default');
  assert.deepEqual(state.selectedSeries, ['intl.spot', 'intl.comex', 'cn.au9999']);
  assert.equal(state.selectedBrands.length, 3);
  assert.ok(state.selectedBrands.includes('brand.zdf'));
});

test('口径与排序的可选值是封闭集合', () => {
  assert.deepEqual(SCOPES, ['all', 'retail', 'bar', 'wholesale']);
  assert.deepEqual(SORT_KEYS, ['default', 'price', 'change', 'premium']);
});

test('口径筛选只保留该口径', () => {
  const rows = [row('a', 'retail', 1100), row('b', 'bar', 792), row('c', 'wholesale', 935)];
  assert.deepEqual(selectTableRows(rows, { scope: 'bar' }).map((r) => r.id), ['b']);
  assert.equal(selectTableRows(rows, { scope: 'all' }).length, 3);
});

test('排序只在口径分组内部进行 —— 三档口径绝不混排', () => {
  const rows = [
    row('a', 'retail', 1100),
    row('b', 'wholesale', 935),
    row('c', 'bar', 792),
    row('d', 'retail', 1050),
  ];
  // 批发基准的价格最高也不能排到零售前面去
  const rows2 = [row('x', 'retail', 1000), row('y', 'wholesale', 2000)];
  assert.deepEqual(
    selectTableRows(rows2, { sort: 'price', dir: 'desc' }).map((r) => r.id),
    ['x', 'y'],
  );
  assert.deepEqual(
    selectTableRows(rows, { sort: 'price', dir: 'desc' }).map((r) => r.id),
    ['a', 'd', 'c', 'b'],
  );
  assert.deepEqual(
    selectTableRows(rows, { sort: 'price', dir: 'asc' }).map((r) => r.id),
    ['d', 'a', 'c', 'b'],
  );
});

test('按溢价排序同样受口径分组约束', () => {
  const rows = [
    row('a', 'retail', 1100, { premium: 300 }),
    row('b', 'bar', 792, { premium: 6 }),
    row('c', 'retail', 1050, { premium: 250 }),
  ];
  assert.deepEqual(
    selectTableRows(rows, { sort: 'premium', dir: 'desc' }).map((r) => r.id),
    ['a', 'c', 'b'],
  );
});

test('空值恒排最后，不随升降序翻转', () => {
  const rows = [
    row('a', 'retail', 1100, { premium: null }),
    row('b', 'retail', 1050, { premium: 250 }),
    row('c', 'retail', 1200, { premium: 400 }),
  ];
  assert.deepEqual(
    selectTableRows(rows, { sort: 'premium', dir: 'desc' }).map((r) => r.id),
    ['c', 'b', 'a'],
  );
  assert.deepEqual(
    selectTableRows(rows, { sort: 'premium', dir: 'asc' }).map((r) => r.id),
    ['b', 'c', 'a'],
  );
});

test('默认排序不改动 deriveView 的原始顺序', () => {
  const rows = [row('a', 'retail', 1100), row('b', 'retail', 1050)];
  assert.deepEqual(selectTableRows(rows, { sort: 'default' }).map((r) => r.id), ['a', 'b']);
});

test('不修改传入的数组', () => {
  const rows = [row('a', 'retail', 1100), row('b', 'retail', 1050)];
  const before = rows.map((r) => r.id);
  selectTableRows(rows, { sort: 'price', dir: 'asc' });
  assert.deepEqual(rows.map((r) => r.id), before);
});

test('parseHashState：参数缺失时回退默认值', () => {
  const state = parseHashState('', { ...defaultState(), range: 'year' });
  assert.equal(state.range, 'year');
});

test('parseHashState：参数存在即采用，空数组也认（用户主动清空了选择）', () => {
  const state = parseHashState('#s=&b=', defaultState());
  assert.deepEqual(state.selectedSeries, []);
  assert.deepEqual(state.selectedBrands, []);
});

test('parseHashState：未知 id 与跨组 id 一律丢弃', () => {
  const state = parseHashState('#s=intl.spot,brand.zdf,not.exist&b=cn.au9999,brand.lfx', defaultState());
  assert.deepEqual(state.selectedSeries, ['intl.spot']);
  assert.deepEqual(state.selectedBrands, ['brand.lfx']);
});

test('parseHashState：区间 / 口径 / 排序 / 方向都做白名单校验', () => {
  assert.equal(parseHashState('#range=decade').range, 'month');
  assert.equal(parseHashState('#range=year').range, 'year');
  assert.equal(parseHashState('#scope=bar').scope, 'bar');
  assert.equal(parseHashState('#scope=mars').scope, 'all');
  assert.equal(parseHashState('#sort=premium').sort, 'premium');
  assert.equal(parseHashState('#sort=whatever').sort, 'default');
  assert.equal(parseHashState('#dir=asc').dir, 'asc');
  assert.equal(parseHashState('#dir=sideways').dir, 'desc');
});

test('parseHashState：搜索词截断到 40 字', () => {
  const state = parseHashState(`#q=${'金'.repeat(60)}`);
  assert.equal(state.search.length, 40);
});

test('serializeHashState：与默认值相同的字段不写，链接保持短', () => {
  assert.equal(serializeHashState(defaultState()), '');
  const hash = serializeHashState({ ...defaultState(), range: 'year' });
  assert.equal(hash, '#range=year');
});

test('serialize + parse 往返一致', () => {
  const state = {
    ...defaultState(),
    range: 'year3',
    selectedSeries: ['intl.spot', 'cn.td'],
    selectedBrands: ['brand.zdf', 'brand.cb'],
    search: '周大',
    scope: 'retail',
    sort: 'premium',
    dir: 'asc',
  };
  const round = parseHashState(serializeHashState(state), defaultState());
  assert.equal(round.range, 'year3');
  assert.deepEqual([...round.selectedSeries].sort(), [...state.selectedSeries].sort());
  assert.deepEqual([...round.selectedBrands].sort(), [...state.selectedBrands].sort());
  assert.equal(round.search, '周大');
  assert.equal(round.scope, 'retail');
  assert.equal(round.sort, 'premium');
  assert.equal(round.dir, 'asc');
});

test('serializeHashState：默认排序不写方向（方向只在排序生效时有意义）', () => {
  const hash = serializeHashState({ ...defaultState(), sort: 'default', dir: 'asc' });
  assert.equal(hash, '');
});

test('序列分组校验覆盖全部 40 条', () => {
  assert.equal(SERIES_BY_ID.size, 40);
});
