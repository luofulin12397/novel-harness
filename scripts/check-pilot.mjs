import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openPilot } from './runtime-studio.mjs';

const ready = () => ({state:'inspected',codex:'chatgpt'});
const finish = notify => {
  notify({type:'thread.started',thread_id:'private-thread'});
  notify({type:'turn.started'});
  notify({type:'item.completed',item:{type:'agent_message',text:'夜里，车站只剩一盏灯。'}});
  notify({type:'turn.completed'});
  return 0;
};
async function setup(t,run,check=ready) {
  const pilot = await openPilot({run,check});
  t.after(async()=>{await pilot.close();await rm(pilot.root,{recursive:true,force:true});});
  const snap = await (await fetch(pilot.url+'/api/snapshot')).json();
  const request = (input,headers={}) => fetch(pilot.url+'/api/tasks/pilot',{
    method:input ? 'POST':'GET',body:input && JSON.stringify(input),
    headers:{'X-Novel-Studio':'1','X-Novel-Workspace':snap.workspaceId,'Content-Type':'application/json',Origin:pilot.url,...headers},
  });
  const start = {taskId:snap.pilot.taskId,noteId:snap.pilot.noteId};
  return {pilot,request,snap,start};
}
async function waitFor(request) {
  for(let i=0;i<100;i++){
    const result = await (await request()).json();
    if(!['checking','dispatching','running'].includes(result.state)) return result;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail('timeout');
}
test('only dispatches once, verifies a bound candidate and hides raw events',async t=>{
  let calls=0;
  const {request,start,pilot}=await setup(t,async notify=>{calls++;return finish(notify);});
  assert.equal((await request({...start,prompt:'other'})).status,400);
  assert.equal((await request({...start,noteId:'other'})).status,409);
  assert.equal((await request(start,{'X-Novel-Workspace':'other'})).status,409);
  assert.equal((await request(start,{Origin:'https://other.test'})).status,403);
  assert.equal(calls,0);
  const replies = await Promise.all([request(start),request(start)]);
  assert.deepEqual(replies.map(r=>r.status),[202,202]);
  const result=await waitFor(request);
  assert.equal(result.state,'completed');
  assert.equal(result.taskId,start.taskId);
  assert.ok(result.runRef);
  assert.equal(JSON.stringify(result).includes('private-thread'),false);
  assert.ok((await readFile(join(pilot.root,'chapters/ch-001.md'),'utf8')).includes('两盏'));
  await request(start);
  assert.equal(calls,1);
  await fetch(pilot.url+'/api/revisions/reject',{method:'POST',headers:{'X-Novel-Studio':'1','Content-Type':'application/json'},body:JSON.stringify(result.candidate)});
  assert.equal((await (await request()).json()).state,'changed');
});
test('stops after revocation or failed preflight',async t=>{
  let calls=0;
  const launch=async notify=>{calls++;return finish(notify);};
  for(const blocked of [true,false]){
    const {request,start,pilot}=await setup(t,launch,blocked ? ()=>({state:'docker-denied'}):ready);
    if(!blocked) await fetch(pilot.url+'/api/notes/'+start.noteId,{method:'DELETE'});
    await request(start);
    assert.equal((await waitFor(request)).state,'blocked');
  }
  assert.equal(calls,0);
});
test('refuses a result after revocation during execution, never automatically retries',async t=>{
  let calls=0;
  const {request,start,pilot}=await setup(t,async notify=>{
    calls++;
    await fetch(pilot.url+'/api/notes/'+start.noteId,{method:'DELETE'});
    return finish(notify);
  });
  await request(start);
  assert.equal((await waitFor(request)).state,'unknown');
  await request(start);
  assert.equal(calls,1);
  assert.equal(await (await fetch(pilot.url+'/api/revisions?chapterId=ch-001')).json(),null);
});
