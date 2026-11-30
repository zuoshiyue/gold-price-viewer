# 金价看板（GitHub Pages）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个托管在 GitHub Pages 的金价看板：国际金价（美元/盎司）、国内交易所金价（元/克）、34 个渠道的饰品/金条金价（元/克），两张同量纲走势图 + 品牌溢价对比表。

**Architecture:** 与油价看板同构的混合式 —— GitHub Actions 每 2 小时抓上游金投网/jijinhao 的日线收盘价，合并成仓库内快照 JSON；浏览器首屏只读同源快照，仅国际两条可直连腾讯行情实时补齐。上游无 CORS，故国内价与渠道价只能靠 CI 快照。

**Tech Stack:** Node 20（内置 `fetch` / `TextDecoder` / `node --test`，**零第三方依赖**）、原生 ESM 前端（无构建、无 CDN）、自绘 SVG 图表、GitHub Actions + GitHub Pages。

**Spec:** `docs/superpowers/specs/2026-11-30-gold-price-viewer-design.md`（v4）。**实现前必须先读这份 spec** —— 本计划是 spec 的执行分解，两者冲突时以 spec 为准。

## Global Constraints

- 仓库：`/Users/lpf/Documents/默认项目/gold-price-viewer`，远端 `github.com/zuoshiyue/gold-price-viewer`（public）。
- 运行时零第三方依赖：`package.json` 只有 `{"type":"module"}` 与 `"test": "node --test"`；**不得**添加任何 `dependencies` / `devDependencies`。
- Node ≥ 20（用内置 `fetch` 与 `TextDecoder`）。
- 前端 ESM 模块**所有 import 路径必须带 `?v=<版本号>` 参数**，且发版时统一递增（Pages `max-age=600` 会拼出新旧混杂缓存）。
- 前端颜色一律走 CSS 变量，**不得**把 `light-dark()` 写进 SVG 属性（不解析）。
- 深浅色映射必须**对称**：`meta[content="dark"]` 与 `meta[content="light"]` 两条 `:root:has(...)` 规则都要写。
- 渐变文字必须用 `background-image` 长属性 + `background-clip: text` + `color: transparent` + 实色回退（`background` 简写会重置 `background-clip`）。
- 抓取脚本请求上游必须带 `Referer: https://quote.cngold.org/`；所有请求重试 2 次（退避 1s/3s）并校验 `Content-Length` 与实际字节一致。
- 腾讯行情响应是 **GBK**：CI 与浏览器两侧都必须 `new TextDecoder('gbk').decode(await res.arrayBuffer())`。
- 快照口径：**每序列自带 `dates[]`+`values[]`**，不使用共享日期轴；每序列最多 **900** 个日期；合并语义为 **union-merge**（日期取并集、同日新值覆盖、保留最近 900 个）。
- 现价/昨收/涨跌**一律由清洗后的收盘价序列自算**，不采信上游的 `change`/`percent`。
- 快照体积预算：**≤ 700KB 原始 / ≤ 65KB gzip**。
- 关键常量（禁止在实现中另立一套）：`SNAPSHOT_LIMIT = 900`、`STALE_HOURS = 6`、`DATA_STALE_DAYS = 10`、`RANGES = { week: 7, month: 30, year: 365, year3: 1095 }`、溢价基准序列 id `cn.au9999`。
- 序列总数 **40**（6 参考 + 34 渠道）；必需序列 **6**；摘要卡品牌 **14**；默认入图品牌 **3**。
- 中文文案、注释、commit message 一律用中文；commit message 写清"做了什么 + 为什么"。

## Review Focus

以下五类是 spec 隐含、但常规测试覆盖不到、最可能咬人的输入。每条都在下文某个任务的步骤里有对应测试。

1. **当日进行中的 bar 被上游撤回**（15:28 有 11/30 根、15:33 退回 11/27 根）——union-merge 后日期轴必须**不变短**，不得触发整轮拒绝。
2. **响应体含裸 `NaN`**（周生生/潮宏基/菜百/亚一金店 4 个序列）——Node 的 `JSON.parse` 会直接抛异常，解析前必须消毒，且消毒后该序列仍要有 ≥ 30 个有效点。
3. **`close = 0` 的占位 bar**（潮宏基 2014/09/19–23 连着 3 根）——必须丢弃，且其后继 bar 的涨跌要相对**上一个真实收盘**算，不是相对 0。
4. **快照合法地落后于浏览器时钟**（周末、长假、撤 bar）——"近 1 周"必须仍有内容，不能渲染成空图。
5. **腾讯 GBK 响应在浏览器被用 `response.text()` 解码**——字段 13（品种名）会乱码导致校验必失败，每次都误报"数据源暂不可用"。

---

## File Structure

| 文件 | 职责 |
|---|---|
| `package.json` | 仅 `type: module` 与 `test` 脚本 |
| `scripts/lib/series.mjs` | 序列清单常量：id ↔ 上游 code ↔ 口径字段名 ↔ 口径分组 ↔ 是否必需 ↔ 默认入图 |
| `scripts/lib/upstream.mjs` | 抓取层：重试、`Content-Length` 校验、`NaN` 消毒、JSON/CSV 解析、腾讯 GBK 解码与布局校验 |
| `scripts/lib/transform.mjs` | 纯函数：清洗占位 bar、自算涨跌、union-merge、构建 current、逐行取溢价基准 |
| `scripts/lib/verify.mjs` | 纯函数：上游语义自检（硬断言 + 软警告） |
| `scripts/fetch-gold-prices.mjs` | CLI 编排：抓取 → 自检 → 合并 → 写 `data/gold-prices.json` |
| `scripts/lib/*.test.mjs` | 上述三个 lib 的单测 |
| `test/data-contract.test.mjs` | 快照不变量 + 体积预算 + 卡片/图一致性 |
| `test/contrast.test.mjs` | 金调主题对比度达标 |
| `tools/check-contrast.mjs` | 对比度计算器（从油价看板搬，改金调 token） |
| `assets/logic.js` | 前端纯逻辑：数据锚点切片、平滑曲线、格式化、溢价基准 |
| `assets/chart.js` | 自绘 SVG 图表（每序列自带日期轴；无右轴叠加） |
| `assets/app.js` | 状态管理 + 渲染 + 腾讯实时补齐 |
| `assets/styles.css` | Aurora Glass 金调主题 |
| `index.html` | 页面骨架 |
| `.github/workflows/ci.yml` | PR/推送跑 `npm test` |
| `.github/workflows/deploy.yml` | 定时抓取 → 提交数据 → 部署 Pages |
| `data/gold-prices.json` | 快照产物（入库） |
| `README.md` | 部署、维护、keepalive、口径说明 |
| `docs/superpowers/plans/2026-11-30-gold-price-viewer.md` | 本计划 |

---

### Task 1: 仓库骨架与序列清单

**Files:**
- Create: `package.json`
- Create: `.gitignore`
- Create: `scripts/lib/series.mjs`
- Create: `scripts/lib/series.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  - `SERIES`：`Array<{ id: string, label: string, code: string, group: 'intl'|'cn'|'brand', scope: 'intl'|'cn'|'retail'|'bar'|'wholesale'|null, field: string, unit: string, required: boolean, inSummaryCard: boolean, inChartByDefault: boolean }>`，共 40 项，顺序：6 条参考序列在前，其后 34 条渠道。
  - `REQUIRED_IDS: string[]`（6 条）
  - `SUMMARY_CARD_IDS: string[]`（14 条渠道）
  - `DEFAULT_CHART_IDS: string[]`（3 条渠道）
  - `BASELINE_ID = 'cn.au9999'`
  - `SERIES_BY_ID: Map<string, SERIES[number]>`
  - `SCOPE_LABELS: Record<string, string>`（`retail`→'零售饰品'、`bar`→'投资金条'、`wholesale`→'批发基准'）

- [ ] **Step 1: 建仓与初始提交**

```bash
cd /Users/lpf/Documents/默认项目
mkdir -p gold-price-viewer && cd gold-price-viewer
git init -b main
printf 'node_modules/\n.superpowers/\n.DS_Store\n' > .gitignore
printf '{\n  "name": "gold-price-viewer",\n  "private": true,\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n' > package.json
git add -A && git commit -m "chore: 初始化金价看板仓库"
```

- [ ] **Step 2: 把会话工作目录切到新仓库，并建独立工作树**

用宿主原生 worktree 工具（`worktree_create`，name 传 `gold-price-viewer-build`）建树，再用 `session.move` 把会话切过去；**Task 2 起的所有改动都在该工作树内进行**（后续任务的 `git add` 路径相对工作树根）。

- [ ] **Step 3: 写失败的测试 `scripts/lib/series.test.mjs`**

用 `node:test` + `node:assert/strict`，断言：
- `SERIES.length === 40`
- id 唯一、`SERIES_BY_ID.size === 40`
- 上游 code 唯一（40 个不同 code）
- `REQUIRED_IDS.length === 6`，且每条 `required === true`，group 为 `intl`/`cn`
- 渠道条数 34；`scope` 分布：`retail` 31、`bar` 2、`wholesale` 1
- `SUMMARY_CARD_IDS.length === 14` 且全部 `scope === 'retail'`
- `DEFAULT_CHART_IDS.length === 3`
- `BASELINE_ID === 'cn.au9999'` 且它在 `REQUIRED_IDS` 内
- 每条都有非空 `label`/`field`/`unit`；`intl` 组的 unit 为 `'美元/盎司'`，其余为 `'元/克'`

- [ ] **Step 4: 运行测试确认失败**

Run: `node --test scripts/lib/series.test.mjs`
Expected: FAIL，错误为 `Cannot find module .../scripts/lib/series.mjs`

- [ ] **Step 5: 实现 `scripts/lib/series.mjs`**

把 spec §7.1 / §7.2 / §7.3 / §7.4 的表格**逐行照抄**成常量数组（40 条，含每条的 id / label / code / group / scope / field / unit）。`field` 一律用 spec 表格里的上游字段名原文（例如 `brand.zghjbar` 的 field 必须是 `'投资金条/储值金条/元宝金：零售价'`、`brand.zdf` 必须是 `'饰品金价(内地)'`）。导出上表列出的全部符号。

- [ ] **Step 6: 运行测试确认通过**

Run: `node --test scripts/lib/series.test.mjs`
Expected: PASS（8 个 test 全绿）

- [ ] **Step 7: 提交**

```bash
git add package.json .gitignore scripts/lib/series.mjs scripts/lib/series.test.mjs
git commit -m "feat: 序列清单常量（40 条，含口径字段名与分组）"
```

---

### Task 2: 上游抓取层

**Files:**
- Create: `scripts/lib/upstream.mjs`
- Create: `scripts/lib/upstream.test.mjs`

**Interfaces:**
- Consumes: `SERIES`（Task 1）
- Produces:
  - `ENDPOINTS: { kDataList(code): string, realTime(codes): string, tencent(symbols): string }`
  - `TENCENT_EXPECTED: Record<string, string>` —— `{'hf_XAU': '伦敦金（现货黄金）', 'hf_GC': '纽约黄金'}`（**全角括号**）
  - `sanitizeJsonBody(text: string): string` —— 把裸 `NaN`/`Infinity`/`-Infinity` 换成 `null`
  - `fetchWithRetry(url: string, opts?: { headers?, retries?, backoffMs?, timeoutMs?, fetchImpl? }): Promise<Response>`
  - `fetchKDataList(code: string, opts?): Promise<Array<Bar>>`，`Bar = { day: string, open: number, high: number, low: number, close: number, change?: number|null, percent?: number|null, settle?: number }`
  - `fetchRealTimeNamed(codes: string[], opts?): Promise<Record<string, { showName?: string, unit?: string }>>` —— 只取具名键，**不返回任何 q* 数字字段**
  - `fetchTencentLive(symbols: string[], opts?): Promise<Record<string, { price: number, changePercent: number, high: number, low: number, prevClose: number, open: number, time: string, date: string, name: string }>>`

- [ ] **Step 1: 写失败的测试 `scripts/lib/upstream.test.mjs`**

用注入的 `fetchImpl`（假 Response）测纯逻辑，不联网：
- `sanitizeJsonBody('{"a":1,"b":NaN,"c":Infinity}')` → 解析后 `b === null`、`c === null`，且 `JSON.parse` 不抛
- `sanitizeJsonBody` 保留普通数字与字符串不变
- `fetchKDataList` 拿到含 `"ampP":NaN` 的响应体时**不抛异常**，返回的数组长度正确
- `fetchKDataList` 在响应头 `content-length` 与实际字节数不符时抛错
- `fetchKDataList` 在 HTTP 500 时抛错；重试次数用 `fetchImpl` 计数断言（首次失败第二次成功 → 返回成功结果，调用 2 次）
- `fetchTencentLive` 解析 `v_hf_XAU="3662.39,0.23,3662.39,3662.74,3704.27,3646.53,15:25:00,3654.15,3654.39,0,0,0,2026-11-30,伦敦金（现货黄金）";` → `price === 3662.39`、`changePercent === 0.23`、`date === '2026-11-30'`、`name === '伦敦金（现货黄金）'`
- `fetchTencentLive` 遇到字段数 ≠ 14 时抛错；遇到 `[12]` 不是 `YYYY-MM-DD` 时抛错；遇到 `[13]` 与 `TENCENT_EXPECTED` 不符时抛错；遇到 `[4] < [5]`（最高<最低）时抛错
- `fetchRealTimeNamed` 返回的对象**不含任何以 `q` 开头的键**

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test scripts/lib/upstream.test.mjs`
Expected: FAIL，`Cannot find module .../scripts/lib/upstream.mjs`

- [ ] **Step 3: 实现 `scripts/lib/upstream.mjs`**

- `sanitizeJsonBody`：`text.replace(/\b(NaN|Infinity|-Infinity)\b/g, 'null')`
- `fetchWithRetry`：照搬油价看板 `scripts/lib/upstream.mjs` 的实现（含 `Content-Length` 校验与 1s/3s 退避），但**上游域名与端点换成 `api.jijinhao.com`**
- `fetchKDataList`：GET `https://api.jijinhao.com/sQuoteCenter/kDataList.htm?code=<code>`，带 `Referer: https://quote.cngold.org/`，`sanitizeJsonBody` 后 `JSON.parse`，取 `payload.data[0]`
- `fetchRealTimeNamed`：GET `https://api.jijinhao.com/quoteCenter/realTime.htm?codes=<逗号分隔>`，解析后**只挑** `showName` 与 `unit` 两个键组成新对象返回
- `fetchTencentLive`：GET `https://qt.gtimg.cn/q=<逗号分隔>`，**不设 Referer**，`new TextDecoder('gbk').decode(await res.arrayBuffer())`，用正则 `v_(\w+)="([^"]*)"` 拆行，按 `TENCENT_EXPECTED` 做上述四项校验，任一不符抛错

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test scripts/lib/upstream.test.mjs`
Expected: PASS（9 个 test 全绿）

- [ ] **Step 5: 提交**

```bash
git add scripts/lib/upstream.mjs scripts/lib/upstream.test.mjs
git commit -m "feat: 上游抓取层（重试+长度校验+NaN 消毒+腾讯 GBK 布局校验）"
```

---

### Task 3: 清洗、推导与合并纯函数

**Files:**
- Create: `scripts/lib/transform.mjs`
- Create: `scripts/lib/transform.test.mjs`

**Interfaces:**
- Consumes: 无（纯函数）
- Produces:
  - `cleanBars(bars: Bar[]): Bar[]` —— 丢弃 `close` 为 `0`/`null`/`undefined`/`NaN` 的占位 bar；其余原样返回（保留 `day` 与 `close`）
  - `recomputeChanges(bars: Bar[]): { dates: string[], values: number[], changes: number[], percents: number[] }` —— `changes[i] = values[i] - values[i-1]`（`i ≥ 1`，`changes[0] = 0`）、`percents[i] = changes[i] / values[i-1]`（`i ≥ 1`，`percents[0] = 0`）；`values` 保留原始小数（不四舍五入）
  - `mergeUnion(existing, incoming, limit = 900)` —— 入参 `{ dates: string[], values: number[] } | null`，返回同构对象；语义：日期取并集、同日期以 incoming 为准、结果按日期升序、**只保留最后 `limit` 个日期**；`existing` 为 null 时返回 incoming 的最后 `limit` 个
  - `buildCurrent(series, today)` —— 入参 `{ dates: string[], values: number[] }` 与今天的 `'YYYY-MM-DD'`；返回 `{ price: number, prevClose: number|null, change: number|null, changePercent: number|null, asOf: string, inProgress: boolean }`；点数 < 2 时 `prevClose`/`change`/`changePercent` 为 `null`；`inProgress = dates[last] === today`
  - `pickBaseline(series, date)` —— 入参基准序列 `{ dates, values }` 与目标日期字符串；返回 `{ close: number, date: string } | null` —— 取**该日期当日或之前最近**的一根 bar 的 close；找不到返回 null
  - `computePremium(brandSeries, baselineSeries)` —— 入参两者 `{ dates, values }`；返回 `{ premium: number|null, baselineDate: string|null }`；用 `pickBaseline(baselineSeries, brandSeries.dates.at(-1))` 求基准，`premium = 末值 − 基准 close`

- [ ] **Step 1: 写失败的测试 `scripts/lib/transform.test.mjs`**

- `cleanBars` 丢弃 `close: 0` 的 bar，其余保留；`close: null` 也丢弃
- `cleanBars` 后**潮宏基式场景**：输入 `[{close:0},{close:100},{close:110}]` → 输出 `[{close:100},{close:110}]`
- `recomputeChanges`：`[{close:100},{close:110},{close:99}]` → `changes = [0, 10, -11]`、`percents = [0, 0.1, -0.1]`
- `recomputeChanges` 对单点序列 → `changes = [0]`、`percents = [0]`
- `recomputeChanges` 的 `dates` 与 `values` 与输入等长同序
- `mergeUnion`：existing `['2026-11-27','2026-11-28']`、incoming `['2026-11-28','2026-11-30']` → 结果日期 `['2026-11-27','2026-11-28','2026-11-30']`，且 `2026-11-28` 的值取 incoming 的
- **`mergeUnion` 的撤回场景（Review Focus #1）**：existing 含 `['2026-11-28','2026-11-30']`，incoming 只有 `['2026-11-30']`（上游撤回了 11/30）→ 结果仍含 `2026-11-30`，**长度不变短**
- `mergeUnion` 超过 limit 时只保留最后 `limit` 个（按日期升序）
- `buildCurrent` 对两点序列 → `price = 末值`、`prevClose = 前值`、`change = 差`、`changePercent = 差/前值`、`asOf = 末日期`
- `buildCurrent` 对单点序列 → `prevClose === null`
- `buildCurrent` 的 `inProgress`：末日期 == today 时为 true，否则 false
- `pickBaseline` 目标日期在基准序列中存在 → 精确命中
- `pickBaseline` 目标日期不存在（品牌周六发布、交易所休市）→ 返回**之前最近**一根的 close 与其日期
- `pickBaseline` 目标日期早于基准序列全部日期 → 返回 null
- `computePremium`：brand 末值 1103、基准同日 785.5 → `premium === 317.5`、`baselineDate === 同日`

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test scripts/lib/transform.test.mjs`
Expected: FAIL，`Cannot find module .../scripts/lib/transform.mjs`

- [ ] **Step 3: 实现 `scripts/lib/transform.mjs`**

实现上表列出的 6 个导出函数。`mergeUnion` 用 `Map<string, number>`（先写 existing 再写 incoming 覆盖），最后 `Array.from(map.entries()).sort((a,b) => a[0].localeCompare(b[0]))` 再 `slice(-limit)`。`pickBaseline` 用二分或倒序线性扫描（基准序列只有 900 点，线性倒扫足够）。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test scripts/lib/transform.test.mjs`
Expected: PASS（16 个 test 全绿）

- [ ] **Step 5: 提交**

```bash
git add scripts/lib/transform.mjs scripts/lib/transform.test.mjs
git commit -m "feat: 清洗占位 bar、自算涨跌、union-merge 与溢价基准"
```

---

### Task 4: 语义自检

**Files:**
- Create: `scripts/lib/verify.mjs`
- Create: `scripts/lib/verify.test.mjs`

**Interfaces:**
- Consumes: `Bar`（Task 2）
- Produces:
  - `verifySeries(rawBars, cleanedBars, opts?: { today?: string, maxAgeDays?: number })` → `{ errors: string[], warnings: string[] }`
    - **硬断言**（进 `errors`）：① 重算 `change[i]` 与上游 `change[i]` 偏差 > 0.02（`cleanedBars` 里含 `change` 字段且为有限数的 bar 才参与比对）；② 重算 `percent[i]` 与上游 `percent[i]` 偏差 > 1e-6（上游 percent 是**比率**）；③ `cleanedBars.length < 30`；④ 末根 bar 日期距 `today` > `maxAgeDays`（默认 12）；⑤ 日期非严格升序或有重复
    - **软断言**（进 `warnings`）：上游 `change` 缺失（bar 内无该字段）→ 记一条 warning，不算错误
  - `verifyTencentName(name, expected)` → `string | null`（不符时返回一句说明，符合时返回 null）
  - `verifyFieldName(upstreamShowName, staticField)` → `string | null`（不一致时返回说明，**软**）

- [ ] **Step 1: 写失败的测试 `scripts/lib/verify.test.mjs`**

- 构造一组"正常" bar（`close - change === 上一根 close`、`percent === change/prevClose`、长度 40、末日期 == today）→ `errors.length === 0`
- 把某根 bar 的上游 `change` 改错 0.5 → `errors` 里出现含"涨跌"字样的条目
- 把某根 bar 的上游 `percent` 改成百分数（`× 100`）→ `errors` 里出现含"percent"字样的条目
- 序列长度 29 → `errors` 非空
- 末根 bar 日期距 today 13 天 → `errors` 非空；距 11 天 → 无该错误
- 日期重复 → `errors` 非空
- 上游 `change` 字段整体缺失 → `errors.length === 0` 且 `warnings.length > 0`
- `verifyTencentName('纽约黄金', '纽约黄金')` → null；`verifyTencentName('伦敦金现', '伦敦金（现货黄金）')` → 非 null
- `verifyFieldName('黄金价格', '足金价格')` → 非 null；一致时 → null

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test scripts/lib/verify.test.mjs`
Expected: FAIL，`Cannot find module .../scripts/lib/verify.mjs`

- [ ] **Step 3: 实现 `scripts/lib/verify.mjs`**

日期差用 `parseDateOnly`（北京时间零点，见 Task 6 的同名实现；本文件内自行实现一个私有 `daysBetween(a, b)`）。上游 `change` 比对时跳过 `close === 0` 的占位 bar 与其**后继** bar（后继的 change 相对 0 算，必然失真）——通过在 `cleanedBars` 上按"该 bar 之前一根的 close 为 0"来判断不可行时，改为**只比对 `cleanedBars` 中上游 `change` 与重算值都有限且 `close > 0` 的 bar**，并对"上游 change 缺失"降级为 warning。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test scripts/lib/verify.test.mjs`
Expected: PASS（9 个 test 全绿）

- [ ] **Step 5: 提交**

```bash
git add scripts/lib/verify.mjs scripts/lib/verify.test.mjs
git commit -m "feat: 上游字段语义自检（硬断言 + 软警告）"
```

---

### Task 5: 抓取 CLI 与首份快照

**Files:**
- Create: `scripts/fetch-gold-prices.mjs`
- Create: `test/data-contract.test.mjs`
- Create: `data/gold-prices.json`（由脚本生成）

**Interfaces:**
- Consumes: `SERIES`（Task 1）、`fetchKDataList`/`fetchRealTimeNamed`/`fetchTencentLive`（Task 2）、`cleanBars`/`recomputeChanges`/`mergeUnion`/`buildCurrent`/`computePremium`（Task 3）、`verifySeries`（Task 4）
- Produces: 快照文件 `data/gold-prices.json`，结构严格为 spec §6.1：

```
{ meta: { generatedAt, latestDataDate, schemaVersion: 4, sources[], notes{}, staleSeries[] },
  series: { [id]: { label, group, scope?, field, unit, dates[], values[] } },
  current: { [id]: { price, prevClose, change, changePercent, asOf, inProgress, live? } } }
```

- CLI：`node scripts/fetch-gold-prices.mjs [--dry-run] [--out <path>]`，默认输出 `data/gold-prices.json`；`--dry-run` 只打印摘要不写文件；失败时**不写文件**、退出码非 0。

- [ ] **Step 1: 写快照契约测试 `test/data-contract.test.mjs`**

读 `data/gold-prices.json`（文件不存在时测试**失败并提示先跑抓取脚本**，不要 skip），断言：
- `meta.schemaVersion === 4`
- `Object.keys(series).length === 40`，且 key 集合与 `SERIES` 的 id 集合完全一致
- 每条 `series[id].dates.length === series[id].values.length` 且 ≤ 900
- 每条日期严格升序、无重复
- 每条 `values` 里没有 `null`、`NaN`、`Infinity`；所有值 `> 0`
- 值域：`intl` 序列 1000–20000；`cn` 序列 100–3000；`brand` 序列 100–3000
- `current` 的 key 集合与 `series` 相同
- **卡片/图一致（Review Focus 的验收闸口）**：对每条序列，`current[id].price === series[id].values.at(-1)`；`current[id].prevClose === series[id].values.at(-2)`；`current[id].asOf === series[id].dates.at(-1)`
- `current[id].change === price - prevClose`（容差 1e-9）；`changePercent === change / prevClose`（容差 1e-9）
- `meta.latestDataDate === max(所有序列末日期)`
- 体积：原始 JSON 字节数 ≤ 700 * 1024；`zlib.gzipSync` 后 ≤ 65 * 1024
- `meta.staleSeries` 是数组

- [ ] **Step 2: 运行测试确认失败（快照尚不存在）**

Run: `node --test test/data-contract.test.mjs`
Expected: FAIL，错误信息指向 `data/gold-prices.json` 读不到

- [ ] **Step 3: 实现 `scripts/fetch-gold-prices.mjs`**

流程：
1. 读入既有快照（若存在）用于 union-merge
2. 对 `SERIES` 里每条并发拉 `fetchKDataList(code)`（并发上限 6，避免把上游打挂）；每条独立 try/catch
3. 每条：`cleanBars` → `recomputeChanges` → `verifySeries`；必需序列若 `errors` 非空 → 整轮失败退出；非必需序列若 `errors` 非空 → 沿用既有快照该序列并记入 `staleSeries`
4. 拉 `fetchRealTimeNamed(全部 code)` 做口径字段名交叉校验，不符只记 warning（写进日志，不进快照）
5. 拉 `fetchTencentLive(['hf_XAU','hf_GC'])`，把 `live` 写进 `current['intl.spot']` 与 `current['intl.comex']`
6. 每条序列 `mergeUnion(既有, 新序列, 900)`
7. `buildCurrent` 逐条算 `current`；`today` 用**北京时间**当天（`new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)`）
8. 汇总 `meta.latestDataDate` = 所有序列末日期的最大值
9. 校验体积预算，超限则把 limit 从 900 降到 700 再算一次，仍超限则失败退出
10. 原子写（写 `.tmp` 再 `rename`）；`--dry-run` 只打印摘要（序列数、日期范围、体积、stale 列表）

- [ ] **Step 4: 运行抓取脚本生成首份快照**

Run: `node scripts/fetch-gold-prices.mjs`
Expected: 打印摘要并写出 `data/gold-prices.json`；退出码 0

- [ ] **Step 5: 运行契约测试确认通过**

Run: `node --test test/data-contract.test.mjs`
Expected: PASS（11 个 test 全绿）

- [ ] **Step 6: 提交**

```bash
git add scripts/fetch-gold-prices.mjs test/data-contract.test.mjs data/gold-prices.json
git commit -m "feat: 抓取 CLI 与首份金价快照（40 序列 union-merge 快照）"
```

---

### Task 6: 前端纯逻辑 `assets/logic.js`

**Files:**
- Create: `assets/logic.js`
- Create: `assets/logic.test.js`

**Interfaces:**
- Consumes: 无
- Produces:
  - `RANGES = { week: 7, month: 30, year: 365, year3: 1095 }`
  - `STALE_HOURS = 6`、`DATA_STALE_DAYS = 10`
  - `parseDateOnly(value: string): Date` —— 按北京时间零点解析 `YYYY-MM-DD`
  - `selectRange(dates: string[], rangeKey: string, anchorDate: string)` → `{ startIdx, endIdx, rangeStartIdx }` —— **锚点是数据日期 `anchorDate`，不是浏览器时钟**；`rangeStartIdx` 为区间内第一个下标（无则 `dates.length`），`startIdx` 比它早一个（曲线起点要区间前一点）
  - `sliceSeries(dates: string[], values: number[], startIdx: number, endIdx: number): Array<[string, number]>`
  - `buildSmoothPath(points: Array<[string, number]>, x: (date: string) => number, y: (value: number) => number): string` —— **照搬油价看板 `assets/logic.js` 的实现**（Fritsch–Carlson 单调三次插值）
  - `formatPrice(value: number|null): string`（两位小数，空值 `—`）
  - `formatDelta(value: number|null): string`（`↑`/`↓`/持平，不单靠颜色）
  - `deltaClass(value: number|null): 'up'|'down'|'flat'`
  - `isStale(generatedAt: string, now: Date, hours = STALE_HOURS): boolean`
  - `isDataStale(latestDataDate: string, now: Date, days = DATA_STALE_DAYS): boolean`
  - `nearestByX(items: Array<{ x: number }>, x: number): object | null`
  - `formatStamp(value: string): string` —— 把 `generatedAt` 显示成 `11-30 15:20`

- [ ] **Step 1: 写失败的测试 `assets/logic.test.js`**

- `parseDateOnly('2026-11-30')` 的本地时间日期部分是 `2026-11-30`（不因 UTC 解析前移一天）
- `selectRange` 以 `anchorDate` 为基准：dates `['2026-11-01','2026-11-20','2026-11-28','2026-11-30']`、anchor `'2026-11-30'`、range `'week'`（7 天）→ `rangeStartIdx` 指向 `'2026-11-28'`，`startIdx` 指向 `'2026-11-20'`
- **`selectRange` 的落后场景（Review Focus #4）**：同上但 anchor 传 `'2026-12-05'`（数据落后 5 天）→ 仍能切出 ≥ 1 个点，且结果不依赖 `new Date()`
- `selectRange` 未知 rangeKey → 回落到 `RANGES.month`
- `sliceSeries` 长度与索引区间一致
- `buildSmoothPath` **不过冲性质**：对 20 组随机数据，路径中所有 y 值都落在输入值的 `[min, max]` 内
- `buildSmoothPath` 对两点返回一条直线段；对空数组返回空串
- `formatPrice(null)` → `'—'`；`formatPrice(1103)` → `'1103.00'`
- `formatDelta(1.5)` → `'↑1.50'`；`formatDelta(-1.5)` → `'↓1.50'`；`formatDelta(0)` → `'持平'`
- `deltaClass(0)` → `'flat'`、`deltaClass(1)` → `'up'`、`deltaClass(-1)` → `'down'`
- `isStale`：`generatedAt` 距 now 7 小时 → true；5 小时 → false；空值 → true
- `isDataStale`：`latestDataDate` 距 now 11 天 → false；12 天 → true

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test assets/logic.test.js`
Expected: FAIL，`Cannot find module .../assets/logic.js`

- [ ] **Step 3: 实现 `assets/logic.js`**

`parseDateOnly`、`buildSmoothPath`、`formatPrice`、`formatDelta`、`deltaClass`、`isStale`、`nearestByX` **从油价看板 `assets/logic.js` 原样复制**（该文件第 16-22、54-114、140-162、180-192 行）。新增 `RANGES`（含 `year3`）、`DATA_STALE_DAYS`、`isDataStale`、`selectRange`（改为按 `anchorDate` 切片）、`sliceSeries`、`formatStamp`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test assets/logic.test.js`
Expected: PASS（13 个 test 全绿）

- [ ] **Step 5: 提交**

```bash
git add assets/logic.js assets/logic.test.js
git commit -m "feat: 前端纯逻辑（数据锚点切片、平滑曲线、格式化、滞后判定）"
```

---

### Task 7: 图表模块 `assets/chart.js`

**Files:**
- Create: `assets/chart.js`
- Create: `assets/chart.test.js`

**Interfaces:**
- Consumes: `parseDateOnly`、`buildSmoothPath`（Task 6）、`SERIES`（Task 1，仅用于颜色/线型映射）
- Produces:
  - `SERIES_COLORS: Record<string, string>` 与 `SERIES_DASH: Record<string, string|null>` —— 按序列 id 的兜底色与线型（多序列不能只靠颜色区分）
  - `niceTicks(min: number, max: number, count?: number): number[]` —— 照搬油价看板实现
  - `buildScales({ series, width, height, pad }): { x, y, ticks, plot, width, height }` —— `series` 每项 `{ id, points: Array<[string, number]> }`；**X 轴范围取所有序列日期的并集**（min/max），每条线用同一个 `x(date)` 定位；`y` 轴只按本图序列的值域
  - `buildChartModel({ series, width, height }): { scales, plot, paths, xLabels, yLabels }` —— `paths` 每项 `{ id, d, markers: Array<{ date, value, x, y, inProgress }> }`；`xLabels` 由**所有序列日期的并集**抽稀得到（油价看板是从第一条序列取的，这里必须改）
  - `renderChart(svg, options): model` —— 绘制：网格线、左轴刻度与单位、X 轴刻度、每条线的平滑路径、每个数据点的圆点；**`inProgress` 的最后一个点用空心圆**（`fill: none` + 描边），其余实心；**不画右轴叠加**（本项目两张图各自单轴）

- [ ] **Step 1: 写失败的测试 `assets/chart.test.js`**

- `niceTicks(0, 100, 5)` 返回 5 个左右、含首尾的刻度；`niceTicks(5, 5)` 返回 `[5]`
- `buildScales` 的 X 轴范围覆盖**所有**序列的日期并集：两条序列一条到 `2026-11-30`、一条到 `2026-12-02` → `x('2026-12-02')` 的结果大于 `x('2026-11-30')`
- `buildChartModel` 的 `xLabels` 的横坐标覆盖并集的最晚日期（油价看板版本只会取第一条序列的日期，这里必须不同）
- `buildChartModel` 的 `markers` 数量 == 该序列的数据点数
- **`inProgress` 标记**：某序列最后一点在 `inProgressDates` 内 → 该 marker 的 `inProgress === true`，其余为 false
- `buildChartModel` 对空 series → `paths` 为空数组、`yLabels` 为空数组，不抛异常
- **不过冲**：渲染模型里路径的所有 y 落在数据值域内（与 Task 6 的性质测试同一断言，图表侧再钉一次）

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test assets/chart.test.js`
Expected: FAIL，`Cannot find module .../assets/chart.js`

- [ ] **Step 3: 实现 `assets/chart.js`**

从油价看板 `assets/chart.js` 复制 `niceTicks`、`el`、`cssVar`、`pickLabelIndices`、`buildScales` 的骨架，**但**：
- 删掉 `overlay` / `ticks2` / `x2` / `y2` / `rightLabels` / `overlayPath` 全部右轴叠加逻辑（两张图各自单轴）
- `buildScales` 的 `tMin`/`tMax` 改为**所有序列日期的并集**范围（油价看板已是这个行为，保留）
- `buildChartModel` 的 `xLabels` 改用并集日期数组抽稀
- `renderChart` 的单位文案改为按图传入（`'美元/盎司'` 或 `'元/克'`），颜色从 CSS 变量 `--series-<id>` 读、兜底用 `SERIES_COLORS`
- `inProgress` 的空心圆：`fill: none` + `stroke` 用线色，`stroke-width: 2`
- `import { parseDateOnly, buildSmoothPath } from './logic.js?v=<VERSION>'` —— **版本号必须与 `index.html` 引用的一致**

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test assets/chart.test.js`
Expected: PASS（7 个 test 全绿）

- [ ] **Step 5: 提交**

```bash
git add assets/chart.js assets/chart.test.js
git commit -m "feat: SVG 图表模块（每序列自带日期轴、空心标注当日进行中）"
```

---

### Task 8: 页面骨架与金调主题

**Files:**
- Create: `index.html`
- Create: `assets/styles.css`
- Create: `assets/theme.test.mjs`

**Interfaces:**
- Consumes: 无（静态资源）
- Produces:
  - `index.html` 的 DOM id 契约（`assets/app.js` 与 Task 9 依赖）：
    - `#meta-bar`（抓取时间 + 最新报价日）、`#refresh-btn`、`#theme-toggle`
    - `#card-intl`、`#card-au9999`、`#card-brand-range`（三张摘要卡）
    - `#brand-table`（`<table>`，`<tbody id="brand-tbody">`）、`#brand-search`、`#brand-table-note`
    - `#range-tabs`（radio：`week`/`month`/`year`/`year3`）、`#series-chips`、`#brand-chips`
    - `#chart-intl`（`<svg>`）、`#chart-domestic`（`<svg>`）、`#chart-intl-legend`、`#chart-domestic-legend`
    - `#status-live`（`role="status" aria-live="polite"`）
  - `assets/styles.css` 的 CSS 变量契约：
    - 主题：`--bg`、`--surface`、`--glass`、`--fg`、`--fg-muted`、`--outline`、`--outline-soft`、`--primary`、`--on-primary`、`--up`、`--up-container`、`--on-up-container`、`--down`、`--down-container`、`--flat-container`、`--on-flat-container`
    - 序列色：`--series-intl-spot`、`--series-intl-comex`、`--series-cn-au9999`、`--series-cn-td`、`--series-cn-shfeau`、`--series-cn-au9995`、`--series-brand-zdf`、`--series-brand-lfx`、`--series-brand-zss`（共 9 条，值取自 Task 7 的 `SERIES_COLORS`）
    - 层级：`--radius-card`、`--shadow-card`、`--blur-glass`
  - `assets/theme.test.mjs`：一个纯文本静态检查测试（用 `readFileSync` 读 `assets/styles.css` 与 `index.html`）

- [ ] **Step 1: 写失败的测试 `assets/theme.test.mjs`**

静态断言（正则匹配文件内容）：
- `styles.css` 里 `:root` 声明了 `color-scheme: light dark`
- `styles.css` 里**同时**存在 `:root:has(> head > meta[name="color-scheme"][content="dark"])` 与 `:root:has(> head > meta[name="color-scheme"][content="light"])` 两条规则
- `styles.css` 里没有 `overflow-x: hidden`（不得用截断滚动来藏横向溢出）
- `styles.css` 里存在 `--target-size: 24px` 与 `@media (pointer: coarse)` 下的 `44px`
- `styles.css` 里存在 `@container` 查询（表格堆叠布局用容器查询而非视口媒体查询）
- `styles.css` 里存在 `text-wrap: balance` 与 `text-wrap: pretty`
- `styles.css` 里渐变文字用的是 `background-image` + `background-clip` + `color: transparent`（断言出现 `background-image:` 且**不出现** `background: linear-gradient`）
- `index.html` 里存在上面列出的**全部** DOM id
- `index.html` 的 `<meta name="color-scheme" content="light dark">` 之后紧跟一个**非 module、无 defer** 的内联 `<script>`（FOUC 防护）
- `index.html` 里 `assets/styles.css?v=`、`assets/app.js?v=` 都带版本参数，且 `assets/app.js` 是 `type="module"`

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test assets/theme.test.mjs`
Expected: FAIL，文件不存在

- [ ] **Step 3: 实现 `index.html`**

从油价看板 `index.html` 改写：删掉省份/标号筛选，加三张摘要卡 + 品牌对比表 + 两组图；保留顶栏、深浅色切换、刷新、`#status-live`、页脚口径说明。`<script type="module" src="./assets/app.js?v=20261130.1">`。

- [ ] **Step 4: 实现 `assets/styles.css`**

从油价看板 `assets/styles.css` 复制后改：
- **色相改金调**：把 `--primary` 等换成金调（建议亮色 `#9a6200` / 深色 `#f0b64a`），并为 9 条序列各配一色（国际两条用暖金/琥珀，国内三条用铜/古铜/黄铜，3 个默认品牌用金/玫瑰金/浅金），保证两两可分且 ≥ 3:1 非文本对比
- **加对称深浅色映射**（两条 `:root:has(...)`）
- 保留 Aurora Glass 三层径向渐变背景、玻璃拟态卡片、内顶高光、悬浮光晕、发光曲线、rise 入场动效与 `prefers-reduced-motion` 关闭
- 渐变价格大字用 `background-image` 长属性 + `background-clip: text` + `color: transparent` + 实色回退
- 涨跌徽标用 `contrast-color(var(--badge-bg))` + 实色回退（`@supports not (color: contrast-color(red))`）
- 品牌表：`@container`（阈值 600px）下切换堆叠卡片布局，`thead { display: none }`，`td::before` 用 CSS 变量注入列标签；滚动容器 `tabindex="0" role="region" aria-labelledby`
- 触摸目标 `--target-size: 24px`，`@media (pointer: coarse)` 提升到 `44px`
- `text-wrap: balance`（h1/h2/h3）、`text-wrap: pretty`（p/li）

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test assets/theme.test.mjs`
Expected: PASS（10 个 test 全绿）

- [ ] **Step 6: 提交**

```bash
git add index.html assets/styles.css assets/theme.test.mjs
git commit -m "feat: 页面骨架与金调 Aurora Glass 主题（对称深浅色映射）"
```

---

### Task 9: 前端状态与渲染 `assets/app.js`

**Files:**
- Create: `assets/app.js`
- Create: `assets/app.test.js`

**Interfaces:**
- Consumes: Task 5 的快照 JSON、Task 6 的 `assets/logic.js`、Task 7 的 `assets/chart.js`、Task 8 的 DOM id 契约
- Produces:
  - `deriveView(snapshot, state, now = new Date())` → `{ cards: {...}, tableRows: [...], charts: { intl: [...], domestic: [...] }, anchorDate, stale }` —— 纯函数，不碰 DOM
    - `state`：`{ range: 'week'|'month'|'year'|'year3', selectedSeries: string[], selectedBrands: string[], search: string }`
    - `anchorDate` = `snapshot.meta.latestDataDate`
    - `cards`：`{ intl: { price, change, changePercent, asOf, live? }, au9999: {...}, brandRange: { min, max, medianPremium, baselineDate, count } }`
    - `brandRange` 只统计 `SUMMARY_CARD_IDS`（14 家 `scope === 'retail'`）
    - `tableRows`：按 `scope` 分组（`retail` → `bar` → `wholesale`）排序，每行 `{ id, label, field, price, change, changePercent, asOf, premium, baselineDate, scope, stale }`
    - `premium` 用 `computePremium` 的规则：基准取该行价格日当日或之前最近的 `cn.au99999` 收盘价
  - `applyLiveUpdate(view, liveMap)` → 只改国际两条的 `cards.intl.price` 与 `changePercent`，并在 `cards.intl.live` 记录腾讯的 `date`/`time`；**不动任何图表数据**
  - `parseTencentText(text)` → `Record<string, string[]>` —— 浏览器侧拆腾讯响应行；**调用方必须先用 `new TextDecoder('gbk').decode(await res.arrayBuffer())`**

- [ ] **Step 1: 写失败的测试 `assets/app.test.js`**

用一份**手写的迷你快照**做夹具（不要读真实快照，保证测试不依赖网络与 CI 状态）：
```
{ meta: { generatedAt: '2026-11-30T15:20:11+08:00', latestDataDate: '2026-11-30', staleSeries: [] },
  series: { 'cn.au9999': { label:'上金所 Au99.99', group:'cn', scope:null, field:'黄金9999', unit:'元/克',
                          dates:['2026-11-27','2026-11-28','2026-11-30'], values:[784.0, 785.0, 783.62] },
            'intl.spot': { label:'伦敦金现', group:'intl', scope:null, field:'现货黄金', unit:'美元/盎司',
                          dates:['2026-11-27','2026-11-30'], values:[3653.72, 3658.60] },
            'brand.zdf': { label:'周大福', group:'brand', scope:'retail', field:'饰品金价(内地)', unit:'元/克',
                          dates:['2026-11-27','2026-11-30'], values:[1093.0, 1103.0] } },
  current: { ... 与 series 末值一致的 current ... } }
```
断言：
- `deriveView` 的 `anchorDate === '2026-11-30'`
- `cards.au9999.price === 783.62`、`change === 783.62 - 785.0`、`changePercent === change / 785.0`
- `cards.intl.price === 3658.60`
- `cards.brandRange.count` 只统计 `scope === 'retail'` 的渠道（夹具里只有周大福 → count 1）
- `cards.brandRange.min === max === 1103`
- `tableRows` 里周大福行的 `premium === 1103 - 785.0`（基准取 `2026-11-30` 当日的 Au99.99）、`baselineDate === '2026-11-30'`
- **基准日回退**：夹具里周大福的 `dates` 末位为 `'2026-11-28'`（交易所当日无 bar）→ `premium` 用 `'2026-11-28'` 的 785.0，`baselineDate === '2026-11-28'`
- `charts.domestic` 里每条序列的点已按 `state.range` 相对 `anchorDate` 切片
- `deriveView` 对 `state.range = 'week'` 且 anchor 为 `'2026-11-30'` 时，`charts.domestic` 的周大福序列含 `'2026-11-30'` 这点
- `applyLiveUpdate` 只改 `cards.intl.price` / `cards.intl.changePercent` / `cards.intl.live`，**`charts` 对象保持引用不变**（用 `assert.equal(before, after)` 断言同一引用）
- `parseTencentText('v_hf_XAU="3662.39,0.23,...,2026-11-30,伦敦金（现货黄金）";')` → `{ hf_XAU: [...] }` 的第 0 项为 `'3662.39'`、第 12 项为 `'2026-11-30'`、第 13 项为 `'伦敦金（现货黄金）'`

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test assets/app.test.js`
Expected: FAIL，`Cannot find module .../assets/app.js`

- [ ] **Step 3: 实现 `assets/app.js`**

- `deriveView` 纯函数：从 `snapshot.series` 取 `state.selectedSeries`（国际组）与 `state.selectedBrands`，按 `anchorDate` 调 `selectRange` + `sliceSeries`；品牌表按 `scope` 分组、`search` 过滤（对 `label` 与 `field` 做不区分大小写的包含匹配）
- `applyLiveUpdate` 只替换国际卡片的现价与涨跌幅，涨跌绝对值用腾讯的 `changePercent` × 快照里国际序列的 `prevClose` 推出（保证与卡片上的昨收口径一致），并记 `live: { date, time, source: 'tencent' }`
- DOM 部分：`bootstrap()` 读 `./data/gold-prices.json` → `deriveView` → 渲染；渲染函数按 Task 8 的 id 契约写
- 实时补齐：快照 `generatedAt` 距 now > 6 小时 或 用户点刷新 → `fetch('https://qt.gtimg.cn/q=hf_XAU,hf_GC')` → **`new TextDecoder('gbk').decode(await res.arrayBuffer())`** → `parseTencentText` → 校验字段数 14、`[12]` 日期格式、`[13]` 等于 `TENCENT_EXPECTED` 对应值、`[4] ≥ [5]` → `applyLiveUpdate` → 重渲染国际卡；任一校验失败则保留快照并提示
- 图表：`renderChart(svgIntl, { series: charts.intl, width, height, unit: '美元/盎司' })` 与 `renderChart(svgDomestic, { series: charts.domestic, width, height, unit: '元/克' })`；宽度用 `svg.parentElement.clientWidth`，并用 `ResizeObserver` 重算
- `import` 全部带 `?v=20261130.1`（与 `index.html` 一致）

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test assets/app.test.js`
Expected: PASS（12 个 test 全绿）

- [ ] **Step 5: 跑全量测试**

Run: `npm test`
Expected: 全部 PASS（series 8 + upstream 9 + transform 16 + verify 9 + contract 11 + logic 13 + chart 7 + theme 10 + app 12 = 95 个 test 左右）

- [ ] **Step 6: 提交**

```bash
git add assets/app.js assets/app.test.js
git commit -m "feat: 前端状态与渲染（三摘要卡、品牌溢价表、双图、腾讯实时补齐）"
```

---

### Task 10: 对比度校验

**Files:**
- Create: `tools/check-contrast.mjs`
- Create: `test/contrast.test.mjs`

**Interfaces:**
- Consumes: `assets/styles.css` 里的金调 token 值（从油价看板 `tools/check-contrast.mjs` 搬 token 表后改成金调）
- Produces: `tools/check-contrast.mjs` 的 CLI（`node tools/check-contrast.mjs`，退出码非 0 表示有不达标配对）与导出的 `PAIRS`（`{ name, fg, bg, min }[]`）供测试引用

- [ ] **Step 1: 写失败的测试 `test/contrast.test.mjs`**

- 导入 `PAIRS`（工具缺失时测试失败并提示先实现工具）
- 断言每条配对的实测对比度 ≥ `min`
- 断言文本类配对 `min >= 4.5`、非文本/图形类 `min >= 3`
- 断言 `PAIRS` 至少覆盖：正文、弱化文本、涨跌两个方向、徽标文字、9 条序列色与背景、渐变价格大字两端

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test test/contrast.test.mjs`
Expected: FAIL，`Cannot find module .../tools/check-contrast.mjs`

- [ ] **Step 3: 实现 `tools/check-contrast.mjs`**

从油价看板 `tools/check-contrast.mjs` 复制实现（相对亮度 + WCAG 比值计算），把 token 表换成 Task 8 的金调值；补上 9 条序列色与背景的配对。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test test/contrast.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add tools/check-contrast.mjs test/contrast.test.mjs
git commit -m "test: 金调主题对比度校验"
```

---

### Task 11: CI 部署与 README

**Files:**
- Create: `.github/workflows/ci.yml`
- Create: `.github/workflows/deploy.yml`
- Create: `README.md`

**Interfaces:**
- Consumes: Task 5 的抓取脚本、Task 9 的前端产物
- Produces: 两条 GitHub Actions 工作流 + 仓库说明文档

- [ ] **Step 1: 创建 `.github/workflows/ci.yml`**

从油价看板 `ci.yml` 复制：`on: push(branches: [main])` + `pull_request`，`permissions: contents: read`，`ubuntu-latest` + `setup-node@v4`（node 20），步骤 `npm test`。

- [ ] **Step 2: 创建 `.github/workflows/deploy.yml`**

从油价看板 `deploy.yml` 复制并改：
- `schedule` cron 改为 `'20 */2 * * *'`
- `permissions` 保留 `contents: write` / `pages: write` / `id-token: write`
- `concurrency: { group: pages, cancel-in-progress: false }`
- `update` job：checkout → setup-node(20) → `node scripts/fetch-gold-prices.mjs` → `git add data` → **无条件 commit**（因为 `meta.generatedAt` 每轮刷新；消息 `chore(data): 更新金价快照 $(TZ=Asia/Shanghai date '+%F %H:%M')`）→ `git pull --rebase origin main` → `git push`
- `deploy` job：checkout(`ref: main`) → `configure-pages@v5` → `upload-pages-artifact@v3`（`path: .`）→ **sleep 15** → `deploy-pages@v4`

- [ ] **Step 3: 写 `README.md`**

必须包含：
- 一句话说明这是什么站、覆盖哪三个口径
- **口径警示**：国际=美元/盎司，国内与金店=元/克；零售 / 投资金条 / 批发基准三档不可混比；品牌价是零售挂牌价非成交价；溢价基准 = 上金所 Au99.99 收盘价（按各渠道价格日期就近取值）
- 数据源与上游端点（含 `Referer` 要求）
- 本地开发：`npm test`；`node scripts/fetch-gold-prices.mjs [--dry-run]`；`python3 -m http.server` 看页面
- 部署：Pages 设置、`gh workflow run deploy.yml --repo zuoshiyue/gold-price-viewer` 的 keepalive 提醒（公开仓库 60 天无活动会停用 schedule）
- 维护须知：所有 import 的 `?v=` 版本号发版必须统一递增；git 历史增长速率（12 次/天 × 约 60KB blob ≈ 260MB/年）
- 免责声明

- [ ] **Step 4: 跑全量测试并做本地冒烟**

Run: `npm test`
Expected: 全部 PASS

Run: `node scripts/fetch-gold-prices.mjs --dry-run`
Expected: 打印摘要（40 序列、日期范围、体积、stale 列表），**不写文件**

- [ ] **Step 5: 提交**

```bash
git add .github/workflows/ci.yml .github/workflows/deploy.yml README.md
git commit -m "ci: 定时抓取部署与仓库说明"
```

- [ ] **Step 6: 建远端并开 Pages**

```bash
gh repo create zuoshiyue/gold-price-viewer --public --source=. --remote=origin --push
gh api -X POST repos/zuoshiyue/gold-price-viewer/pages -f source[branch]=main -f source[path]=/ 2>/dev/null || true
git push -u origin main
```

- [ ] **Step 7: 线上冒烟**

Run: `curl -sI https://zuoshiyue.github.io/gold-price-viewer/ | head -1`
Expected: `HTTP/2 200`

Run: `curl -s https://zuoshiyue.github.io/gold-price-viewer/data/gold-prices.json | head -c 200`
Expected: 以 `{"meta":` 开头

用浏览器打开线上地址，确认：两张图各自单轴且单位正确、三张摘要卡有数字、品牌表 34 行分组正确、375px 宽无横向滚动、深浅色可切。

- [ ] **Step 8: 把分支合回 main 并清理**

在主 checkout 执行 `git merge --squash feature/gold-price-viewer`（若用了独立分支），提交信息带 `[金价看板]` 前缀；推送后删除过程分支。**删除分支由用户决定，不自动执行。**

---

## Self-Review

**1. Spec 覆盖**

| Spec 章节 | 对应任务 |
|---|---|
| §3 C1–C15 实测事实 | Task 2（端点与字段）、Task 3（清洗）、Task 4（自检）、Task 5（抓取） |
| §4.1–§4.6 方案对比结论 | Task 1（序列清单）、Task 3（union-merge + 自算涨跌）、Task 7（每序列日期轴、无右轴） |
| §5 系统架构与刷新策略 | Task 5（CI 快照）、Task 9（腾讯实时补齐）、Task 11（deploy.yml） |
| §6.1 数据契约 | Task 5（生成）+ Task 5 契约测试（校验） |
| §6.2 关键约定 | Task 3（union-merge + 900 上限）、Task 8（每序列 dates/values） |
| §6.3 清洗与推导五步 | Task 3（cleanBars / recomputeChanges / buildCurrent / pickBaseline / computePremium）、Task 4（自检） |
| §6.4 失败保护 | Task 4（硬/软断言）、Task 5（整轮失败 vs 单序列降级） |
| §6.5 语义自检表 | Task 4（六条断言） |
| §7 序列清单 40 条 | Task 1（照抄 spec 表格） |
| §10.1 信息架构 | Task 8（DOM 契约）+ Task 9（渲染） |
| §10.2 图表规则 | Task 6（锚点切片）、Task 7（平滑曲线、空心点、双图单轴） |
| §10.3 视觉与主题 | Task 8（金调 Aurora Glass） |
| §10.4 现代 Web 指南 | Task 8（对称映射 / contrast-color / 容器查询 / 触摸目标 / text-wrap）、Task 10（对比度） |
| §10.5 腾讯补齐范围 | Task 9（`applyLiveUpdate` 只改卡片）+ Task 9 测试断言引用不变 |
| §10.6 健壮性与新鲜度 | Task 6（`isStale` / `isDataStale`）、Task 9（横幅与卡片日期） |
| §10.7 无障碍 | Task 8（`role="img"`、`aria-live`、可访问名）、Task 9（tooltip 与 `aria-label`） |
| §11 口径与坑 | Task 3 / Task 4 / Task 8 / Task 9 / Task 11（README 口径段） |
| §12 油价看板的坑 | Task 8（`background-image`、`light-dark()` 不写长度、对称映射、版本参数） |
| §14 测试策略 | 每个任务各自带测试；Task 5 契约、Task 10 对比度 |
| §15 验收标准 | Task 5 契约测试（卡片/图一致）、Task 9 测试（实时补齐不改图）、Task 11 步骤 7（线上冒烟） |

**缺口检查**：spec §13 的"未决事项"是设计期决策，已在 Global Constraints 与各任务中落为具体常量，无需单独任务。spec 提到 `meta.notes` 的文案 —— 已并入 Task 5 步骤 3 的快照结构。

**2. Step scan**：每个步骤都能让执行者写出唯一合理的实现。Task 3 Step 3 给了 6 个精确签名与算法要点；Task 5 Step 3 给了 10 步流程；Task 8/9 的 DOM id 与 CSS 变量契约是清单式的，执行者只需照抄。

**3. 类型一致性**：`Bar`（Task 2 定义，Task 3/4 复用）；`{ dates, values }` 序列形状在 Task 3 定义，Task 5/6/9 一致；`current[id]` 的 6 个字段在 Task 5 定义、Task 5 契约测试与 Task 9 `deriveView` 一致；`SERIES` 条目的 9 个字段在 Task 1 定义，Task 8 的 CSS 变量名 `--series-<id>` 由 Task 1 的 id 派生，Task 7 的 `SERIES_COLORS` 同源。

**4. Review Focus**：5 条全部落到具体步骤 —— #1 → Task 3 Step 1 的"撤回场景"测试；#2 → Task 2 Step 1 的 NaN 消毒测试；#3 → Task 3 Step 1 的"潮宏基式场景"测试；#4 → Task 6 Step 1 的"落后场景"测试；#5 → Task 9 Step 1 的 `parseTencentText` + Step 3 的 `TextDecoder('gbk')` 要求。

**5. Proportion**：计划 11 个任务，约 480 行；spec 约 620 行。计划里绝大多数步骤是"签名 + 测试名 + 断言值"，没有函数体，比例合理。
