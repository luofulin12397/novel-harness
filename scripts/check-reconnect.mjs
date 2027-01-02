import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconnect } from './runtime-reconnect.mjs';

const check = {state:'inspected',codex:'chatgpt'};
const thread = '01234567-89ab-cdef-0123-456789abcdef';
const events = [
  {type:'thread.started',thread_id:thread},
  {type:'turn.started'},
  {type:'item.completed',item:{type:'agent_message',text:'夜里，车站只剩一盏灯。'}},
  {type:'turn.completed'},
];

test('runs once while Studio is closed and recovers the bound candidate over a new HTTP connection',async ()=>{
  let launches = 0;
  const report = await reconnect(check,async (observe)=>{
    launches++;
    await observe(events[0],1);
    await observe(events[1],1);
    await observe(events[2],2);
    await observe(events[3],2);
    return 0;
  });
  assert.equal(launches,1);
  assert.equal(report.state,'completed');
  assert.equal(report.disconnected,true);
  assert.equal(report.sameRun,true);
  assert.equal(report.candidateVerified,true);
  assert.equal(report.originalUnchanged,true);
  assert.equal(JSON.stringify(report).includes(thread),false);
  assert.equal(JSON.stringify(report).includes('车站'),false);
});

test('a buffered final response is not proof of continued work after disconnect',async ()=>{
  const report = await reconnect(check,async observe=>{
    for (const event of events) await observe(event,1);
    return 0;
  });
  assert.equal(report.state,'unverified');
  assert.equal(report.candidateVerified,false);
});

test('refuses to dispatch without the verified preflight',async ()=>{
  const report = await reconnect({state:'docker-denied'},()=>assert.fail('sent'));
  assert.equal(report.state,'blocked');
});

test('does not write a candidate after a lost exit or an unexpected tool event',async ()=>{
  for (const exit of [124,0]) {
    const report = await reconnect(check,async observe=>{
      for (const event of events) {
        await observe(event);
        if (!exit && event.type === 'turn.started') await observe({type:'item.started',item:{type:'command_execution'}});
      }
      return exit;
    });
    assert.notEqual(report.state,'completed');
    assert.equal(report.candidateVerified,false);
    assert.equal(report.originalUnchanged,true);
  }
});
