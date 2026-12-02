#!/usr/bin/env node
/**
 * 金价看板设计 token 对比度校验（Auora Glass 金调版）：
 * 文本/非文本配对必须达到 WCAG 要求；玻璃卡按混合后的等效实色计算。
 * 用法：node tools/check-contrast.mjs
 */

/** 玻璃卡的等效实色：半透明玻璃叠在页面底色上的结果。 */
const TOKENS = {
  light: {
    bg: '#f5f1e7',
    surface: '#fffdf7', // 卡片等效实色
    glass: '#fdfaf2', // rgb(255 252 245 / 82%) 混在 #f5f1e7 上的等效实色
    fg: '#2a2317',
    fgMuted: '#5f5443',
    outline: '#8a7d66',
    outlineSoft: '#ddd3bf',
    primary: '#8a5a00',
    onPrimary: '#ffffff',
    primaryContainer: '#f7e6c4',
    onPrimaryContainer: '#4d3200',
    up: '#b3231d',
    upContainer: '#fbeae9',
    onUpContainer: '#8c1d18',
    down: '#0e6e44',
    downContainer: '#e2f4ea',
    onDownContainer: '#0b5636',
    flatContainer: '#efe9dc',
    onFlatContainer: '#5f5443',
    // 摘要卡渐变大字两端
    accentIntl: '#ac6d39',
    accentIntlLite: '#b36a09',
    accentAu: '#dd3c7f',
    accentAuLite: '#c44fa4',
    accentBrand: '#997633',
    accentBrandLite: '#917b08',
  },
  dark: {
    bg: '#14110c',
    surface: '#191510',
    glass: '#201c15', // rgb(255 250 240 / 7%) 混在 #14110c 上的等效实色
    fg: '#f0e9dc',
    fgMuted: '#bdb2a0',
    outline: '#9c8f77',
    outlineSoft: '#2e2820',
    primary: '#f0b64a',
    onPrimary: '#2a1d00',
    primaryContainer: '#3d2c0c',
    onPrimaryContainer: '#f7dfae',
    up: '#ff8a80',
    upContainer: '#4a1d1a',
    onUpContainer: '#ffd9d5',
    down: '#74dcae',
    downContainer: '#0e3d28',
    onDownContainer: '#a9ebcb',
    flatContainer: '#2a251c',
    onFlatContainer: '#bdb2a0',
    accentIntl: '#ac6d39',
    accentIntlLite: '#b36a09',
    accentAu: '#dd3c7f',
    accentAuLite: '#c44fa4',
    accentBrand: '#997633',
    accentBrandLite: '#917b08',
  },
};

/** 9 条关键序列色（与 assets/chart.js 的 KEY_COLORS 一致） */
const KEY_SERIES = {
  '序列 intl.spot': '#ac6d39',
  '序列 intl.comex': '#1385ae',
  '序列 cn.au9999': '#dd3c7f',
  '序列 cn.td': '#478b3c',
  '序列 cn.shfeAu': '#8c63e3',
  '序列 cn.au9995': '#ed2e0c',
  '序列 brand.zdf': '#3a887e',
  '序列 brand.lfx': '#997633',
  '序列 brand.zss': '#437cd0',
};

/** 12 色品牌板（与 assets/chart.js 的 BRAND_PALETTE 一致） */
const BRAND_PALETTE = [
  '#b26a1f',
  '#3d858f',
  '#e61e96',
  '#298e10',
  '#9e5ae2',
  '#da4a2b',
  '#078d65',
  '#93791a',
  '#4775eb',
  '#c920f3',
  '#198f2c',
  '#6d850f',
];

/** 相对亮度 */
function luminance(hex) {
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16) / 255);
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function ratio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** [说明, 前景键, 背景键, 最低要求] */
const TEXT_PAIRS = [
  ['正文 / glass', 'fg', 'glass', 4.5],
  ['正文 / bg', 'fg', 'bg', 4.5],
  ['次要文本 / glass', 'fgMuted', 'glass', 4.5],
  ['次要文本 / bg', 'fgMuted', 'bg', 4.5],
  ['主色文本 / glass', 'primary', 'glass', 4.5],
  ['选中分段文本 / onPrimary', 'onPrimary', 'primary', 4.5],
  ['选中 chip 文本', 'onPrimaryContainer', 'primaryContainer', 4.5],
  ['涨(up) / glass', 'up', 'glass', 4.5],
  ['涨(up) / upContainer', 'onUpContainer', 'upContainer', 4.5],
  ['跌(down) / glass', 'down', 'glass', 4.5],
  ['跌(down) / downContainer', 'onDownContainer', 'downContainer', 4.5],
  ['持平 / flatContainer', 'onFlatContainer', 'flatContainer', 4.5],
];

/** 价格大字是渐变文字：两端都按大文本（≥3:1）校验 */
const LARGE_PAIRS = [
  ['价格渐变深端 国际', 'accentIntl', 'surface', 3],
  ['价格渐变浅端 国际', 'accentIntlLite', 'surface', 3],
  ['价格渐变深端 Au99.99', 'accentAu', 'surface', 3],
  ['价格渐变浅端 Au99.99', 'accentAuLite', 'surface', 3],
  ['价格渐变深端 品牌', 'accentBrand', 'surface', 3],
  ['价格渐变浅端 品牌', 'accentBrandLite', 'surface', 3],
];

const NON_TEXT_PAIRS = [
  ['描边 outline / glass', 'outline', 'glass', 3],
  ['涨色线条 / glass', 'up', 'glass', 3],
  ['跌色线条 / glass', 'down', 'glass', 3],
];

/** 序列色（图表线与图例）：与背景 ≥3:1 */
function seriesPairs() {
  const pairs = [];
  for (const [label, hex] of Object.entries(KEY_SERIES)) {
    pairs.push([`${label} / glass`, hex, 'glass', 3]);
  }
  BRAND_PALETTE.forEach((hex, i) => {
    pairs.push([`品牌板 ${i + 1} / glass`, hex, 'glass', 3]);
  });
  return pairs;
}

/** 全部配对（导出给测试用）。 */
export const PAIRS = {
  text: TEXT_PAIRS,
  large: LARGE_PAIRS,
  nonText: [...NON_TEXT_PAIRS, ...seriesPairs()],
};

function pairsFor(mode) {
  return [...TEXT_PAIRS, ...LARGE_PAIRS, ...NON_TEXT_PAIRS, ...seriesPairs()];
}

export function contrastFailures() {
  let count = 0;
  for (const [, token] of Object.entries(TOKENS)) {
    for (const [, fgKey, bgKey, min] of pairsFor()) {
      const fg = fgKey.startsWith('#') ? fgKey : token[fgKey];
      const bg = bgKey.startsWith('#') ? bgKey : token[bgKey];
      if (ratio(fg, bg) < min) count += 1;
    }
  }
  return count;
}

function main() {
  let failures = 0;
  for (const [mode, token] of Object.entries(TOKENS)) {
    console.log(`\n===== ${mode} =====`);
    for (const [label, fgKey, bgKey, min] of pairsFor(mode)) {
      const fg = fgKey.startsWith('#') ? fgKey : token[fgKey];
      const bg = bgKey.startsWith('#') ? bgKey : token[bgKey];
      const value = ratio(fg, bg);
      const ok = value >= min;
      if (!ok) failures += 1;
      console.log(
        `${ok ? '✔' : '✖'} ${label.padEnd(30)} ${fg} on ${bg}  ${value.toFixed(2)}:1 (需 ≥${min})`,
      );
    }
  }
  console.log(`\n${failures === 0 ? '✅ 全部配对达标' : `❌ ${failures} 个配对不达标`}`);
  process.exit(failures === 0 ? 0 : 1);
}

export { TOKENS };

const isDirectRun = process.argv[1] && process.argv[1].includes('check-contrast');
if (isDirectRun) main();
