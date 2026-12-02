import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SERIES,
  SERIES_BY_ID,
  REQUIRED_IDS,
  SUMMARY_CARD_IDS,
  DEFAULT_CHART_IDS,
  BASELINE_ID,
  SCOPE_LABELS,
} from './series.mjs';

const CHANNEL_IDS = SERIES.filter((s) => s.group === 'brand').map((s) => s.id);
const REFERENCE_IDS = SERIES.filter((s) => s.group !== 'brand').map((s) => s.id);

test('序列清单共 40 条', () => {
  assert.equal(SERIES.length, 40);
});

test('id 唯一且映射表覆盖全部序列', () => {
  assert.equal(new Set(SERIES.map((s) => s.id)).size, 40);
  assert.equal(SERIES_BY_ID.size, 40);
  for (const item of SERIES) {
    assert.equal(SERIES_BY_ID.get(item.id), item);
  }
});

test('上游 code 唯一', () => {
  assert.equal(new Set(SERIES.map((s) => s.code)).size, 40);
});

test('必需序列 6 条且都是国际或交易所口径', () => {
  assert.equal(REQUIRED_IDS.length, 6);
  for (const id of REQUIRED_IDS) {
    const item = SERIES_BY_ID.get(id);
    assert.ok(item, `必需序列 ${id} 不在清单里`);
    assert.equal(item.required, true);
    assert.ok(item.group === 'intl' || item.group === 'cn', `${id} 的 group 应为 intl/cn`);
  }
});

test('参考序列 6 条、渠道序列 34 条', () => {
  assert.equal(REFERENCE_IDS.length, 6);
  assert.equal(CHANNEL_IDS.length, 34);
});

test('渠道口径分布：零售 31 / 投资金条 2 / 批发基准 1', () => {
  const counts = {};
  for (const id of CHANNEL_IDS) {
    const scope = SERIES_BY_ID.get(id).scope;
    counts[scope] = (counts[scope] ?? 0) + 1;
  }
  assert.equal(counts.retail, 31);
  assert.equal(counts.bar, 2);
  assert.equal(counts.wholesale, 1);
});

test('参考序列不参与渠道口径分组', () => {
  for (const id of REFERENCE_IDS) {
    assert.equal(SERIES_BY_ID.get(id).scope, null, `${id} 的 scope 应为 null`);
  }
});

test('摘要卡品牌 14 家且都是零售口径', () => {
  assert.equal(SUMMARY_CARD_IDS.length, 14);
  for (const id of SUMMARY_CARD_IDS) {
    const item = SERIES_BY_ID.get(id);
    assert.ok(item, `摘要卡品牌 ${id} 不在清单里`);
    assert.equal(item.scope, 'retail');
    assert.equal(item.inSummaryCard, true);
  }
});

test('默认入图品牌 3 家', () => {
  assert.equal(DEFAULT_CHART_IDS.length, 3);
  for (const id of DEFAULT_CHART_IDS) {
    assert.equal(SERIES_BY_ID.get(id).inChartByDefault, true);
  }
});

test('溢价基准序列是 Au99.99 且属必需序列', () => {
  assert.equal(BASELINE_ID, 'cn.au9999');
  assert.ok(REQUIRED_IDS.includes(BASELINE_ID));
});

test('每条序列都有非空名称、口径字段名与单位', () => {
  for (const item of SERIES) {
    assert.ok(item.label && item.label.length > 0, `${item.id} 缺 label`);
    assert.ok(item.field && item.field.length > 0, `${item.id} 缺 field`);
    assert.ok(item.unit && item.unit.length > 0, `${item.id} 缺 unit`);
  }
});

test('单位：国际为美元/盎司，其余为元/克', () => {
  for (const item of SERIES) {
    if (item.group === 'intl') {
      assert.equal(item.unit, '美元/盎司', `${item.id} 单位应为美元/盎司`);
    } else {
      assert.equal(item.unit, '元/克', `${item.id} 单位应为元/克`);
    }
  }
});

test('口径分组标签齐全', () => {
  assert.equal(SCOPE_LABELS.retail, '零售饰品');
  assert.equal(SCOPE_LABELS.bar, '投资金条');
  assert.equal(SCOPE_LABELS.wholesale, '批发基准');
});
