import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const box = page.locator('textarea');
const state = () => page.evaluate(() => lab.state());
const select = (a, b = a) => box.evaluate((element, [a, b]) => { element.focus(); element.setSelectionRange(a, b); }, [a, b]);
const buffer = value => Buffer.from(value.bytes);
const report = { browser: browser.version(), node: process.version, checks: [], timings: [] };
try {
  await page.goto(new URL('./public/lab/index.html', import.meta.url).href);
  const initial = await state();
  const original = buffer(initial);
  assert.equal(original.toString('utf8'), '\uFEFF# 合成样本\r\n雾还没散。  \n**灯塔**与鲸🐋。\r\n组合：👩🏽‍🚀、e\u0301。\r雾还没散。\n末行  ');
  await select(0);
  assert.deepEqual(buffer(await state()), original);
  report.checks.push('BOM、混合换行、尾空格、强调、复合 Emoji：无编辑字节一致');

  await page.click('#second');
  await page.click('#mark');
  const marked = await state();
  assert.equal(marked.anchor.start, initial.view.lastIndexOf('雾还没散。'));
  await select(0);
  await page.keyboard.insertText('前🐋');
  let changed = await state();
  assert.deepEqual(buffer(changed), Buffer.concat([original.subarray(0, 3), Buffer.from('前🐋'), original.subarray(3)]));
  assert.equal(changed.anchor.start, marked.anchor.start + '前🐋'.length);
  assert.equal(changed.view.slice(changed.anchor.start, changed.anchor.end), marked.anchor.quote);
  await select(changed.anchor.start, changed.anchor.end);
  await page.keyboard.insertText('潮声');
  const replacedSecond = Buffer.from(changed.bytes).toString('utf8');
  const expectedSecond = replacedSecond.lastIndexOf('雾还没散。');
  assert.deepEqual(buffer(await state()), Buffer.from(replacedSecond.slice(0, expectedSecond) + '潮声' + replacedSecond.slice(expectedSecond + '雾还没散。'.length)));
  assert.equal((await state()).anchor.invalid, true);
  await page.keyboard.press('Control+z');
  assert.deepEqual(buffer(await state()), buffer(changed));
  assert.equal((await state()).anchor.invalid, undefined);
  await page.keyboard.press('Control+z');
  assert.deepEqual(buffer(await state()), original);
  await page.keyboard.press('Control+y');
  assert.deepEqual(buffer(await state()), buffer(changed));
  report.checks.push('第二处重复句批注、前插偏移、交叠失效、撤销/重做恢复');

  await page.click('#reset');
  const emoji = initial.view.indexOf('👩🏽‍🚀');
  await select(emoji + 2, emoji + 4);
  await page.keyboard.insertText('甲');
  assert.deepEqual(buffer(await state()), original);
  assert.match(await page.locator('#status').innerText(), /完整选择字符|无法确认本次编辑区间/);
  await select(emoji, emoji + '👩🏽‍🚀'.length);
  await page.keyboard.insertText('乙');
  assert.deepEqual(buffer(await state()), Buffer.from(original.toString().replace('👩🏽‍🚀', '乙')));
  report.checks.push('拒绝拆开复合字素，完整选区替换仅修改目标字节');

  await page.click('#reset');
  const whale = initial.view.indexOf('🐋');
  await select(whale + '🐋'.length);
  await page.keyboard.press('Backspace');
  assert.deepEqual(buffer(await state()), Buffer.from(original.toString().replace('🐋', '')));
  await page.keyboard.press('Control+z');
  assert.deepEqual(buffer(await state()), original);
  await select(0);
  await page.keyboard.type('abc');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  assert.deepEqual(buffer(await state()), original);
  report.checks.push('真实键盘逐字输入、删除整个 Emoji、逐次撤销');

  await page.click('#reset');
  const client = await page.context().newCDPSession(page);
  await select(0);
  await client.send('Input.imeSetComposition', { text: 'zh', selectionStart: 2, selectionEnd: 2 });
  await client.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
  await client.send('Input.insertText', { text: '中文' });
  await page.keyboard.insertText('连续');
  assert.equal((await state()).view.slice(0, 4), '中文连续');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  assert.deepEqual(buffer(await state()), original);
  report.checks.push('Chromium CDP 模拟中文合成连续输入及撤销（非系统真实输入法）');
  
  try {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(async () => navigator.clipboard.writeText('粘贴\n第二行'));
    await select(0);
    await page.keyboard.press('Control+v');
    const pasted = await state();
    assert.deepEqual(buffer(pasted), Buffer.concat([original.subarray(0, 3), Buffer.from('粘贴\r\n第二行'), original.subarray(3)]));
    await page.keyboard.press('Control+z');
    assert.deepEqual(buffer(await state()), original);
    report.checks.push('真实 Chromium 剪贴板粘贴与撤销，保留其余原始字节');
  } catch (error) {
    report.clipboardError = String(error);
    throw error;
  }
  for (let index = 0; index < 3; index++) {
    await page.click('#long');
    const loaded = await state();
    await select(0);
    const wall = performance.now();
    await page.keyboard.insertText('前');
    const latency = performance.now() - wall;
    const updated = await state();
    assert.equal(updated.view, '前' + loaded.view);
    report.timings.push({ bytes: loaded.bytes.length, loadMs: loaded.loadMs, editMs: updated.editMs, inputWallMs: latency });
  }
  assert.deepEqual(errors, []);
} finally {
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
}


