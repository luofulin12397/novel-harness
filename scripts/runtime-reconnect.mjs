import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRuntime } from './runtime-check.mjs';
import { args, prompt, evaluateTurn } from './runtime-probe.mjs';
import { initBookWorkspace, sha256String, atomicWriteJson } from '../dist/index.js';
import { startStudioServer } from '../dist/studio/server.js';
import { prepareHandoff, receiveHandoff } from '../dist/studio/handoff.js';

const chapterId = 'ch-001';
const quote = '夜里，车站只剩两盏灯。';
const original = '# 候车室\n\n'+quote+'\n\n末班车还没到。\n';
const baselineHash = sha256String(original);
const now = () => performance.now();
const elapsed = start => Math.round(now()-start);

export async function execute(observe, input = prompt) {
  const child = spawn('docker',args,{shell:false,windowsHide:true,timeout:105000,stdio:['pipe','pipe','ignore']});
  const exit = new Promise(resolveExit => {
    child.once('error',()=>resolveExit(null));
    child.once('close',code=>resolveExit(code));
  });
  child.stdin.on('error',()=>{});
  child.stdin.end(input+'\n');
  let pending = '', size = 0, batch = 0;
  child.stdout.setEncoding('utf8');
  try {
    for await (const chunk of child.stdout) {
      size += Buffer.byteLength(chunk);
      batch++;
      if (size > 1024*1024) throw Error('limit');
      const lines = (pending+chunk).split('\n');
      pending = lines.pop();
      // 持续读取，避免在等待关服时把已到达的结果误算成关服后的事件。
      for (const line of lines) if (line.trim()) observe(JSON.parse(line),batch);
    }
    if (pending.trim()) observe(JSON.parse(pending),batch);
    return await exit;
  } catch {
    child.kill();
    return null;
  }
}

export async function fixture(root,title = '重连验证 · 合成样书', prose = original) {
  const baselineHash = sha256String(prose);
  await initBookWorkspace({bookRoot:root,title});
  await writeFile(join(root,'chapters/ch-001.md'),prose);
  const dir = join(root,'.novel/baselines',chapterId);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,baselineHash+'.md'),prose);
  const gate = {targetId:chapterId,targetType:'chapter',status:'draft',retryCount:0,
    updatedAt:new Date().toISOString(),committedDeltaHash:'demo-only',sourceHashes:{'chapters/ch-001.md':baselineHash}};
  await atomicWriteJson(join(root,'.novel/gates.json'),{gates:{[chapterId]:gate},baselines:{[chapterId]:{hash:baselineHash}}});
  return {chapterId,quote,baselineHash};
}

async function request(studio,route,body,workspaceId) {
  const response = await fetch(studio.url+'/api/'+route,{
    method:body ? 'POST':'GET',signal:AbortSignal.timeout(10000),
    headers:{'X-Novel-Studio':'1','Content-Type':'application/json',...(workspaceId ? {'X-Novel-Workspace':workspaceId}:{})},
    body:body && JSON.stringify(body),
  });
  if (!response.ok) throw Error('studio');
  return response.json();
}

export async function reconnect(check,run = execute) {
  if (check.state !== 'inspected' || check.codex !== 'chatgpt') return {state:'blocked'};
  const root = await mkdtemp(join(tmpdir(),'novel-reconnect-'));
  const open = () => startStudioServer({bookRoot:root,host:'127.0.0.1',port:0});
  const receipt = join(root,'.novel/studio/probe.json');
  let studio, phase = 'fixture';
  try {
    await fixture(root);
    studio = await open();
    const {workspaceId} = await request(studio,'snapshot');
    const note = await request(studio,'notes',{chapterId,quote,note:prompt,authorize:true},workspaceId);
    const input = {chapterId,baselineHash,noteId:note.id};
    const {taskId} = await prepareHandoff(root,input);
    const record = {workspaceId,chapterId,taskId,noteId:note.id,baselineHash};
    await atomicWriteJson(receipt,{...record,state:'dispatching'});
    const connection = await fetch(studio.url+'/api/events',{signal:AbortSignal.timeout(110000)});
    if (!connection.ok || !connection.headers.get('content-type')?.includes('text/event-stream')) throw Error('sse');
    phase = 'dispatch';
    const start = now(), events = [];
    let runHash, threadMs, progressMs, disconnected = false, answer;
    let closing, startBatch, replyAfterClose = false;
    const status = await run((event,batch)=>{
      events.push(event);
      if (event.type === 'thread.started' && typeof event.thread_id === 'string' && event.thread_id && !runHash) {
        runHash = sha256String(event.thread_id);
        threadMs = elapsed(start);
      }
      if (event.type === 'turn.started' && runHash && !closing) {
        progressMs = elapsed(start);
        startBatch = batch;
        closing = (async ()=>{
          await atomicWriteJson(receipt,{...record,runHash,state:'running'});
          await connection.body.cancel();
          await studio.close();
          studio = undefined;
          disconnected = true;
        })().catch(()=>{ disconnected = false; });
        return closing;
      }
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        answer = event.item.text;
        replyAfterClose = disconnected && batch > startBatch;
      }
    });
    await closing;
    const turn = evaluateTurn({status,stdout:events.map(e=>JSON.stringify(e)).join('\n')},elapsed(start));
    phase = 'candidate';
    const prior = JSON.parse(await readFile(receipt,'utf8'));
    const sameRun = !!runHash && prior.runHash === runHash && prior.taskId === taskId &&
      prior.workspaceId === workspaceId && prior.chapterId === chapterId && prior.noteId === note.id &&
      prior.baselineHash === baselineHash && prior.state === 'running';
    let candidate;
    if (turn.state === 'completed' && replyAfterClose && sameRun) {
      candidate = await receiveHandoff(root,{...input,reply:{taskId,text:answer.trim()}},'codex');
    }
    await atomicWriteJson(receipt,{...record,runHash,state:turn.state,candidate});
    phase = 'reconnect';
    const restart = now();
    if (!studio) studio = await open();
    const snap = await request(studio,'snapshot');
    const revision = await request(studio,'revisions?chapterId='+chapterId,undefined,workspaceId);
    const saved = JSON.parse(await readFile(receipt,'utf8'));
    const candidateVerified = !!candidate && revision?.valid === true && revision.chapterId === chapterId &&
      saved.candidate.permissionId === revision.permissionId && saved.candidate.candidateHash === revision.candidateHash &&
      revision.baselineHash === baselineHash && revision.candidate === original.replace(quote,answer.trim());
    const originalUnchanged = (await readFile(join(root,'chapters/ch-001.md'),'utf8')) === original;
    const recovered = sameRun && saved.taskId === taskId && saved.runHash === runHash &&
      snap.workspaceId === workspaceId && snap.notes.some(n=>n.id === note.id && n.chapterId === chapterId);
    const verified = recovered && candidateVerified && originalUnchanged && disconnected;
    return {state:turn.state === 'completed' && !verified ? 'unverified' : turn.state,
      threadMs,progressMs,elapsedMs:turn.elapsedMs,reconnectMs:elapsed(restart),
      disconnected,replyAfterClose,sameRun:recovered,candidateVerified,originalUnchanged,exitCode:status};
  } catch {
    return {state:'unknown',phase};
  } finally {
    await studio?.close();
    await rm(root,{recursive:true,force:true});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = checkRuntime();
  const result = await reconnect(check);
  console.log(JSON.stringify({check,result}));
  if (result.state !== 'completed') process.exitCode = 1;
}
