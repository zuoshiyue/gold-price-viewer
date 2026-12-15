#!/usr/bin/env node
/**
 * 金价看板设计 token 对比度校验（家规 House Style v1）。
 *
 * 文本配对 ≥4.5:1，大文本（价格数字）≥3:1，非文本/图形（描边、序列色）≥3:1，
 * 浅色与深色两套主题都必须达标。
 * 用法：node tools/check-contrast.mjs
 */

/** 设计 token：必须与 assets/styles.css 里的取值保持一致（家规 House Style v1）。
 *  外壳（底/面板/文字/描边/强调）用家规配色；涨跌红绿与口径身份色保留本仓库身份色。 */
const TOKENS = {
  light: {
    bg: '#f4f6fb',
    surface: '#ffffff',
    glass: '#ffffff', // 卡片等效实色（玻璃面板叠在浅底上的近似值）
    surfaceSunken: '#eef1f8',
    fg: '#101828',
    fgMuted: '#5a6478',
    outline: '#5a6478', // 可交互描边（--outline-strong = --dim）
    outlineSoft: '#eef1f8',
    primary: '#4b56c9', // --accent-text：作文字用的强调色
    onPrimary: '#ffffff',
    primaryContainer: '#eef0fe', // rgba(124,140,255,.14) 叠在白底上的等效实色
    onPrimaryContainer: '#3d47a8',
    up: '#b3261e',
    upContainer: '#fbe9e7',
    onUpContainer: '#8c1d18',
    down: '#0c7350',
    downContainer: '#e2f3ec',
    onDownContainer: '#0a5a3e',
    flatContainer: '#ece7db',
    onFlatContainer: '#5d5648',
    // 口径身份色（摘要卡价格数字）
    accentIntl: '#a8641a',
    accentAu: '#27608f',
    accentBrand: '#71489b',
  },
  dark: {
    bg: '#07090f',
    surface: '#12141a',
    glass: '#12141a',
    surfaceSunken: '#0b0f1a',
    fg: '#e9edf7',
    fgMuted: '#9aa5bb',
    outline: '#9aa5bb', // 可交互描边（--outline-strong = --dim）
    outlineSoft: '#161a24',
    primary: '#a9b5ff', // --accent-text
    onPrimary: '#0b1020',
    primaryContainer: '#252a43', // rgba(124,140,255,.18) 叠在深底上的等效实色
    onPrimaryContainer: '#a9b5ff',
    up: '#ff9086',
    upContainer: '#46201c',
    onUpContainer: '#ffd7d2',
    down: '#5fd3a4',
    downContainer: '#0f3a2a',
    onDownContainer: '#a9ebd1',
    flatContainer: '#2b2620',
    onFlatContainer: '#b5ac9c',
    accentIntl: '#dfa257',
    accentAu: '#7bb2e8',
    accentBrand: '#c09ae2',
  },
};

/** 9 条关键序列色（与 assets/chart.js 的 KEY_COLORS 一致） */
const KEY_SERIES = {
  '序列 intl.spot': '#a8641a',
  '序列 intl.comex': '#1c6f92',
  '序列 cn.au9999': '#c2407a',
  '序列 cn.td': '#3f7d34',
  '序列 cn.shfeAu': '#7d5ac4',
  '序列 cn.au9995': '#c03a1c',
  '序列 brand.zdf': '#1c7568',
  '序列 brand.lfx': '#8a6209',
  '序列 brand.zss': '#3b6cb8',
};

/** 12 色品牌板（与 assets/chart.js 的 BRAND_PALETTE 一致） */
const BRAND_PALETTE = [
  '#a0522d',
  '#2f7d8c',
  '#b14d84',
  '#4a7c2e',
  '#8a5fc8',
  '#c1552a',
  '#0f7a70',
  '#8a6d1f',
  '#4169b0',
  '#b83f8e',
  '#2f7d3a',
  '#6d7a12',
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

/** 价格大字是大文本：按大文本（≥3:1）校验 */
const LARGE_PAIRS = [
  ['价格强调色 国际', 'accentIntl', 'surface', 3],
  ['价格强调色 Au99.99', 'accentAu', 'surface', 3],
  ['价格强调色 品牌', 'accentBrand', 'surface', 3],
];

const NON_TEXT_PAIRS = [
  ['描边 outline / glass', 'outline', 'glass', 3],
  ['涨色线条 / glass', 'up', 'glass', 3],
  ['跌色线条 / glass', 'down', 'glass', 3],
  ['溢价数据条 / sunken', 'primary', 'surfaceSunken', 3],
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
