import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudioServer } from '../../dist/studio/server.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const root = await mkdtemp(join(tmpdir(),'novel-operations-'));
await cp('examples/demo-book',root,{recursive:true});
const chapter = join(root,'chapters/ch-001.md');
const original = await readFile(chapter,'utf8');
const studio = await startStudioServer({host:'127.0.0.1',port:0,bookRoot:root});
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
try {
  const snap = await (await fetch(studio.url+'/api/snapshot')).json();
  const {id:chapterId,baselineHash} = snap.chapters[0];
  const api = async (route,input) => {
    const res = await fetch(studio.url+'/api/'+route,{
      method: input ? 'POST':'GET',body:input && JSON.stringify(input),
      headers:{'Content-Type':'application/json','X-Novel-Workspace':snap.workspaceId,'X-Novel-Studio':'1'}
    });
    assert.equal(res.status,route === 'notes' ? 201 : 200);
    return res.json();
  };
  await api('notes',{chapterId,note:'核对末段的时间线'});
  const save = (text,previousDraftHash) => api('drafts',{chapterId,baselineHash,text,previousDraftHash});
  const first = await save(original+'\n在码头等船。🐋',null);
  const second = await save(original+'\n在车站等人。🐋',first.draftHash);
  const draft = () => api('drafts?chapterId='+chapterId);
  console.log('backup bytes',(await stat(join(root,'.novel/studio/draft-history',chapterId,first.draftHash+'.json'))).size);
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(8000);
  const shot = async name => {
    if (process.env.SCREEN_DIR) await page.screenshot({path:join(process.env.SCREEN_DIR,name+'.png')});
  };
  await page.goto(studio.url+'/studio/');
  await page.waitForSelector('#versions:enabled');
  let time = performance.now();
  await page.click('#versions');
  await page.waitForSelector('#restore:enabled');
  console.log('preview ms',Math.round(performance.now()-time));
  assert.equal(await page.textContent('#afterText'),first.text);
  assert.match(await page.textContent('#impact'),/待分析/);
  await shot('history');
  page.once('dialog',d=>d.dismiss());
  await page.click('#restore');
  assert.equal((await draft()).text,second.text);
  page.once('dialog',d=>d.accept());
  time = performance.now();
  await page.click('#restore');
  await page.getByText('已恢复。',{exact:false}).waitFor();
  console.log('restore ms',Math.round(performance.now()-time));
  await page.click('#historyClose');
  assert.equal((await draft()).text,first.text);
  await page.click('#tasks');
  await page.selectOption('[aria-label="模拟场景"]','lost-receipt');
  await page.waitForSelector('#simulate:enabled');
  time = performance.now();
  await page.locator('#simulate').evaluate(b=>{ b.click(); b.click(); });
  await page.waitForSelector('#taskList strong');
  assert.equal(await page.textContent('#taskList strong'),'待核对');
  console.log('dispatch ms',Math.round(performance.now()-time));
  time = performance.now();
  await page.reload();
  await page.click('#tasks');
  await page.getByRole('button',{name:'核对状态'}).waitFor();
  console.log('reconnect ms',Math.round(performance.now()-time));
  await shot('tasks');
  assert.equal((await api('tasks')).length,1);
  await page.getByRole('button',{name:'核对状态'}).click();
  await page.getByRole('button',{name:'取消模拟'}).click();
  await page.getByText('已取消',{exact:true}).waitFor();
  await page.setViewportSize({width:375,height:780});
  await page.click('#versions');
  await page.waitForSelector('#restore:enabled');
  await shot('history-mobile');
  assert(await page.evaluate(()=>['.toolbar','#historyDialog'].every(s=>{
    const node=document.querySelector(s);return node.scrollWidth<=node.clientWidth;
  })));
  assert.equal(await readFile(chapter,'utf8'),original);
  assert.deepEqual(errors,[]);
  console.log('OK restore, cancellation, duplicate dispatch, lost receipt, reconnect, mobile');
} finally {
  await browser.close();
  await studio.close();
  await rm(root,{recursive:true,force:true});
}
