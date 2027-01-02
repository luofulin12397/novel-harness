import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initBookWorkspace, sha256String } from '../../dist/index.js';
import { startStudioServer } from '../../dist/studio/server.js';
import { saveDraft } from '../../dist/studio/drafts.js';
import { generateCandidate, reviewPreview } from '../../dist/studio/review.js';
import { reviewChapter } from '../../dist/domain/review.js';
import { stageSubmit } from '../../dist/domain/staging.js';

// 只在新建的演示目录写入测试基线，绝不读取或修改已有书稿。
const handoff = process.argv.includes('--prepare-handoff');
const demo = handoff || process.argv.includes('--prepare-demo');
const root = await mkdtemp(join(demo ? resolve('.scratch/studio-release') : tmpdir(),'review-'));
const chapterId = 'ch-001';
const original = '# 第一章　末班车\n\n夜里十一点四十，最后一辆公交车开进站台。\n\n售票员从座椅底下捡起一封信。\n\n信封上写着她明天才会搬去的地址。\n' +
  (demo ? '' : '海风🌊  \r\n'.repeat(8192));
const text = original.replace('从座椅底下捡起一封信','弯腰，从最后一排座椅底下抽出一封还带着体温的信');
const baselineHash = sha256String(original);
await initBookWorkspace({bookRoot:root,title:handoff ? '末班车 · 手动交接' : '末班车 · 审阅演示'});
const chapter = join(root,'chapters/ch-001.md');
await writeFile(chapter,original);
await mkdir(join(root,'.novel/baselines/ch-001'),{recursive:true});
await writeFile(join(root,'.novel/baselines/ch-001',baselineHash+'.md'),original);
const gate = {targetId:chapterId,targetType:'chapter',status:'draft',retryCount:0,
  updatedAt:new Date().toISOString(),committedDeltaHash:'demo-only',sourceHashes:{'chapters/ch-001.md':baselineHash}};
await writeFile(join(root,'.novel/gates.json'),JSON.stringify({gates:{[chapterId]:gate},baselines:{[chapterId]:{hash:baselineHash}}}));
async function addGrant(url) {
  const snap = await (await fetch(url+'/api/snapshot')).json();
  const result = await fetch(url+'/api/notes',{method:'POST',
    headers:{'Content-Type':'application/json','X-Novel-Workspace':snap.workspaceId,'X-Novel-Studio':'1'},
    body:JSON.stringify({chapterId,quote:'售票员从座椅底下捡起一封信。',note:'加一个触觉细节，暗示寄信人刚离开。保留第三人称。',authorize:true})});
  assert.equal(result.status,201);
}
if (handoff) {
  const sample = await startStudioServer({host:'127.0.0.1',port:0,bookRoot:root});
  try { await addGrant(sample.url); } finally { await sample.close(); }
  console.log(root);
} else {
await saveDraft(root,{chapterId,baselineHash,text,previousDraftHash:null});
const {proposal} = await reviewPreview(root,chapterId);
await generateCandidate(root,proposal.version);
if (demo) {
  console.log(root);
} else {
  await exerciseReview();
}
}
async function exerciseReview() {
await reviewChapter(root,'record',{chapter:chapterId,dimension:'reader',severity:'warning',
  quote:'一封还带着体温的信',message:'这个触感让人怀疑寄信人还在车上。核对后文有没有接住这个疑问。'});
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const studio = await startStudioServer({host:'127.0.0.1',port:0,bookRoot:root});
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
try {
  const page = await browser.newPage({viewport:{width:1366,height:850}});
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(studio.url+'/studio/');
  const open = async () => {
    await page.waitForSelector('#review:enabled');
    const t = performance.now();
    await page.click('#review');
    await page.waitForSelector('#acceptReview');
    console.log('review bytes',Buffer.byteLength(original),'open ms',Math.round(performance.now()-t));
  };
  const click = async (id,yes) => {
    page.once('dialog',d=>yes ? d.accept() : d.dismiss());
    await page.click(id);
  };
  await open();
  assert.match(await page.innerText('#reviewEvidence'),/寄信人还在车上/);
  assert.equal(await page.textContent('#reviewEvidence blockquote'),'一封还带着体温的信');
  assert.match(await page.innerText('#reviewBody'),/体温/);
  assert(await page.locator('#reviewBody > details summary').evaluate(node=>{
    const style=getComputedStyle(node);
    return style.color !== style.backgroundColor;
  }));
  await page.click('#reviewBody > details summary');
  await page.waitForSelector('#reviewBody > details pre');
  assert.equal(await page.locator('#reviewBody > details pre').last().textContent(),text);
  await page.click('#reviewBody > details summary');
  if (process.env.SCREEN_DIR) await page.screenshot({path:join(process.env.SCREEN_DIR,'review.png')});
  await page.click('#keepReview');
  await open();
  await click('#rejectReview',false);
  assert.equal((await reviewPreview(root,chapterId)).candidate.choice,null);
  await click('#acceptReview',true);
  await page.getByText('已选定送审',{exact:true}).waitFor();
  assert.match(await page.innerText('#reviewProgress'),/等待归档员暂存[\s\S]+选版编号 [\da-f-]{36}/);
  await page.reload();
  await open();
  assert(await page.isDisabled('#acceptReview'));
  const choiceId = (await reviewPreview(root,chapterId)).candidate.choice.id;
  const deltaFilePath = join(root,'delta.json');
  await writeFile(deltaFilePath,JSON.stringify({chapterId,sceneDeltas:[{
    sceneId:'s1',storyTime:{era:'now',day:1,slot:1,orderKey:'t1'},
    mutations:[{type:'world.fact',key:'letter',value:true,evidenceQuote:'一封还带着体温的信'}],
  }]}));
  const staged = await stageSubmit({bookRoot:root,chapterId,choiceId,deltaFilePath});
  await page.reload();
  await open();
  const progress = await page.innerText('#reviewProgress');
  assert(progress.includes(staged.submission.id) && progress.includes(choiceId) && progress.includes('已暂存'));
  assert.match(progress,/等待审稿回执 · 读者体验、一致性/);
  const expectedContentHash = (await reviewPreview(root,chapterId)).candidate.version.candidateHash;
  for (const role of ['reader','consistency']) {
    await reviewChapter(root,'acknowledge',{chapter:chapterId,role,sessionId:role+'-session',
      expectedContentHash,expectedSubmissionId:staged.submission.id});
    await page.reload();
    await open();
    const state = await page.innerText('#reviewProgress');
    assert.match(state,role === 'reader' ? /等待审稿回执 · 一致性/ : /两份审稿回执已齐/);
    assert(!state.includes('-session'));
  }
  assert.equal(await readFile(chapter,'utf8'),original);
  await click('#rejectReview',true);
  await page.getByText('授权生成候选',{exact:true}).waitFor();
  await click('#acceptReview',true);
  await page.waitForSelector('#rejectReview');
  assert(await page.isEnabled('#acceptReview'));
  await page.setViewportSize({width:375,height:812});
  if (process.env.SCREEN_DIR) await page.screenshot({path:join(process.env.SCREEN_DIR,'review-mobile.png')});
  assert(await page.evaluate(()=>['.toolbar','#reviewDialog'].every(s=>{
    const node=document.querySelector(s);return node.scrollWidth<=node.clientWidth;
  })));
  await page.setViewportSize({width:1366,height:850});
  await click('#rejectReview',true);
  await page.getByText('授权生成候选',{exact:true}).waitFor();
  await page.click('#keepReview');
  await addGrant(studio.url);
  async function reopen() {
    await page.reload();
    await page.click('#tasks');
    await page.click('#handoff:enabled');
    await page.waitForSelector('#copyHandoff:enabled');
    return page.inputValue('#handoffPrompt');
  }
  const prompt = await reopen();
  assert(!prompt.includes('明天才会搬去'));
  assert.equal(await reopen(),prompt);
  const taskId = prompt.match(/"taskId":"([a-f0-9]{64})"/)[1];
  const replacement = '售票员俯身捡起座椅下的信，信封边缘还留着一点掌心的潮气。';
  await page.fill('#handoffReply',JSON.stringify({taskId:'wrong',text:replacement}));
  assert(await page.isDisabled('#importHandoff'));
  await page.fill('#handoffReply',JSON.stringify({taskId,text:replacement}));
  await page.waitForSelector('#importHandoff:enabled');
  if (process.env.SCREEN_DIR) await page.screenshot({path:join(process.env.SCREEN_DIR,'handoff.png')});
  await click('#importHandoff',false);
  assert.equal((await reviewPreview(root,chapterId)).candidate,null);
  await click('#importHandoff',true);
  await page.getByText('候选已生成。',{exact:false}).waitFor();
  await page.reload();
  await open();
  assert((await page.innerText('#reviewBody')).includes(replacement));
  console.log('OK manual handoff, reload, mismatch, cancel, import, review');
  assert.equal(await readFile(chapter,'utf8'),original);
  assert.deepEqual(errors,[]);
  console.log('OK keep, cancel, select, reload, reject, reauthorize, mobile');
} finally {
  await browser.close();
  await studio.close();
  await rm(root,{recursive:true,force:true});
}
}
