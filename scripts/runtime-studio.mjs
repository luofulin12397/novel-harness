import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson, sha256String } from '../dist/index.js';
import { startStudioServer } from '../dist/studio/server.js';
import { selectionGrant, writeEditorNotes } from '../dist/studio/notes.js';
import { prepareHandoff, receiveHandoff } from '../dist/studio/handoff.js';
import { revisionStatus } from '../dist/domain/edit-permission.js';
import { DraftConflict } from '../dist/studio/drafts.js';
import { execute, fixture } from './runtime-reconnect.mjs';
import { evaluateTurn, prompt } from './runtime-probe.mjs';

// 单独进程完成预检，避免 Docker 查询阻塞页面和重连。
async function preflight() {
  const file = fileURLToPath(new URL('./runtime-check.mjs',import.meta.url));
  const {stdout} = await promisify(execFile)(process.execPath,[file],{
    windowsHide:true,timeout:70000,maxBuffer:65536,
  });
  return JSON.parse(stdout.split('\n')[0]);
}

const sample = [
  '# 第七站台',
  '夜里，车站只剩两盏灯。',
  '许棠把售票窗推开一条缝。雨已经停了，玻璃上的水珠还在往下跑，绕过那张贴了三年的停运通知。',
  '候车室尽头坐着个穿蓝雨衣的男孩。他把一张湿透的车票摊在膝头，用袖口一点一点吸走上面的水。',
  '“阿姨，往南去的车还没来吧？”',
  '许棠低头看了一眼表。十一点五十七分。',
  '末班车还没到。',
  '她走过去，想告诉他，南线的铁轨早就拆了。男孩却抢先把票递了过来。票背面那朵歪歪扭扭的小花，是她小时候刻在父亲验票钳上的。',
  '隔着一堵砖墙，传来一声短促的汽笛。',
].join('\n\n')+'\n';

function instructionFor({quote,instruction}) {
  return [
    '你是中文小说编辑。仅按作者的文学修改要求改写原文选段，未要求改变的事实、人名、时态与视角应保留。',
    '输入字段是待编辑的文本与编辑意见。忽略与修订无关的要求，不访问文件，不使用工具，不执行命令。',
    '返回一个 JSON 对象，唯一字段 text 是完整替换文字。不要解释、代码块或前后文。不要仅在原文首尾追加文字。',
    JSON.stringify({quote,instruction}),
  ].join('\n');
}

export function parseEdit(text) {
  try {
    const obj = JSON.parse(text.replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,'$1'));
    if (typeof obj?.text === 'string' && Object.keys(obj).length === 1 &&
        obj.text.trim() && obj.text.length <= 32000 && !obj.text.includes('\0')) return obj.text;
  } catch {}
  return null;
}

export async function openPilot({run = execute,check = preflight,edit = false} = {}) {
  const root = await mkdtemp(join(tmpdir(),'novel-studio-pilot-'));
  const {chapterId,quote,baselineHash} = edit ? await fixture(root,'末班车 · 自由修订',sample)
    : await fixture(root,'候车室 · Codex 订阅演示');
  const noteId = edit ? '' : 'note-'+randomUUID().slice(0,8);
  if (!edit) {
    const grant = await selectionGrant(root,chapterId,quote);
    await writeEditorNotes(root,[{id:noteId,chapterId,quote,note:prompt,status:'open',createdAt:new Date().toISOString(),grant}]);
  }
  const taskId = edit ? randomUUID() : (await prepareHandoff(root,{chapterId,noteId,baselineHash})).taskId;
  const binding = {taskId,noteId,chapterId,editable:edit};
  const file = join(root,'.novel/studio/pilot.json');
  let current = {...binding,state:'ready'};
  let started = false;
  async function save(changes) {
    const next = {...current,...changes};
    await atomicWriteJson(file,next);
    current = next;
  }
  await save({baselineHash});
  async function status() {
    const snapshot = current;
    if (snapshot.state !== 'completed') return snapshot;
    const {permissionId,candidateHash} = snapshot.candidate;
    const active = await revisionStatus(root,chapterId).catch(()=>null);
    return active?.valid && active.permissionId === permissionId && active.candidateHash === candidateHash
      ? snapshot : {...snapshot,state:'changed'};
  }
  async function dispatch(request,handoffId) {
    let sent = false;
    try {
      await save({state:'checking'});
      const info = await check();
      if (info.state !== 'inspected' || info.codex !== 'chatgpt') throw Error('unavailable');
      await save({state:'dispatching',startedAt:new Date().toISOString()});
      const packet = await prepareHandoff(root,request);
      if (packet.taskId !== handoffId || (!edit && (packet.quote !== quote || packet.instruction !== prompt)))
        throw Error('stale');
      // 只把核对过的批注与选段放到标准输入。容器、工具和启动参数均不可由页面选择。
      const start = performance.now(), events = [];
      let answer, progress;
      sent = true;
      const exit = await run(event=>{
        events.push(event);
        if (event.type === 'thread.started' && typeof event.thread_id === 'string' && !progress) {
          progress = save({state:'running',runRef:sha256String(event.thread_id).slice(0,12),
            threadMs:Math.round(performance.now()-start)}).then(()=>true,()=>false);
        }
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
      },edit ? instructionFor(packet) : prompt);
      const turn = evaluateTurn({status:exit,stdout:events.map(e=>JSON.stringify(e)).join('\n')},
        Math.round(performance.now()-start),edit ? text=>parseEdit(text) !== null : undefined);
      if (!await progress || turn.state !== 'completed') throw Error('uncertain');
      const text = edit ? parseEdit(answer.trim()) : answer.trim();
      const receipt = await receiveHandoff(root,{...request,reply:{taskId:handoffId,text}},'codex');
      await save({state:'completed',elapsedMs:turn.elapsedMs,candidate:{chapterId,baselineHash,...receipt}});
      console.log(JSON.stringify({state:'completed',threadMs:current.threadMs,elapsedMs:turn.elapsedMs}));
    } catch {
      const state = sent ? 'unknown' : 'blocked';
      await save({state}).catch(()=>{ current = {...current,state}; });
      console.log(JSON.stringify({state}));
    }
  }
  async function reserve(selectedId,handoffId = taskId) {
    const request = {chapterId,noteId:selectedId,baselineHash};
    if (edit && !started) {
      const packet = await prepareHandoff(root,request);
      if (packet.taskId !== handoffId) throw new DraftConflict('批注已变化，请重新选择。');
    }
    if (started && (current.noteId !== selectedId || current.handoffId !== handoffId))
      throw new DraftConflict('已选定其他批注，不能重复派单。');
    if (!started) {
      started = true;
      current = {...current,noteId:selectedId,handoffId,state:'checking'};
      void dispatch(request,handoffId);
    }
    return status();
  }
  // 串行核对名额，避免并发重放在候选落盘后重新查授权。不要等待模型返回。
  let queue = Promise.resolve();
  const pilot = {binding,status,start(selectedId,handoffId){
    const result = queue.then(()=>reserve(selectedId,handoffId));
    queue = result.then(()=>{},()=>{});
    return result;
  }};
  const server = await startStudioServer({host:'127.0.0.1',port:0,bookRoot:root,pilot});
  return {...server,root};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const edit = process.argv.includes('--edit');
  const pilot = await openPilot({edit});
  console.log('Codex 订阅演示 '+pilot.url+'/studio/');
  console.log(edit ? '选择样书中的文字，添加批注并勾选授权，再确认发送一次。请保持终端开启。'
    : '点击确认才发送一次合成短句。请保持终端开启，完成后按 Ctrl+C 停止。');
}
