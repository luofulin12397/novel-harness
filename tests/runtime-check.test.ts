import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { checkRuntime } from '../scripts/runtime-check.mjs';

const secret = 'private-output-never-print';
const ok = (out = '') => ({status:0,stdout:out,stderr:secret});
const fail = (error: string) => ({status:1,stdout:secret,stderr:error});
const meta = ['running','novel-runtime','novel','false','bind','volume','volume','volume','volume','ro'].join('|');

it('identifies the missing container artifact without leaking paths or checking logins', () => {
  const digest = createHash('sha256').update(readFileSync('package.json')).digest('hex');
  const report = checkRuntime((args:string[])=>{
    if (args[0] === 'inspect') return ok(meta);
    expect(args[4]).toBe('node');
    return spawnSync(process.execPath,[...args.slice(5,7),...args.slice(7).map(path=>
      path.endsWith('/handoff.js') ? 'nonexistent/'+secret : 'package.json')],{encoding:'utf8'});
  },Array(6).fill(digest));
  expect(report).toEqual({state:'remote-build-unreadable',issues:[{file:'dist/studio/handoff.js',reason:'ENOENT'}]});
});

it('reports exec failures independently of missing files and redacts stderr', () => {
  expect(checkRuntime((args:string[])=>args[0] === 'inspect' ? ok(meta) : fail(secret),[]))
    .toEqual({state:'remote-exec-failed',exitCode:1});
});

it('runs the exact Node hash probe on a local fixture and accepts CLI status on stderr', () => {
  const digest = createHash('sha256').update(readFileSync('package.json')).digest('hex');
  const report = checkRuntime((args:string[])=>{
    if (args[0] === 'inspect') return ok(meta);
    if (args[4] === 'node') {
      expect(args.slice(7).every(file=>file.startsWith('/workspace/novel-harness/'))).toBe(true);
      return spawnSync(process.execPath,[...args.slice(5,7),...args.slice(7).map(()=>'package.json')],{encoding:'utf8'});
    }
    if (args[4] === 'codex') return {status:0,stdout:'',stderr:'Logged in using ChatGPT\n'};
    if (args[4] === 'agy') return ok('Authenticated as '+secret);
    return ok('hc 0.1.23');
  },Array(6).fill(digest));
  expect(report).toEqual({state:'inspected',codex:'chatgpt',agy:'signed-in',herdr:'available'});
});

it('distinguishes restricted Docker access from a stopped container without logging raw output', () => {
  for (const [result,code] of [
    [fail('permission denied while trying to connect '+secret),'docker-denied'],
    [fail('No such container: novel-runtime'),'missing'],
    [ok(meta.replace('running','exited')),'stopped'],
    [ok(meta.replace('novel|false','root|true')),'unexpected-config'],
    [ok(meta.replace('bind','volume')),'unexpected-config'],
  ] as const) {
    const calls: string[][] = [];
    const report = checkRuntime((args:string[])=>{ calls.push(args); return result; });
    expect(report.state).toBe(code);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain(secret);
  }
});

it('stops before checking accounts on a different project or stale build', () => {
  const calls: string[][] = [];
  const report = checkRuntime((args:string[])=>{
    calls.push(args);
    return args[0] === 'inspect' ? ok(meta) : ok(JSON.stringify(Array(6).fill('a'.repeat(64))));
  },Array(6).fill('b'.repeat(64)));
  expect(report.state).toBe('build-mismatch');
  expect(calls.flat()).not.toContain('login');
});

it('keeps subscriptions separate and never treats an API key or unrecognized output as OAuth', () => {
  const run = (codex: string) => checkRuntime((args:string[])=>{
    if (args[0] === 'inspect') return ok(meta);
    expect(args.slice(0,4)).toEqual(['exec','-u','novel','novel-runtime']);
    if (args[4] === 'node') return ok(JSON.stringify(Array(6).fill('a'.repeat(64))));
    if (args[4] === 'codex') return ok(codex);
    if (args[4] === 'agy') return fail('Not logged in '+secret);
    return ok('hc 0.1.23');
  },Array(6).fill('a'.repeat(64)));
  expect(run('Logged in using ChatGPT').codex).toBe('chatgpt');
  for (const output of ['Logged in using an API key '+secret,'unknown '+secret,'Not logged in']) {
    const report = run(output);
    expect(report.codex).not.toBe('chatgpt');
    expect(report.agy).toBe('signed-out');
    expect(JSON.stringify(report)).not.toContain(secret);
  }
});

it('reports unrecognized AGY status without returning private CLI output', () => {
  const run = (output: ReturnType<typeof ok>) => checkRuntime((args:string[])=>{
    if (args[0] === 'inspect') return ok(meta);
    if (args[4] === 'node') return ok(JSON.stringify(Array(6).fill('a'.repeat(64))));
    if (args[4] === 'agy') return output;
    return ok();
  },Array(6).fill('a'.repeat(64)));
  expect(run(fail('unknown flag: --status '+secret))).toMatchObject({agy:'unknown',agyReason:'unsupported-status'});
  const unrecognized = run(ok(secret));
  expect(unrecognized.agyReason).toBe('unrecognized-output');
  expect(JSON.stringify(unrecognized)).not.toContain(secret);
  expect(run(ok('\x1b[32mLogged in as '+secret+'\x1b[0m')).agy).toBe('signed-in');
});
