import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openPilot, parseEdit } from './runtime-studio.mjs';

const instruction = '保留夜色，用声音暗示车站空旷。';
const revised = '夜色里，两盏灯嗡嗡地响，站台上听不见脚步声。';
const quote = '夜里，车站只剩两盏灯。';

test('accepts only a bounded replacement string, never a model-selected file or range',()=>{
  for(const malformed of ['null','plain text','{}','{"text":"  "}',
    '{"text":"x","path":"chapters/ch-001.md"}','{"text":"x","start":0,"end":10}',
    JSON.stringify({text:'长'.repeat(32001)})]) {
    assert.equal(parseEdit(malformed),null);
  }
  assert.equal(parseEdit('```'+'json\n'+JSON.stringify({text:revised})+'\n```'),revised);
});

async function setup(t, change) {
  let calls = 0, sent;
  const pilot = await openPilot({edit:true,check:()=>({state:'inspected',codex:'chatgpt'}),
    run:async (notify,input)=>{
      calls++;
      sent = input;
      notify({type:'thread.started',thread_id:'hidden'});
      notify({type:'turn.started'});
      if(change) await change(pilot,api,note);
      notify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({text:revised})}});
      notify({type:'turn.completed'});
      return 0;
    }});
  t.after(async()=>{await pilot.close();await rm(pilot.root,{recursive:true,force:true});});
  const snap = await (await fetch(pilot.url+'/api/snapshot')).json();
  assert.equal(snap.pilot.editable,true);
  assert.equal(snap.notes.length,0);
  const api = (route,input,method) => fetch(pilot.url+'/api/'+route,{
    method:method || (input?'POST':'GET'),body:input && JSON.stringify(input),
    headers:{'Content-Type':'application/json','X-Novel-Workspace':snap.workspaceId,'X-Novel-Studio':'1',Origin:pilot.url},
  });
  const {id:chapterId,baselineHash}=snap.chapters[0];
  const note = await (await api('notes',{chapterId,quote,note:instruction,authorize:true})).json();
  const packet = await (await api('review/handoff',{chapterId,baselineHash,noteId:note.id})).json();
  const input = {noteId:note.id,taskId:snap.pilot.taskId,handoffId:packet.taskId};
  const start = payload=>api('tasks/pilot',payload);
  async function wait() {
    for(let i=0;i<150;i++){
      const status = await (await api('tasks/pilot')).json();
      if(!['checking','dispatching','running'].includes(status.state)) return status;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.fail('timeout');
  }
  return {api,start,input,wait,chapterId,pilot,observed:()=>({calls,sent})};
}

test('sends only the chosen grant once, imports a new creative response, keeps protected bytes',async t=>{
  const {api,start,input,wait,chapterId,pilot,observed} = await setup(t);
  const source = await readFile(join(pilot.root,'chapters/ch-001.md'),'utf8');
  const other = await (await api('notes',{chapterId,note:'其他批注不能发送'})).json();
  assert.equal((await start({...input,noteId:other.id})).status,409);
  assert.equal((await start({...input,prompt:'自定义命令'})).status,400);
  assert.equal((await start({...input,handoffId:'0'.repeat(64)})).status,409);
  assert.equal(observed().calls,0);
  const responses = await Promise.all([start(input),start(input)]);
  assert.deepEqual(responses.map(r=>r.status),[202,202]);
  const state = await wait();
  assert.equal(state.state,'completed');
  assert.equal(state.noteId,input.noteId);
  const {sent,calls}=observed();
  assert.equal(calls,1);
  assert(sent.includes(quote) && sent.includes(instruction));
  assert(!sent.includes('末班车还没到') && !sent.includes('其他批注不能发送') && !sent.includes(pilot.root));
  const revision = await (await api('revisions?chapterId=ch-001')).json();
  assert.equal(revision.valid,true);
  assert.equal(revision.candidate,source.replace(quote,revised));
  assert.equal(await readFile(join(pilot.root,'chapters/ch-001.md'),'utf8'),source);
});

for (const kind of ['revoked','drift']) test('blocks late reply after '+kind,async t=>{
  const {api,start,input,wait}=await setup(t,async(pilot,api,note)=>{
    if(kind === 'revoked') await api('notes/'+note.id,undefined,'DELETE');
    else await writeFile(join(pilot.root,'chapters/ch-001.md'),'正文变更');
  });
  await start(input);
  assert.equal((await wait()).state,'unknown');
  assert.equal(await (await api('revisions?chapterId=ch-001')).json(),null);
});
