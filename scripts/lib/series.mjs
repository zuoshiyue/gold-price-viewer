/**
 * 序列清单：40 条（6 条参考序列 + 34 个渠道）的唯一真相。
 *
 * - `code` 是金投网/jijinhao 的上游代码。**写错不会报错，会静默返回完全不相干的商品**
 *   （例：JO_42672 实为「高浓度复合肥」元/公斤），所以 code 必须与上游 showName/unit 逐条核对过。
 * - `field` 是上游自己的口径字段名（showName 原文），页面逐字展示，不做归一。
 * - `scope` 只对渠道有意义：retail 零售饰品 / bar 投资金条 / wholesale 批发基准；
 *   参考序列为 null。页面按它分组，三档口径不混排排名。
 */

/** 溢价基准：上金所 Au99.99 收盘价。 */
export const BASELINE_ID = 'cn.au9999';

/** 口径分组标签。 */
export const SCOPE_LABELS = {
  retail: '零售饰品',
  bar: '投资金条',
  wholesale: '批发基准',
};

/** 全部序列。顺序：6 条参考序列在前，其后 34 个渠道。 */
export const SERIES = [
  // —— 参考序列（必需）——
  { id: 'intl.spot', label: '伦敦金现', code: 'JO_92233', group: 'intl', scope: null, field: '现货黄金', unit: '美元/盎司', required: true, inSummaryCard: false, inChartByDefault: false },
  { id: 'intl.comex', label: 'COMEX 纽约黄金', code: 'JO_12552', group: 'intl', scope: null, field: 'COMEX黄金', unit: '美元/盎司', required: true, inSummaryCard: false, inChartByDefault: false },
  { id: 'cn.au9999', label: '上金所 Au99.99', code: 'JO_71', group: 'cn', scope: null, field: '黄金9999', unit: '元/克', required: true, inSummaryCard: false, inChartByDefault: false },
  { id: 'cn.td', label: '黄金 T+D', code: 'JO_9753', group: 'cn', scope: null, field: '黄金T+D', unit: '元/克', required: true, inSummaryCard: false, inChartByDefault: false },
  { id: 'cn.shfeAu', label: '上期所黄金期货 AU', code: 'JO_165732', group: 'cn', scope: null, field: '沪金主力', unit: '元/克', required: true, inSummaryCard: false, inChartByDefault: false },
  { id: 'cn.au9995', label: '黄金 9995', code: 'JO_70', group: 'cn', scope: null, field: '黄金9995', unit: '元/克', required: true, inSummaryCard: false, inChartByDefault: false },

  // —— 渠道：零售饰品口径 ——
  { id: 'brand.zdf', label: '周大福', code: 'JO_56040', group: 'brand', scope: 'retail', field: '饰品金价(内地)', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: true },
  { id: 'brand.lfx', label: '老凤祥', code: 'JO_42659', group: 'brand', scope: 'retail', field: '足金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: true },
  { id: 'brand.zss', label: '周生生', code: 'JO_56048', group: 'brand', scope: 'retail', field: '饰品金价(内地)', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: true },
  { id: 'brand.zlf', label: '周六福', code: 'JO_42653', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.lfzb', label: '六福珠宝', code: 'JO_56044', group: 'brand', scope: 'retail', field: '饰品金价(内地)', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.lm', label: '老庙', code: 'JO_42636', group: 'brand', scope: 'retail', field: '足金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.cb', label: '菜百', code: 'JO_42643', group: 'brand', scope: 'retail', field: '足金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.zghj', label: '中国黄金', code: 'JO_348900', group: 'brand', scope: 'retail', field: '足金饰品', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.chj', label: '潮宏基', code: 'JO_52670', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.mpzb', label: '明牌珠宝', code: 'JO_344211', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.bthj', label: '百泰黄金', code: 'JO_52696', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.jdf', label: '金大福', code: 'JO_52687', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.qljd', label: '齐鲁金店', code: 'JO_52680', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.yyjd', label: '亚一金店', code: 'JO_52672', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.jmzb', label: '吉盟珠宝', code: 'JO_52689', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: true, inChartByDefault: false },
  { id: 'brand.jxzb', label: '金象珠宝', code: 'JO_52698', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.xgdzb', label: '星光达珠宝', code: 'JO_52709', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.jlss', label: '金兰首饰', code: 'JO_52711', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.jhzb', label: '嘉华珠宝', code: 'JO_52703', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.yzjd', label: '扬州金店', code: 'JO_52702', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.czjd', label: '常州金店', code: 'JO_52699', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.chzb', label: '城隍珠宝', code: 'JO_52707', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.ftzb', label: '福泰珠宝', code: 'JO_52705', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.dxjd', label: '东祥金店', code: 'JO_52692', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.qxzx', label: '千禧之星', code: 'JO_52686', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.fyzb', label: '富艺珠宝', code: 'JO_92438', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.bqyl', label: '宝庆银楼', code: 'JO_52674', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.chjd', label: '萃华金店', code: 'JO_52694', group: 'brand', scope: 'retail', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.dbjdzb', label: '多边金都', code: 'JO_63849', group: 'brand', scope: 'retail', field: '千足金饰品', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.jyj', label: '金银街', code: 'JO_61428', group: 'brand', scope: 'retail', field: '千足金首饰', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.pdlzb', label: '胖东来', code: 'JO_351132', group: 'brand', scope: 'retail', field: '足金饰品(普通工艺)', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },

  // —— 渠道：投资金条口径 ——
  { id: 'brand.zghjbar', label: '中国黄金（投资金条）', code: 'JO_52684', group: 'brand', scope: 'bar', field: '投资金条/储值金条/元宝金：零售价', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
  { id: 'brand.gse', label: '高赛尔', code: 'JO_52681', group: 'brand', scope: 'bar', field: '金条', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },

  // —— 渠道：批发基准口径 ——
  { id: 'brand.shuibei', label: '水贝黄金', code: 'JO_346627', group: 'brand', scope: 'wholesale', field: '黄金价格', unit: '元/克', required: false, inSummaryCard: false, inChartByDefault: false },
];

/** id → 序列条目。 */
export const SERIES_BY_ID = new Map(SERIES.map((item) => [item.id, item]));

/** 必需序列 id（抓取失败即整轮失败）。 */
export const REQUIRED_IDS = SERIES.filter((item) => item.required).map((item) => item.id);

/** 摘要卡「主流品牌价区间」用的 14 家全国连锁零售品牌。 */
export const SUMMARY_CARD_IDS = SERIES.filter((item) => item.inSummaryCard).map((item) => item.id);

/** 默认勾选进图表的 3 个品牌。 */
export const DEFAULT_CHART_IDS = SERIES.filter((item) => item.inChartByDefault).map((item) => item.id);
