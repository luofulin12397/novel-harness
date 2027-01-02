import { expect, it, vi } from 'vitest';
import { probeCodex } from '../scripts/runtime-probe.mjs';

const ready = {state:'inspected',codex:'chatgpt'};
const raw = 'secret-must-not-be-printed';
const success = [
  {type:'thread.started',thread_id:'12345678-1234-1234-1234-123456789abc'},
  {type:'turn.started'},
  {type:'item.completed',item:{type:'agent_message',text:'夜里，车站只剩一盏灯。'}},
  {type:'turn.completed'},
];
const result = (events: unknown[]) => ({status:0,stdout:events.map(x=>JSON.stringify(x)).join('\n'),stderr:raw});

it('blocks dispatch until the container check and ChatGPT login both pass',()=>{
  const run = vi.fn();
  for (const report of [{state:'docker-denied'},{...ready,codex:'unknown'},{...ready,state:'build-mismatch'}])
    expect(probeCodex(report,run).state).toBe('blocked');
  expect(run).not.toHaveBeenCalled();
});

it('runs one fixed read-only synthetic turn and reports only a redacted receipt',()=>{
  const run = vi.fn((args:string[])=>{
    expect(args).toContain('read-only');
    expect(args).toContain('--ignore-user-config');
    expect(args).toContain('--no-subagents');
    expect(args).toContain('shell_tool');
    expect(args).toContain('/tmp');
    expect(args).toContain('OPENAI_API_KEY');
    return result(success);
  });
  const report = probeCodex(ready,run);
  expect(run).toHaveBeenCalledTimes(1);
  expect(report).toMatchObject({state:'completed',threadObserved:true,turnStarted:true});
  expect(JSON.stringify(report)).not.toContain(raw);
  expect(JSON.stringify(report)).not.toContain('12345678');
  expect(JSON.stringify(report)).not.toContain('车站');
});

it('refuses tool use, invalid responses, partial streams and uncertain exits without retrying',()=>{
  for (const output of [
    result(success.slice(0,3)),result(success.slice(1)),
    result([...success.slice(0,2),{type:'item.started',item:{type:'command_execution'}},...success.slice(2)]),
    result([...success.slice(0,2),{type:'item.completed',item:{type:'agent_message',text:raw}},success[3]]),
    {...result(success),status:124},{status:1,stdout:raw,stderr:raw}
  ]) {
    const run = vi.fn(()=>output);
    const report = probeCodex(ready,run);
    expect(report.state).not.toBe('completed');
    expect(JSON.stringify(report)).not.toContain(raw);
    expect(run).toHaveBeenCalledTimes(1);
  }
});
