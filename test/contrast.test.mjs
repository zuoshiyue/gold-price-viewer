import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PAIRS, contrastFailures, ratio } from '../tools/check-contrast.mjs';

test('全部配对达标（深浅两套主题）', () => {
  assert.equal(contrastFailures(), 0);
});

test('文本类配对至少 4.5:1，非文本/图形类至少 3:1', () => {
  for (const [, , , min] of PAIRS.text) {
    assert.ok(min >= 4.5, `文本配对的要求不能低于 4.5`);
  }
  for (const [, , , min] of PAIRS.large) {
    assert.ok(min >= 3, '大文本配对的要求不能低于 3');
  }
  for (const [, , , min] of PAIRS.nonText) {
    assert.ok(min >= 3, '非文本配对的要求不能低于 3');
  }
});

test('覆盖正文、弱化文本、涨跌、徽标、序列色与价格强调色', () => {
  const labels = [...PAIRS.text, ...PAIRS.large, ...PAIRS.nonText].map((p) => p[0]);
  const joined = labels.join(' | ');
  for (const needle of [
    '正文', '次要文本', '涨(up)', '跌(down)', '持平',
    '价格强调色 国际', '价格强调色 Au99.99', '价格强调色 品牌',
    '序列 intl.spot', '序列 cn.au9999', '序列 brand.zdf',
    '品牌板 1', '品牌板 12',
  ]) {
    assert.ok(joined.includes(needle), `对比度配对缺「${needle}」`);
  }
});

test('9 条关键序列色与 12 色品牌板都进了校验', () => {
  const labels = PAIRS.nonText.map((p) => p[0]);
  assert.equal(labels.filter((l) => l.startsWith('序列 ')).length, 9);
  assert.equal(labels.filter((l) => l.startsWith('品牌板 ')).length, 12);
});

test('对比度计算本身正确（黑对白 = 21:1）', () => {
  assert.ok(Math.abs(ratio('#000000', '#ffffff') - 21) < 0.01);
  assert.ok(Math.abs(ratio('#ffffff', '#ffffff') - 1) < 0.001);
});
