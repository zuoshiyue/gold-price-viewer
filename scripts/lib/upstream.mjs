/**
 * 上游抓取层：金投网 / jijinhao（金投行情）+ 腾讯财经外盘。
 *
 * 实测要点（2026-11-30）：
 * - jijinhao 的日线响应可能含裸 `NaN`（4 个品牌序列实测有），Node 的 JSON.parse 会直接抛 →
 *   解析前必须消毒。
 * - 上游对**错误的 code 会静默返回完全不相干的商品**（JO_42672 实为「高浓度复合肥」元/公斤），
 *   所以 code 必须与 showName/unit 逐条核对（见 scripts/lib/series.mjs）。
 * - 腾讯行情是 GBK 编码，必须显式 TextDecoder('gbk')；字段 0–12 是 ASCII，13 是品种名（乱码会在这里）。
 * - 上游偶发响应被截断 → 每次请求重试并校验 Content-Length 与实际字节一致。
 */

/** 上游端点。 */
export const ENDPOINTS = {
  kDataList: (code) => `https://api.jijinhao.com/sQuoteCenter/kDataList.htm?code=${encodeURIComponent(code)}`,
  realTime: (codes) => `https://api.jijinhao.com/quoteCenter/realTime.htm?codes=${codes.map(encodeURIComponent).join(',')}`,
  tencent: (symbols) => `https://qt.gtimg.cn/q=${symbols.map(encodeURIComponent).join(',')}`,
};

/** 腾讯品种名（全角括号，写错会导致校验失败）。 */
export const TENCENT_EXPECTED = {
  hf_XAU: '伦敦金（现货黄金）',
  hf_GC: '纽约黄金',
};

/** 腾讯响应字段位置：[0]最新价 [1]涨跌幅% [4]最高 [5]最低 [6]时间 [7]昨收 [8]开盘 [12]日期 [13]品种名。 */
const TENCENT_FIELDS = 14;
const TENCENT_IDX = {
  price: 0,
  changePercent: 1,
  high: 4,
  low: 5,
  time: 6,
  prevClose: 7,
  open: 8,
  date: 12,
  name: 13,
};

const DEFAULT_BACKOFF_MS = [1000, 3000];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 把响应体里的裸 NaN / Infinity / -Infinity 换成 null。
 *
 * JSON.parse 遇到裸 NaN 会抛 SyntaxError，而 Node 的 JSON.parse 不接受这些字面量。
 *
 * 必须区分"字符串里"和"值位置"：直接正则替换会把 "NaN 是文本" 这类字符串内容也改掉，
 * 所以这里走一遍带引号状态扫描，只替换字符串之外的值。
 */
export function sanitizeJsonBody(text) {
  if (!/NaN|Infinity/.test(text)) return text;

  const tokens = ['-Infinity', 'Infinity', 'NaN'];
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    const token = tokens.find((t) => text.startsWith(t, i));
    if (token && isValueBoundary(text[i - 1])) {
      out += 'null';
      i += token.length - 1;
      continue;
    }

    out += ch;
  }
  return out;
}

/** 裸字面量只能出现在值的起始位置：前一个字符必须是分隔符或结构符。 */
function isValueBoundary(prev) {
  if (prev === undefined) return true;
  return /[\s,:[\]{}]/.test(prev);
}

/**
 * 带重试与完整性校验的抓取，返回**已校验长度的字节**。
 *
 * 返回字节而不是 Response：长度校验必须消费响应体（读一次就没了），
 * 而截断属于"要重试"的失败，重试必须在同一层完成。
 */
export async function fetchWithRetry(
  url,
  { headers = {}, retries = 2, backoffMs = DEFAULT_BACKOFF_MS, timeoutMs = 30000, fetchImpl } = {},
) {
  const doFetch = fetchImpl ?? globalThis.fetch;
  const attempts = retries + 1;
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let attemptError = null;
    try {
      const response = await doFetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        attemptError = new Error(`HTTP ${response.status} ${url}`);
      } else {
        const bytes = await response.arrayBuffer();
        const declared = response.headers.get('content-length');
        if (declared && Number(declared) !== bytes.byteLength) {
          attemptError = new Error(
            `响应被截断：声明 ${declared} 字节，实际 ${bytes.byteLength} 字节 ${url}`,
          );
        } else {
          return bytes;
        }
      }
    } catch (error) {
      attemptError = error instanceof Error ? error : new Error(String(error));
    }
    lastError = attemptError;
    if (attempt < attempts - 1) {
      await sleep(backoffMs[Math.min(attempt, backoffMs.length - 1)]);
    }
  }
  throw lastError ?? new Error(`抓取失败 ${url}`);
}

function decodeUtf8(bytes) {
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * 从响应体里抠出 JSON 对象。
 *
 * jijinhao 的响应是 JS 赋值语句而不是裸 JSON：
 *   日线  → `var  KLC_KL = {...}`
 *   现价  → `var quote_json = {...}`
 * 直接 JSON.parse 会抛 "Unexpected token 'v'"。
 */
export function extractJsonObject(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('响应里找不到 JSON 对象');
  }
  return text.slice(start, end + 1);
}

/** 日线 K 线：返回上游原始 bar 数组。 */
export async function fetchKDataList(code, options = {}) {
  const bytes = await fetchWithRetry(ENDPOINTS.kDataList(code), {
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', Referer: 'https://quote.cngold.org/' },
    ...options,
  });
  const payload = JSON.parse(sanitizeJsonBody(extractJsonObject(decodeUtf8(bytes))));
  // 上游的 data 是「序列的数组」，bar 在 data[0]
  const bars = Array.isArray(payload?.data) ? payload.data[0] : null;
  if (!Array.isArray(bars) || bars.length === 0) {
    throw new Error(`上游未返回日线数据：${code}`);
  }
  return bars;
}

/**
 * 现价快照：只取具名键（showName / unit）。
 *
 * **刻意不返回任何 q* 数字字段**：实测它们的语义会漂移
 * （q1=今日开盘价、q2 对期货品种=结算价、q63 会在两次调用间跳动），
 * 页面与快照的现价一律从日线收盘价自行推导。
 */
export async function fetchRealTimeNamed(codes, options = {}) {
  if (!codes.length) return {};
  const bytes = await fetchWithRetry(ENDPOINTS.realTime(codes), {
    headers: { Accept: 'application/json', Referer: 'https://quote.cngold.org/' },
    ...options,
  });
  const payload = JSON.parse(sanitizeJsonBody(extractJsonObject(decodeUtf8(bytes))));
  const out = {};
  for (const code of codes) {
    const item = payload?.[code];
    if (!item || typeof item !== 'object') continue;
    out[code] = { showName: item.showName ?? null, unit: item.unit ?? null };
  }
  return out;
}

/** 腾讯外盘实时：GBK 响应，字段布局严格校验。 */
export async function fetchTencentLive(symbols, options = {}) {
  if (!symbols.length) return {};
  const bytes = await fetchWithRetry(ENDPOINTS.tencent(symbols), {
    headers: { Accept: 'text/plain, */*' },
    ...options,
  });
  const text = new TextDecoder('gbk').decode(bytes);

  const out = {};
  for (const match of text.matchAll(/v_(\w+)="([^"]*)"/g)) {
    const symbol = match[1];
    const fields = match[2].split(',');
    if (fields.length !== TENCENT_FIELDS) {
      throw new Error(`腾讯响应字段数异常：${symbol} 有 ${fields.length} 个字段（应为 ${TENCENT_FIELDS}）`);
    }
    const date = fields[TENCENT_IDX.date];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(`腾讯响应日期字段格式异常：${symbol} 为 ${date}`);
    }
    const name = fields[TENCENT_IDX.name];
    const expected = TENCENT_EXPECTED[symbol];
    if (expected && name !== expected) {
      throw new Error(`腾讯品种名不符：${symbol} 为「${name}」，应为「${expected}」`);
    }
    const high = Number(fields[TENCENT_IDX.high]);
    const low = Number(fields[TENCENT_IDX.low]);
    if (!(high >= low)) {
      throw new Error(`腾讯最高/最低价颠倒：${symbol} 最高 ${high} < 最低 ${low}`);
    }
    const price = Number(fields[TENCENT_IDX.price]);
    if (!(price > 0)) {
      throw new Error(`腾讯最新价非法：${symbol} 为 ${price}`);
    }
    out[symbol] = {
      price,
      changePercent: Number(fields[TENCENT_IDX.changePercent]),
      high,
      low,
      prevClose: Number(fields[TENCENT_IDX.prevClose]),
      open: Number(fields[TENCENT_IDX.open]),
      time: fields[TENCENT_IDX.time],
      date,
      name,
    };
  }

  for (const symbol of symbols) {
    if (!out[symbol]) throw new Error(`腾讯响应缺少品种 ${symbol}`);
  }
  return out;
}
