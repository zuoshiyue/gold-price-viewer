import { test } from 'node:test';
import assert from 'node:assert/strict';

import { beijingIso, beijingToday } from './fetch-gold-prices.mjs';

test('抓取时间戳带 +08:00 偏移，且解析回来是同一个时刻', () => {
  const now = new Date('2026-11-30T13:13:25.182Z');
  const iso = beijingIso(now);
  assert.match(iso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+08:00$/);
  // 关键：Date.parse 之后必须还是同一个时刻（不能被多算 8 小时）
  assert.equal(Date.parse(iso), now.getTime());
});

test('北京时间当天', () => {
  assert.equal(beijingToday(new Date('2026-11-30T13:13:25Z')), '2026-11-30');
  assert.equal(beijingToday(new Date('2026-11-30T16:30:00Z')), '2026-12-01');
});
