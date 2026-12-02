import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CSS = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('根声明 color-scheme: light dark（唯一基准，不得写死 light 或 dark）', () => {
  // :root 块里第一个 color-scheme 必须是 light dark（后面可以跟 :has() 嵌套映射）
  const rootBlock = CSS.slice(CSS.indexOf(':root {'));
  const first = rootBlock.match(/color-scheme:\s*([^;]+);/);
  assert.ok(first, ':root 里应有 color-scheme 声明');
  assert.equal(first[1].trim(), 'light dark');
});

test('深浅色映射对称：dark 与 light 两条都要有', () => {
  assert.match(CSS, /:has\(> head > meta\[name=['"]color-scheme['"]\]\[content=['"]dark['"]\]\)\s*\{\s*color-scheme:\s*dark/);
  assert.match(CSS, /:has\(> head > meta\[name=['"]color-scheme['"]\]\[content=['"]light['"]\]\)\s*\{\s*color-scheme:\s*light/);
});

test('不用 overflow-x 截断横向滚动', () => {
  assert.doesNotMatch(CSS, /overflow-x\s*:\s*(hidden|clip)/);
});

test('触摸目标：24px 基准 + 粗指针提升到 44px', () => {
  assert.match(CSS, /--target-size:\s*24px/);
  assert.match(CSS, /@media\s*\(pointer:\s*coarse\)/);
  assert.match(CSS, /--target-size:\s*44px/);
});

test('用容器查询做窄屏适配（不是视口媒体查询）', () => {
  assert.match(CSS, /@container\s*\(/);
  assert.match(CSS, /container-type:\s*inline-size/);
});

test('标题 balance、正文 pretty', () => {
  assert.match(CSS, /text-wrap:\s*balance/);
  assert.match(CSS, /text-wrap:\s*pretty/);
});

test('渐变文字用 background-image 长属性 + background-clip + transparent，且不用 background 简写', () => {
  assert.match(CSS, /background-image:\s*linear-gradient\(/);
  assert.match(CSS, /background-clip:\s*text/);
  assert.match(CSS, /-webkit-background-clip:\s*text/);
  assert.doesNotMatch(CSS, /background:\s*linear-gradient\([^)]*\)[\s\S]{0,120}?background-clip:\s*text/);
});

test('涨跌徽标用 contrast-color() 且有实色回退', () => {
  assert.match(CSS, /contrast-color\(/);
  assert.match(CSS, /@supports not \(color: contrast-color\(/);
});

test('页面骨架包含全部 DOM 契约 id', () => {
  const ids = [
    'meta-bar', 'meta-fetched', 'meta-latest', 'refresh-btn', 'theme-toggle',
    'card-intl', 'card-au9999', 'card-brand-range',
    'intl-price', 'intl-meta', 'intl-sub', 'au-price', 'au-meta',
    'brand-range-value', 'brand-range-meta',
    'brand-search', 'brand-table', 'brand-tbody', 'brand-table-note',
    'range-tabs', 'series-chips', 'brand-chips',
    'chart-intl', 'chart-domestic', 'chart-intl-legend', 'chart-domestic-legend',
    'chart-intl-cursor', 'chart-intl-tooltip', 'chart-intl-empty',
    'chart-domestic-cursor', 'chart-domestic-tooltip', 'chart-domestic-empty',
    'status-live',
  ];
  for (const id of ids) {
    assert.ok(HTML.includes(`id="${id}"`), `index.html 缺 #${id}`);
  }
});

test('区间四档齐全', () => {
  for (const value of ['week', 'month', 'year', 'year3']) {
    assert.match(HTML, new RegExp(`name="range" value="${value}"`));
  }
});

test('主题防闪烁：meta 后紧跟内联非 module 脚本', () => {
  const metaIndex = HTML.indexOf('<meta name="color-scheme"');
  const scriptIndex = HTML.indexOf('<script>', metaIndex);
  assert.ok(scriptIndex > metaIndex, 'meta 之后应有内联脚本');
  const between = HTML.slice(metaIndex, scriptIndex);
  assert.ok(!between.includes('type="module"'), '防闪烁脚本不能是 module');
  assert.ok(!between.includes('defer'), '防闪烁脚本不能是 defer');
});

test('静态资源引用都带版本参数，且 app.js 是 module', () => {
  assert.match(HTML, /href="\.\/assets\/styles\.css\?v=[\d.]+"/);
  assert.match(HTML, /src="\.\/assets\/app\.js\?v=[\d.]+"/);
  assert.match(HTML, /<script type="module" src="\.\/assets\/app\.js\?v=[\d.]+"><\/script>/);
});

test('版本参数在 html 与模块间一致', () => {
  const htmlVersion = HTML.match(/assets\/app\.js\?v=(\d+)/)[1];
  const appFile = new URL('../assets/app.js', import.meta.url);
  let appVersion = null;
  try {
    appVersion = readFileSync(appFile, 'utf8').match(/logic\.js\?v=(\d+)/)?.[1] ?? null;
  } catch {
    appVersion = null;
  }
  if (appVersion !== null) {
    assert.equal(appVersion, htmlVersion, '模块里的版本参数与 html 不一致');
  }
});
