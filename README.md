# 金价看板 · Gold Price Viewer

> 国际金价、上金所 Au99.99 与 34 家金店渠道金价的静态看板，含溢价对比与走势图。GitHub Actions 常驻调度自动校验快照（内容有变化才写入），GitHub Pages 托管页面。

🔗 在线站点：<https://zuoshiyue.github.io/gold-price-viewer/> · 源码：<https://github.com/zuoshiyue/gold-price-viewer>

## ⚠️ 口径：先读这一节

这几条是页面的硬约束，改代码时不要破坏：

- **国际金价是美元/盎司，上金所与金店是元/克**，两者**不做折算**、不共轴、不用双轴。拆成两张各自单轴的图（国际一张、国内+饰品一张）。
- 渠道价是**零售挂牌价，不是成交价**。
- **零售饰品 / 投资金条 / 批发基准三档口径不可混排**。表格按口径分组，排序只在组内生效 —— 批发基准再便宜也不会排到零售前面去。
- 溢价 = 渠道现价 − **该渠道价格日当日或之前最近**的上金所 Au99.99 收盘价。基准日与价格日不同时，溢价单元格会标出实际基准日。
- 摘要卡「主流品牌价区间」只统计 14 家全国连锁零售品牌，排除区域高溢价品牌与金条/批发口径。
- **图表上的点永远是金投网日线收盘价。** 浏览器实时补齐只替换国际摘要卡的现价与涨跌，不动图表；卡片标注「实时 · 腾讯」时，主数字才是腾讯实时价。

## ✨ 核心能力

- 三张 KPI 卡（国际金价 / 上金所 Au99.99 / 主流品牌价区间），国际卡为主卡
- 时间区间切换 + 可折叠「序列与渠道」面板 + 两张单轴图，图例即开关
- 34 个品牌收进折叠面板搜索；每张图上方给出区间涨跌 / 最高 / 最低 / 数据点数
- 渠道对比：搜索 + 口径筛选 + 组内排序，现价 / 涨跌 / 溢价列等宽右对齐，溢价带数据条
- 顶栏吸顶，区块导航随滚动高亮；筛选状态写进 URL hash，可直接分享，顶栏「复制链接」一键复制当前视图 URL
- 摘要卡「主流品牌价区间」同时标注最低 / 最高价对应的品牌名
- 部分序列沿用旧快照时元信息栏提示「N 条序列沿用旧快照」；快照过期判定改看最近一次成功校验时间（`checkedAt`）

## 🧩 页面结构与交互

按「先看结论 → 再看走势 → 最后查明细」排列：

1. **当前价格**：三张 KPI 卡。国际卡占两列宽，实时价补齐成功后会闪一下提示数字变了。
2. **走势**：区间切换 + 折叠序列面板 + 两张单轴图。图例点一下即把序列移出 / 放回图表，与序列面板、表格行同步；每张图上方给出区间涨跌 / 最高 / 最低 / 数据点数。
3. **渠道对比**：搜索 + 口径筛选 + 组内排序。溢价数据条按**口径分组内**最大值缩放，三档口径互不比较；已加入图表的行带一个序列色圆点。

## 🏗 项目结构

```
index.html                    页面骨架
assets/styles.css             设计 token 与全部样式（深浅两套主题，无构建）
assets/logic.js               纯函数：区间切片 / 平滑曲线 / 格式化 / 区间统计
assets/chart.js               自绘 SVG 图表（零依赖，Fritsch–Carlson 单调插值）
assets/view-state.js          纯函数：口径筛选 / 组内排序 / URL 状态
assets/app.js                 状态 + 渲染 + 实时补齐
data/gold-prices.json         快照产物（入库，union-merge + 最近 900 个日期）
scripts/fetch-gold-prices.mjs 抓取编排 + 语义自检 + 原子写
scripts/lib/                  upstream（抓取层）/ transform（清洗推导）/ verify（自检）/ series（序列清单）
assets/*.test.js              前端纯函数单测（切片 / 格式化 / 视图状态 / 交互）
test/                         快照契约 + 对比度校验
docs/superpowers/             设计规格与实现计划
```

## 🚀 快速开始

零运行时依赖、零构建步骤。

```bash
npm test                                       # 单元 + 契约 + 对比度校验
node scripts/fetch-gold-prices.mjs --dry-run   # 联网实跑上游，校验返回结构与体积预算
python3 -m http.server 4173                    # 或任意静态服务器（ES Module 需要 http）
```

## 🔧 数据源

| 用途 | 来源 |
| --- | --- |
| 日线 OHLC（40 条序列） | 金投网 / jijinhao `sQuoteCenter/kDataList.htm`（需 Referer，无 CORS） |
| 口径字段名与单位交叉校验 | `quoteCenter/realTime.htm`（JSON、具名键） |
| 国际实时价（页面与 CI 各取一份） | 腾讯财经 `qt.gtimg.cn/q=hf_XAU,hf_GC`（GBK，ACAO: *） |

国内与品牌序列**没有**浏览器实时通道（上游无 CORS），只能靠 Actions 刷新；国际现货由浏览器在页面可见时每分钟补齐一次。

## 📦 部署

- **首次**：仓库 Settings → Pages → Build and deployment → Source 选 **GitHub Actions** → Save。这一步**不能**由工作流自动完成 —— Actions 的 `GITHUB_TOKEN` 无权创建 Pages 站点（`configure-pages` 的 `enablement: true` 会报 `Resource not accessible by integration`）。
- **之后**：push 到 `main` 自动触发「Update Data & Deploy」：抓数据 → 提交快照 → 部署 Pages。
- **常驻调度**：`.github/workflows/keepalive.yml` 约每 30 分钟用 `workflow_dispatch` 触发一次上面的工作流；它在运行期间接力唤醒自己（单次最长 5.5 小时、连续维持 20 小时），`schedule`（cron `7 */5 * * *`）只负责重新点着这条链路。
- **按内容判定写入**：抓取结果与仓库快照做内容指纹比对（忽略实时报价与时间戳），内容未变时只更新 `meta.checkedAt` 心跳、不改变 `generatedAt`，避免每个抓取周期都产生噪音 commit；页面过期判定以 `checkedAt` 为准。
- **抓取重试**：`deploy.yml` 的抓取步骤失败会自动重试（最多 3 次、间隔 20 秒）。

## 🛠 已知限制

- 上游是唯一可达的数据源，上游改接口即全站失效。缓解手段：CI 快照 + union-merge 历史沉淀 + 构建期语义自检（漂移会立刻暴露，而不是静默画错）。
- 快照体积预算：≤ 700KB 原始 / ≤ 65KB gzip（契约测试会校验）。
- 图表 x 轴标签数量随画布宽度自适应（`axisLabelBudget`）：窄屏自动降到 4 个，避免日期标签互相压字。
- CN 访问 `*.github.io` 的可达性取决于网络环境。
- 公开仓库 60 天无活动会静默停用 `schedule` 触发器；`keepalive.yml` 的自接力链路能兜住这类停摆，数据仍停更时手动跑一次：
  ```bash
  gh workflow run keepalive.yml --repo zuoshiyue/gold-price-viewer
  ```
  页面右上角的「立即更新 ↗」按钮也会跳到同一条手动触发入口。
