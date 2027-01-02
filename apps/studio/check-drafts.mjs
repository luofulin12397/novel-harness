import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudioServer } from '../../dist/studio/server.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const root = await mkdtemp(join(tmpdir(),'novel-draft-'));
await cp('examples/demo-book',root,{recursive:true});
const chapter = join(root,'chapters/ch-001.md');
const original = '\uFEFF---\r\nid: ch-001\r\ntitle: 试读\r\n---\r\n重复🐋\r\n\r\n重复🐋\n尾行  ';
await writeFile(chapter,original);
const studio = await startStudioServer({host:'127.0.0.1',port:0,bookRoot:root});
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
const errors = [];
try {
  await checkComposition();
  const open = async () => {
    const p = await browser.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(studio.url+'/studio/');
    await p.waitForSelector('#prose p');
    return p;
  };
  const [a,b] = await Promise.all([open(),open()]);
  const edit = async (p) => {
    await p.click('#edit');
    await p.waitForSelector('#draftText:enabled');
    return p.locator('#draftText');
  };
  const left = await edit(a);
  await edit(b);
  assert.equal(await left.inputValue(),'重复🐋\n\n重复🐋\n尾行  ');
  await left.press('Control+End');
  await a.keyboard.insertText('新稿👩🏽‍🚀');
  await b.fill('#draftText','另一窗口的稿件');
  const t = performance.now();
  await a.click('#saveDraft');
  await a.getByText('工作稿已保存',{exact:false}).waitFor();
  console.log('save ms',Math.round(performance.now()-t));
  await b.click('#saveDraft');
  await b.waitForSelector('#comparison:not([hidden])');
  assert.equal(await b.inputValue('#draftText'),'另一窗口的稿件');
  assert.equal(await b.inputValue('#otherText'),await left.inputValue());
  if (process.env.SCREEN_DIR) await b.screenshot({path:join(process.env.SCREEN_DIR,'conflict.png')});
  const stored = await (await fetch(studio.url+'/api/drafts?chapterId=ch-001')).json();
  assert.equal(stored.text,original+'新稿👩🏽‍🚀');
  assert.equal(await readFile(chapter,'utf8'),original);
  assert(!(await (await fetch(studio.url+'/api/export?format=md')).text()).includes('新稿'));
  const start = performance.now();
  await a.reload();
  assert.equal(await (await edit(a)).inputValue(),await b.inputValue('#otherText'));
  console.log('reload and open ms',Math.round(performance.now()-start));
  await a.click('#exitDraft');
  await a.locator('#prose p').nth(1).evaluate(p=>{
    const r = new Range();r.setStart(p.firstChild,0);r.setEnd(p.firstChild,4);
    const s = getSelection();s.removeAllRanges();s.addRange(r);
  });
  await a.waitForSelector('#annotate.ready');
  await a.click('#annotate');
  assert.equal(await a.textContent('#excerpt'),'重复🐋');
  assert(!await a.isChecked('#authorize'));
  assert(!await a.isVisible('#permission'));
  await a.fill('#noteText','第二处');
  const noteStart = performance.now();
  await a.click('#saveNote');
  await a.getByText('第二处',{exact:true}).waitFor();
  await a.getByText('定位原文').click();
  assert.equal(await a.evaluate(()=>getSelection().anchorNode.parentElement === document.querySelectorAll('#prose p')[1]),true);
  console.log('post and locate ms',Math.round(performance.now()-noteStart));
  await edit(a);
  await a.fill('#draftText','未保存的另一版');
  await writeFile(chapter,original+'外部更新');
  await a.click('#saveDraft');
  await a.waitForSelector('#comparison:not([hidden])');
  assert((await a.inputValue('#otherText')).endsWith('外部更新'));
  assert.equal(await a.inputValue('#draftText'),'未保存的另一版');
  const fresh = await open();
  await fresh.setViewportSize({width:375,height:812});
  const freshBox = await edit(fresh);
  await fresh.waitForSelector('#restartDraft:enabled');
  assert(await fresh.locator('#editor').evaluate(node=>node.scrollWidth<=node.clientWidth));
  if (process.env.SCREEN_DIR) await fresh.screenshot({path:join(process.env.SCREEN_DIR,'restart.png')});
  const stale = await open();
  const staleBox = await edit(stale);
  await stale.waitForSelector('#restartDraft:enabled');
  await staleBox.press('Control+End');
  await stale.keyboard.insertText('未保存');
  assert(await stale.isDisabled('#restartDraft'));
  await stale.keyboard.press('Control+z');
  await stale.waitForSelector('#restartDraft:enabled');
  fresh.once('dialog',d=>d.dismiss());
  await fresh.click('#restartDraft');
  assert((await freshBox.inputValue()).endsWith('新稿👩🏽‍🚀'));
  fresh.once('dialog',d=>d.accept());
  await fresh.click('#restartDraft');
  await fresh.waitForFunction(()=>document.querySelector('#draftText').value.endsWith('外部更新'));
  await freshBox.press('Control+End');
  await fresh.keyboard.insertText('继续');
  await fresh.click('#saveDraft');
  await fresh.getByText('工作稿已保存',{exact:false}).waitFor();
  const resumed = await (await fetch(studio.url+'/api/drafts?chapterId=ch-001')).json();
  assert.equal(resumed.text,original+'外部更新继续');
  stale.once('dialog',d=>d.accept());
  await stale.click('#restartDraft');
  await stale.waitForSelector('#restartDraft',{state:'hidden'});
  assert((await staleBox.inputValue()).endsWith('新稿👩🏽‍🚀'));
  assert.deepEqual(await (await fetch(studio.url+'/api/drafts?chapterId=ch-001')).json(),resumed);
  assert.equal(await a.inputValue('#draftText'),'未保存的另一版');
  await fresh.click('#exitDraft');
  await fresh.click('#versions');
  await fresh.locator('#versionsList button').filter({hasText:stored.draftHash.slice(0,8)}).click();
  await fresh.waitForFunction(()=>document.querySelector('#afterText').textContent.endsWith('新稿👩🏽‍🚀'));
  assert(await fresh.isDisabled('#restore'));
  assert.equal(await readFile(chapter,'utf8'),original+'外部更新');
  assert.deepEqual(errors,[]);
  console.log('OK independent drafts, exact UTF-8, two windows, reload, selection, stale original');
} finally {
  await browser.close();
  await studio.close();
}

// 真实工作稿页面，CDP 驱动 Chromium 合成事件。此检查不代表系统输入法通过。
async function checkComposition() {
  const book = await mkdtemp(join(tmpdir(),'novel-ime-'));
  await cp('examples/demo-book',book,{recursive:true});
  const file = join(book,'chapters/ch-001.md');
  await writeFile(file,original);
  const server = await startStudioServer({host:'127.0.0.1',port:0,bookRoot:book});
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  try {
    await page.goto(server.url+'/studio/');
    await page.click('#edit');
    const box = page.locator('#draftText:enabled');
    const ime = await page.context().newCDPSession(page);
    const select = (a,b=a) => box.evaluate((el,[i,j])=>{
      el.focus();
      el.setSelectionRange(i,j);
    },[a,b]);
    const compose = async (steps,word)=>{
      for (const text of steps) {
        await ime.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
        assert(await page.isDisabled('#saveDraft'));
      }
      await ime.send('Input.insertText',{text:word});
    };
    const save = async expected=>{
      const [res] = await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/api/drafts') && r.request().method()==='POST'),
        page.click('#saveDraft'),
      ]);
      assert(res.ok());
      assert.equal((await res.json()).text,expected);
      await page.getByText('工作稿已保存',{exact:false}).waitFor();
      const stored = await (await fetch(server.url+'/api/drafts?chapterId=ch-001')).json();
      assert.equal(stored.text,expected);
      assert.equal(await readFile(file,'utf8'),original);
    };

    await select(0);
    await compose(['j','jia'],'甲');
    const first = await box.inputValue();
    const before = original.replace('重复','甲重复');
    await select(first.lastIndexOf('重复'),first.indexOf('尾行')+1);
    await compose(['zh','zhong','zhongwen'],'中文');
    assert.equal(await box.inputValue(),'甲重复🐋\n\n中文行  ');
    await box.press('Control+z');
    assert.equal(await box.inputValue(),first);
    await save(before);
    await box.press('Control+y');
    assert.equal(await box.inputValue(),'甲重复🐋\n\n中文行  ');
    await save(before.replace('重复🐋\n尾','中文'));
    await box.press('Control+z');
    assert.equal(await box.inputValue(),first);
    await select(first.length);
    await compose(['h','hai'],'海');
    await save(before+'海');
    await page.reload();
    await page.click('#edit');
    assert.equal(await box.inputValue(),first+'海');
    console.log('OK Chromium composition, partial undo, redo, branch and byte-exact saves');
  } finally {
    await page.close();
    await server.close();
  }
}
