import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, cp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudioServer, type RunningStudioServer } from '../src/studio/server.js';

let root: string, studio: RunningStudioServer, workspaceId: string, baselineHash: string;
const chapterId = 'ch-001';
const start = () => startStudioServer({ bookRoot: root, host: '127.0.0.1', port: 0 });
const request = (route: string, input?: object, id = workspaceId) => fetch(studio.url+'/api/'+route, {
  method: input ? 'POST' : 'GET',
  headers: { 'Content-Type':'application/json', 'X-Novel-Workspace':id, 'X-Novel-Studio':'1' },
  body: input && JSON.stringify(input),
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(),'studio-actions-'));
  await cp('examples/demo-book',root,{recursive:true});
  studio = await start();
  const snapshot = await (await fetch(studio.url+'/api/snapshot')).json();
  workspaceId = snapshot.workspaceId;
  baselineHash = snapshot.chapters[0].baselineHash;
});
afterEach(async () => {
  await studio.close();
  await rm(root,{recursive:true,force:true});
});

it('guards new Studio actions and preserves the original on history restore', async () => {
  const original = await readFile(join(root,'chapters/ch-001.md'));
  const history = 'history?chapterId='+chapterId;
  expect((await request(history)).status).toBe(200);
  expect((await request(history,undefined,'different')).status).toBe(409);
  const save = (text: string, previousDraftHash: string | null) =>
    request('drafts',{chapterId,baselineHash,text,previousDraftHash}).then(r=>r.json());
  const a = await save('第一个版本',null);
  const b = await save('第二个版本',a.draftHash);
  const list = await (await request(history)).json();
  expect(list.versions).toContainEqual(expect.objectContaining({hash:a.draftHash,kind:'draft'}));
  const choice = { chapterId, baselineHash, previousDraftHash:b.draftHash, kind:'draft', hash:a.draftHash };
  const preview = await (await request('history/preview',choice)).json();
  expect(preview).toMatchObject({current:b.text,selected:a.text});
  expect((await fetch(studio.url+'/api/history/restore',{method:'POST',body:JSON.stringify(choice)})).status).toBe(403);
  expect((await request('history/restore',choice)).status).toBe(200);
  expect((await request('history/restore',choice)).status).toBe(409);
  expect((await (await request('drafts?chapterId='+chapterId)).json()).text).toBe(a.text);
  expect(await readFile(join(root,'chapters/ch-001.md'))).toEqual(original);
});

it('reconnects a lost simulation without resubmitting or generating a candidate', async () => {
  const original = await readFile(join(root,'chapters/ch-001.md'));
  const note = await (await request('notes',{chapterId,note:'核对叙述'})).json();
  const input = { chapterId,noteId:note.id,baselineHash,requestId:randomUUID(),mode:'lost-receipt' };
  expect((await fetch(studio.url+'/api/tasks',{method:'POST',body:JSON.stringify(input)})).status).toBe(403);
  const response = await request('tasks',input);
  expect(response.status).toBe(200);
  const task = await response.json();
  expect(task.state).toBe('unknown');
  await studio.close();
  studio = await start();
  expect((await (await request('tasks',input)).json()).taskId).toBe(task.taskId);
  expect((await request('tasks',{...input,mode:'normal'})).status).toBe(409);
  expect((await (await request('tasks')).json())).toHaveLength(1);
  const observed = await (await request('tasks/reconcile',{taskId:task.taskId})).json();
  expect(['running','completed']).toContain(observed.state);
  expect(await (await request('revisions?chapterId='+chapterId)).json()).toBeNull();
  expect(await readFile(join(root,'chapters/ch-001.md'))).toEqual(original);
});
