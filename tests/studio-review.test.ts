import { afterEach, beforeEach, expect, it } from 'vitest';
import { cp, mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initBookWorkspace, sha256String } from '../src/index.js';
import { saveDraft } from '../src/studio/drafts.js';
import { reviewChapter } from '../src/domain/review.js';
import { stageSubmit } from '../src/domain/staging.js';
import { startStudioServer, type RunningStudioServer } from '../src/studio/server.js';

let root: string, server: RunningStudioServer, workspace: string;
const chapterId = 'ch-001', original = '风里🐋有一封信。\r\n';
const baselineHash = sha256String(original), text = original.replace('🐋','藏着');
const draftHash = sha256String(text);
const start = () => startStudioServer({bookRoot:root,host:'127.0.0.1',port:0});
const api = (action = '', input?: object, id = workspace) => fetch(server.url+'/api/review'+(action ? '/'+action : '?chapterId='+chapterId),{
  method:input ? 'POST':'GET',body:input && JSON.stringify(input),
  headers:{...(id ? {'X-Novel-Workspace':id} : {}),'X-Novel-Studio':'1','Content-Type':'application/json'},
});
const preview = async () => {
  const response = await api();
  expect(response.status).toBe(200);
  return response.json();
};
const generate = async () => {
  const {proposal} = await preview();
  expect(proposal.edit).toEqual({start:6,end:10,text:'藏着'});
  expect((await api('generate',proposal.version)).status).toBe(200);
  return (await preview()).candidate.version;
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(),'review-studio-'));
  await initBookWorkspace({bookRoot:root,title:'测试'});
  await writeFile(join(root,'chapters/ch-001.md'),original);
  await mkdir(join(root,'.novel/baselines/ch-001'),{recursive:true});
  await writeFile(join(root,'.novel/baselines/ch-001',baselineHash+'.md'),original);
  const gate = {targetId:chapterId,targetType:'chapter',status:'approved',retryCount:0,
    updatedAt:new Date().toISOString(),committedDeltaHash:'delta',sourceHashes:{'chapters/ch-001.md':baselineHash}};
  await writeFile(join(root,'.novel/gates.json'),JSON.stringify({gates:{[chapterId]:gate},baselines:{[chapterId]:{hash:baselineHash}}}));
  await saveDraft(root,{chapterId,baselineHash,text,previousDraftHash:null});
  server = await start();
  workspace = (await (await fetch(server.url+'/api/snapshot')).json()).workspaceId;
});
afterEach(async () => {
  await server.close();
  await rm(root,{recursive:true,force:true});
});
it('keeps current reader evidence separate from old blockers, hides revoked notes and detects unseen feedback',async ()=>{
  const old = await reviewChapter(root,'record',{chapter:chapterId,dimension:'reader',severity:'blocking',
    message:'原稿里的鲸鱼没有来由',quote:'🐋'});
  await reviewChapter(root,'record',{chapter:chapterId,dimension:'reader',severity:'warning',
    message:'不再适用',quote:'🐋'});
  expect((await preview()).evidence.current).toHaveLength(2);
  const version = await generate();
  const fresh = await reviewChapter(root,'record',{chapter:chapterId,dimension:'reader',severity:'warning',
    message:'注意意象变化',quote:'藏着'});
  const data = await preview();
  expect(data.evidence.current).toMatchObject([{message:'注意意象变化',excerpt:'藏着',startLine:1}]);
  expect(data.evidence.previousBlockers).toMatchObject([{excerpt:'🐋'}]);
  expect((await api('select',version)).status).toBe(409);
  for(const finding of [old,fresh]) {
    if(!('id' in finding)) throw Error('finding expected');
    await reviewChapter(root,'revoke',{chapter:chapterId,id:finding.id,reason:'已核对'});
  }
  expect((await preview()).evidence).toMatchObject({current:[],previousBlockers:[]});
});

it('binds the review choice once, survives restart and never approves or publishes',async () => {
  const version = await generate();
  const gates = await readFile(join(root,'.novel/gates.json'));
  expect((await api('select',version,'wrong')).status).toBe(409);
  expect((await api('select',version,'')).status).toBe(403);
  expect((await api('select',{...version,permissionHash:'0'.repeat(64)})).status).toBe(409);
  const choices = await Promise.all([api('select',version),api('select',version)]);
  expect(choices.map(r=>r.status)).toEqual([200,200]);
  const first = await choices[0]!.json();
  expect(first).toMatchObject({version});
  expect(await choices[1]!.json()).toEqual(first);
  await server.close();
  server = await start();
  expect((await preview()).candidate.choice).toEqual(first);
  expect(await readFile(join(root,'.novel/gates.json'))).toEqual(gates);
  expect(await readFile(join(root,'chapters/ch-001.md'),'utf8')).toBe(original);
});
it('rejects staging a selected draft after another window saves a new version',async () => {
  const version = await generate();
  const choice = await (await api('select',version)).json();
  const deltaFilePath = join(root,'delta.json');
  await writeFile(deltaFilePath,JSON.stringify({chapterId,sceneDeltas:[{
    sceneId:'s1',storyTime:{era:'now',day:1,slot:1,orderKey:'t1'},
    mutations:[{type:'world.fact',key:'letter',value:true,evidenceQuote:'藏着'}],
  }]}));
  await saveDraft(root,{chapterId,baselineHash,text:'另一窗口的新版本',previousDraftHash:draftHash});
  await expect(stageSubmit({bookRoot:root,chapterId,choiceId:choice.id,deltaFilePath}))
    .rejects.toMatchObject({code:'CHOICE_STALE'});
  expect((await preview()).submission).toBeNull();
  expect(await readFile(join(root,'chapters/ch-001.md'),'utf8')).toBe(original);
});
it('preserves a new staging file and refuses an obsolete draft preview',async () => {
  const {proposal} = await preview();
  await saveDraft(root,{chapterId,baselineHash,text:'后来的稿子',previousDraftHash:draftHash});
  expect((await api('generate',proposal.version)).status).toBe(409);
  expect((await preview()).candidate).toBeNull();
  await saveDraft(root,{chapterId,baselineHash,text,previousDraftHash:sha256String('后来的稿子')});
  const version = await generate();
  const staging = join(root,'.novel/staging');
  await mkdir(staging,{recursive:true});
  const file = join(staging,'ch-001.delta.json');
  await writeFile(file,'{}');
  expect((await api('reject',version)).status).toBe(409);
  expect((await api('select',version)).status).toBe(409);
  expect((await preview()).candidate.staged).toBe(true);
  expect(await readFile(file,'utf8')).toBe('{}');
});

async function handoffFixture() {
  const headers = {'X-Novel-Workspace':workspace,'X-Novel-Studio':'1','Content-Type':'application/json'};
  const note = await (await fetch(server.url+'/api/notes',{method:'POST',headers,
    body:JSON.stringify({chapterId,quote:'🐋',note:'换成海豚',authorize:true})})).json();
  return {headers,request:{chapterId,baselineHash,noteId:note.id}};
}

it('only imports the bound excerpt once after restart and keeps the original intact',async () => {
  const {request} = await handoffFixture();
  const response = await api('handoff',request);
  expect(response.status).toBe(200);
  const packet = await response.json();
  expect(packet).toMatchObject({quote:'🐋',instruction:'换成海豚'});
  expect(JSON.stringify(packet)).not.toContain('有一封信');
  expect((await preview()).candidate).toBeNull();
  await server.close();
  server = await start();
  expect(await (await api('handoff',request)).json()).toEqual(packet);
  const input = {...request,reply:{taskId:packet.taskId,text:'🐬'}};
  expect((await api('receive',{...input,reply:{...input.reply,path:'chapters/ch-001.md'}})).status).toBe(400);
  expect((await api('receive',{...input,reply:{...input.reply,taskId:'0'.repeat(64)}})).status).toBe(409);
  const replies = await Promise.all([api('receive',input),api('receive',input)]);
  expect(replies.map(r=>r.status).sort()).toEqual([200,409]);
  expect((await preview()).candidate.revision.candidate).toBe(original.replace('🐋','🐬'));
  expect(await readFile(join(root,'chapters/ch-001.md'),'utf8')).toBe(original);
});

it('blocks revoked and stale handoffs, including copies of the granted workspace',async () => {
  const {request,headers} = await handoffFixture();
  const {taskId} = await (await api('handoff',request)).json();
  const input = {...request,reply:{taskId,text:'🐬'}};
  expect((await api('handoff',{...request,noteId:'missing'})).status).toBe(409);
  expect((await api('handoff',{...request,baselineHash:'0'.repeat(64)})).status).toBe(409);
  const copy = await mkdtemp(join(tmpdir(),'handoff-copy-'));
  try {
    await cp(root,copy,{recursive:true});
    const other = await startStudioServer({bookRoot:copy,host:'127.0.0.1',port:0});
    try {
      const snap = await (await fetch(other.url+'/api/snapshot')).json();
      expect((await fetch(other.url+'/api/review/receive',{method:'POST',headers:{...headers,'X-Novel-Workspace':snap.workspaceId},
        body:JSON.stringify(input)})).status).toBe(409);
    } finally { await other.close(); }
  } finally { await rm(copy,{recursive:true,force:true}); }
  await fetch(server.url+'/api/notes/'+request.noteId,{method:'PATCH',headers,body:JSON.stringify({status:'resolved'})});
  expect((await api('receive',input)).status).toBe(409);
  expect((await preview()).candidate).toBeNull();
});
it('rejects stale drafts and out-of-range bytes, clears only the viewed version and requires new consent',async () => {
  const {proposal} = await preview();
  const version = await generate();
  await saveDraft(root,{chapterId,baselineHash,text:'更新版',previousDraftHash:draftHash});
  expect((await api('select',version)).status).toBe(409);
  await saveDraft(root,{chapterId,baselineHash,text,previousDraftHash:sha256String('更新版')});
  await writeFile(join(root,'.novel/edit-candidates/ch-001',version.permissionId+'.md'),text+'越界');
  const invalid = (await preview()).candidate;
  expect(invalid.conflict).toBeTruthy();
  expect((await api('select',invalid.version)).status).toBe(409);
  expect((await api('reject',version)).status).toBe(409);
  expect((await api('reject',invalid.version)).status).toBe(200);
  expect((await api('reject',invalid.version)).status).toBe(409);
  expect((await api('generate',proposal.version)).status).toBe(409);
  const refreshed = await preview();
  expect(refreshed.candidate).toBeNull();
  expect(refreshed.proposal.version.reauthorize).toBe(version.permissionId);
  expect((await api('generate',refreshed.proposal.version)).status).toBe(200);
});
