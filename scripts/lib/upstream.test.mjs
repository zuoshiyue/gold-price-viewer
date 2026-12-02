import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ENDPOINTS,
  TENCENT_EXPECTED,
  sanitizeJsonBody,
  fetchKDataList,
  fetchRealTimeNamed,
  fetchTencentLive,
} from './upstream.mjs';

/** 造一个假 Response：只实现抓取层用到的那几个成员。 */
function fakeResponse({ ok = true, status = 200, body = '', headers = {} } = {}) {
  const bytes = Buffer.from(body, 'utf8');
  return {
    ok,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => body,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

/** 腾讯响应是 GBK：这里用预先算好的 GBK 字节拼出一条完整响应。 */
const GBK_SPOT = 'c2d7b6d8bdf0a3a8cfd6bbf5bbc6bdf0a3a9'; // 伦敦金（现货黄金）
const GBK_COMEX = 'c5a6d4bcbbc6bdf0'; // 纽约黄金

function tencentBody(nameHex, fields = null) {
  const line = fields ?? [
    '3662.39', '0.23', '3662.39', '3662.74', '3704.27', '3646.53', '15:25:00',
    '3654.15', '3654.39', '0', '0', '0', '2026-11-30',
  ];
  const head = Buffer.from(`v_hf_XAU="${line.slice(0, 13).join(',')},`, 'ascii');
  const name = Buffer.from(nameHex, 'hex');
  const tail = Buffer.from('";', 'ascii');
  return Buffer.concat([head, name, tail]);
}

function tencentResponse(nameHex, fields) {
  const bytes = fields == null ? tencentBody(nameHex) : Buffer.from(
    `v_hf_XAU="${fields.join(',')},${Buffer.from(nameHex, 'hex').toString('latin1')}";`, 'latin1');
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => bytes.toString('latin1'),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

test('端点常量指向金投网与腾讯', () => {
  assert.match(ENDPOINTS.kDataList('JO_71'), /api\.jijinhao\.com\/sQuoteCenter\/kDataList\.htm\?code=JO_71$/);
  assert.match(ENDPOINTS.realTime(['JO_71']), /api\.jijinhao\.com\/quoteCenter\/realTime\.htm\?codes=JO_71$/);
  assert.match(ENDPOINTS.tencent(['hf_XAU']), /qt\.gtimg\.cn\/q=hf_XAU$/);
});

test('腾讯品种名用全角括号', () => {
  assert.equal(TENCENT_EXPECTED.hf_XAU, '伦敦金（现货黄金）');
  assert.equal(TENCENT_EXPECTED.hf_GC, '纽约黄金');
});

test('消毒：裸 NaN 与 Infinity 换成 null', () => {
  const parsed = JSON.parse(sanitizeJsonBody('{"a":1,"b":NaN,"c":Infinity,"d":-Infinity}'));
  assert.equal(parsed.a, 1);
  assert.equal(parsed.b, null);
  assert.equal(parsed.c, null);
  assert.equal(parsed.d, null);
});

test('消毒：普通数字与字符串原样保留', () => {
  const parsed = JSON.parse(sanitizeJsonBody('{"a":1.5,"b":"NaN 是文本","c":null}'));
  assert.equal(parsed.a, 1.5);
  assert.equal(parsed.b, 'NaN 是文本');
  assert.equal(parsed.c, null);
});

test('抓日线：响应含裸 NaN 也不抛，返回条数正确', async () => {
  const body = '{"data":[[{"day":"2026/11/30","open":1,"high":2,"low":0.5,"close":1.5,"ampP":NaN},{"day":"2026/11/27","open":1,"high":2,"low":0.5,"close":1.2}]]}';
  const bars = await fetchKDataList('JO_71', {
    fetchImpl: async () => fakeResponse({ body }),
  });
  assert.equal(bars.length, 2);
  assert.equal(bars[0].close, 1.5);
  assert.equal(bars[0].day, '2026/11/30');
});

test('抓日线：响应是 JS 赋值语句也能解析', async () => {
  const body = 'var  KLC_KL = {"data":[[{"day":"2026/11/30","open":1,"high":2,"low":0.5,"close":1.5}]]}';
  const bars = await fetchKDataList('JO_71', {
    fetchImpl: async () => fakeResponse({ body }),
  });
  assert.equal(bars.length, 1);
  assert.equal(bars[0].close, 1.5);
});

test('抓现价：响应是 JS 赋值语句也能解析', async () => {
  const body = 'var quote_json = {"flag":true,"JO_71":{"showName":"黄金9999","unit":"元/克"}}';
  const out = await fetchRealTimeNamed(['JO_71'], {
    fetchImpl: async () => fakeResponse({ body }),
  });
  assert.deepEqual(out, { JO_71: { showName: '黄金9999', unit: '元/克' } });
});

test('抓日线：Content-Length 与实际字节不符则抛错', async () => {
  await assert.rejects(
    () => fetchKDataList('JO_71', {
      retries: 0,
      fetchImpl: async () => fakeResponse({ body: '{"data":[]}', headers: { 'content-length': '999' } }),
    }),
    /截断|长度|字节/,
  );
});

test('抓日线：HTTP 500 重试后成功', async () => {
  let calls = 0;
  const bars = await fetchKDataList('JO_71', {
    backoffMs: [0],
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return fakeResponse({ ok: false, status: 500, body: 'boom' });
      return fakeResponse({ body: '{"data":[[{"day":"2026/11/30","close":1}]]}' });
    },
  });
  assert.equal(calls, 2);
  assert.equal(bars.length, 1);
});

test('抓日线：重试用尽后抛错', async () => {
  let calls = 0;
  await assert.rejects(
    () => fetchKDataList('JO_71', {
      retries: 2,
      backoffMs: [0],
      fetchImpl: async () => {
        calls += 1;
        return fakeResponse({ ok: false, status: 500, body: 'boom' });
      },
    }),
    /500/,
  );
  assert.equal(calls, 3);
});

test('抓现价：只返回具名字段，不含任何 q 开头的键', async () => {
  const body = '{"flag":true,"JO_71":{"code":"JO_71","q1":785.0,"q2":784.0,"q63":784.6,"unit":"元/克","showName":"黄金9999","digits":2,"status":100}}';
  const out = await fetchRealTimeNamed(['JO_71'], {
    fetchImpl: async () => fakeResponse({ body }),
  });
  assert.deepEqual(out, { JO_71: { showName: '黄金9999', unit: '元/克' } });
  for (const key of Object.keys(out.JO_71)) {
    assert.ok(!key.startsWith('q'), `不应返回数字字段 ${key}`);
  }
});

test('抓腾讯：GBK 响应解出字段', async () => {
  const out = await fetchTencentLive(['hf_XAU'], {
    fetchImpl: async () => tencentResponse(GBK_SPOT),
  });
  assert.equal(out.hf_XAU.price, 3662.39);
  assert.equal(out.hf_XAU.changePercent, 0.23);
  assert.equal(out.hf_XAU.high, 3704.27);
  assert.equal(out.hf_XAU.low, 3646.53);
  assert.equal(out.hf_XAU.prevClose, 3654.15);
  assert.equal(out.hf_XAU.open, 3654.39);
  assert.equal(out.hf_XAU.time, '15:25:00');
  assert.equal(out.hf_XAU.date, '2026-11-30');
  assert.equal(out.hf_XAU.name, '伦敦金（现货黄金）');
});

test('抓腾讯：字段数不是 14 则抛错', async () => {
  const short = ['3662.39', '0.23', '3662.39', '3662.74', '3704.27'];
  await assert.rejects(
    () => fetchTencentLive(['hf_XAU'], { fetchImpl: async () => tencentResponse(GBK_SPOT, short) }),
    /字段/,
  );
});

test('抓腾讯：日期字段格式不对则抛错', async () => {
  const fields = ['3662.39', '0.23', '3662.39', '3662.74', '3704.27', '3646.53', '15:25:00',
    '3654.15', '3654.39', '0', '0', '0', '2026/11/30'];
  await assert.rejects(
    () => fetchTencentLive(['hf_XAU'], { fetchImpl: async () => tencentResponse(GBK_SPOT, fields) }),
    /日期/,
  );
});

test('抓腾讯：品种名与预期不符则抛错', async () => {
  await assert.rejects(
    () => fetchTencentLive(['hf_XAU'], { fetchImpl: async () => tencentResponse(GBK_COMEX) }),
    /品种/,
  );
});

test('抓腾讯：最高价低于最低价则抛错', async () => {
  const fields = ['3662.39', '0.23', '3662.39', '3662.74', '3600.0', '3700.0', '15:25:00',
    '3654.15', '3654.39', '0', '0', '0', '2026-11-30'];
  await assert.rejects(
    () => fetchTencentLive(['hf_XAU'], { fetchImpl: async () => tencentResponse(GBK_SPOT, fields) }),
    /最高|最低/,
  );
});
