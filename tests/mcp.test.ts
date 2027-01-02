import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, expect, it } from 'vitest';
import { acquireWorkspaceLock, initBookWorkspace, sha256File, sha256String } from '../src/index.js';
import { station, hidden } from './fixtures/reader/station.mjs';
import { startStudioServer } from '../src/studio/server.js';
import { invoke, signOff } from './review-helper.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const chapterId = 'ch-001';
const chapter = { chapterId };
const prose = '甲🐋乙\r\n中段\r\n' + '桥'.repeat(2600) + '👩🏽‍🚀';
const headers = { 'Content-Type': 'application/json', 'X-Novel-Studio': '1' };

async function temporaryBook() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'novel-mcp-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function connect(root: string, ...extra: string[]) {
  const client = new Client({ name: 'test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.resolve('dist/cli/index.js'), 'mcp', '--book', root, ...extra],
  });
  const errors: Error[] = [];
  client.onerror = error => errors.push(error);
  await client.connect(transport);
  cleanups.push(async () => { await client.close(); expect(errors).toEqual([]); });
  async function call(name: string, args: object = {}) {
    const result = await client.callTool({ name, arguments: { ...args } });
    const text = (result.content as { text: string }[])[0]!.text;
    if (result.isError) throw Error(text);
    return JSON.parse(text);
  }
  return { client, call };
}

async function setup() {
  const root = await temporaryBook();
  await initBookWorkspace({ bookRoot: root, title: '测试书' });
  const file = path.join(root, 'chapters/ch-001.md');
  await fs.writeFile(file, prose);
  const delta = path.join(root, 'delta.json');
  await fs.writeFile(delta, JSON.stringify({ chapterId, sceneDeltas: [{
    sceneId: 's1', storyTime: { era: 'now', day: 1, slot: 1, orderKey: 't1' },
    mutations: [{ type: 'world.fact', key: 'bridge', value: true, evidenceQuote: '中段' }],
  }] }));
  const submit = () => invoke(root, 'stage', 'submit', '--chapter', chapterId, '--file', delta);
  const commit = () => invoke(root, 'stage', 'commit', '--chapter', chapterId);
  expect((await submit()).code).toBe(0);
  await signOff(root, chapterId);
  const mcp = await connect(root);
  return { root, file, submit, commit, ...mcp };
}

it('exposes exactly ten tools on a real stdio connection and writes a context receipt', async () => {
  const root = await temporaryBook();
  await fs.cp('examples/demo-book', root, { recursive: true });
  const { call, client } = await connect(root);
  const { tools } = await client.listTools();
  expect(tools.map(t => t.name)).toEqual(['getBookStatus', 'listEditorNotes', 'readChapter',
    'getReviewStatus', 'getRevisionStatus', 'buildChapterContext', 'lockRevisionPermission',
    'writeRevisionCandidate', 'verifyRevisionCandidate', 'recordReviewFinding']);
  expect(tools.map(t => t.annotations?.readOnlyHint)).toEqual([true,true,true,true,true,false,false,false,false,false]);
  await expect(call('readChapter', { chapterId: '../other' })).rejects.toThrow();
  await expect(call('getBookStatus', { book: '../other' })).rejects.toThrow();
  expect((await call('buildChapterContext', chapter)).dependencyDigest).toMatch(/^[a-f0-9]{64}$/);
}, 15000);

it('records evidence through reviewChapter and invalidates a previous approval', async () => {
  const { call, commit } = await setup();
  expect((await call('getBookStatus')).gates[chapterId].status).toBe('approved');
  const finding = await call('recordReviewFinding', {
    ...chapter, dimension: 'reader', severity: 'warning', message: '检查衔接', quote: '中段',
  });
  expect((await call('getReviewStatus', chapter)).observations[0].id).toBe(finding.id);
  expect((await call('getBookStatus')).gates[chapterId].status).toBe('staged');
  expect((await commit()).code).not.toBe(0);
}, 15000);

it('preserves selected whitespace, maps browser newlines and checks versioned byte ranges', async () => {
  const { root, file, commit } = await setup();
  expect((await commit()).code).toBe(0);
  const studio = await startStudioServer({ bookRoot: root, host: '127.0.0.1', port: 0 });
  cleanups.push(studio.close);
  const post = (quote: string, selection?: unknown) => fetch(studio.url + '/api/notes', {
    method: 'POST', headers, body: JSON.stringify({ ...chapter, quote, note: '原样保留', authorize: true, selection }),
  });
  const baselineHash = await sha256File(file);
  const spaced = await (await post('\r\n中段\r\n')).json();
  expect.soft(spaced.grant?.ranges).toEqual([[10, 20]]);
  expect.soft(spaced.quote).toBe('\r\n中段\r\n');
  const lines = await (await post('乙\n中段')).json();
  expect.soft(lines.grant?.ranges).toEqual([[7, 18]]);
  const selected = await (await post('桥', { baselineHash, start: 23, end: 26 })).json();
  expect.soft(selected.grant?.ranges).toEqual([[23, 26]]);
  expect.soft((await post('👩')).status).toBe(400);
  expect.soft((await post('👩🏽‍🚀')).status).toBe(201);
  for (const selection of [
    { baselineHash: '0'.repeat(64), start: 3, end: 7 },
    { baselineHash, start: 0, end: 3 }, { baselineHash, start: 4, end: 7 }, {},
  ]) expect.soft((await post('🐋', selection)).status).toBe(400);
  const notes = path.join(root, '.novel/studio-notes.json');
  await fs.writeFile(notes, '[broken');
  expect.soft((await post('🐋')).status).toBe(400);
  expect.soft(await fs.readFile(notes, 'utf8')).toBe('[broken');
}, 15000);

it('checks author consent after waiting for the workspace lock', async () => {
  const { root, file, commit, call } = await setup();
  expect((await commit()).code).toBe(0);
  const baselineHash = await sha256File(file);
  const notes = path.join(root, '.novel/studio-notes.json');
  await fs.writeFile(notes, JSON.stringify([{ ...chapter, id: 'n1', note: '修订', quote: '🐋',
    status: 'open', grant: { baselineHash, ranges: [[3, 7]] } }]));
  const lock = await acquireWorkspaceLock(root);
  const pending = call('lockRevisionPermission', { ...chapter, noteId: 'n1', baselineHash });
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    await fs.writeFile(notes, '[]');
  } finally { await lock.release(); }
  await expect(pending).rejects.toThrow(/EDIT_PERMISSION_REQUIRED/);
  expect(await call('getRevisionStatus', chapter)).toBeNull();
}, 15000);

it('binds grants to quotes, checks versions, recovers after restart and rejects stale Studio actions', async () => {
  const { root, file, call, client, submit, commit } = await setup();
  expect((await commit()).code).toBe(0);
  const studio = await startStudioServer({ bookRoot: root, host: '127.0.0.1', port: 0 });
  cleanups.push(studio.close);
  const api = (route: string, body?: object) => fetch(studio.url + '/api/' + route,
    body ? { method: 'POST', headers, body: JSON.stringify(body) } : {});
  const baselineHash = (await call('readChapter', chapter)).baselineHash;
  expect(baselineHash).toBe(await sha256File(file));
  const replacements = [{ start: 3, end: 7, text: '鲸鱼' }];
  const initial = { ...chapter, baselineHash, permissionId: randomUUID(), candidateHash: baselineHash };
  await expect(call('writeRevisionCandidate', { ...initial, replacements })).rejects.toThrow();
  const note = { ...chapter, quote: '🐋', note: '改为汉字' };
  const plain = await (await api('notes', note)).json();
  const lock = (noteId: string) => call('lockRevisionPermission', { ...chapter, baselineHash, noteId });
  await expect(lock(plain.id)).rejects.toThrow();
  expect((await api('notes', { ...note, quote: '桥', authorize: true })).status).toBe(400);
  await api('notes', { ...note, authorize: true });
  const [authorized] = await call('listEditorNotes');
  const { permissionId, ranges } = await lock(authorized.id);
  expect(ranges).toEqual([[3, 7]]);
  const version = { ...initial, permissionId };
  const write = { ...version, replacements };
  await expect(call('writeRevisionCandidate', { ...write, permissionId: randomUUID() })).rejects.toThrow();
  await expect(call('writeRevisionCandidate', { ...write, baselineHash: '0'.repeat(64) })).rejects.toThrow();
  await expect(call('writeRevisionCandidate', { ...write, path: file })).rejects.toThrow();
  await expect(call('writeRevisionCandidate', { ...write, replacements: [{ start: 0, end: 7, text: '错' }] })).rejects.toThrow();
  const { candidateHash } = await call('writeRevisionCandidate', write);
  await expect(call('writeRevisionCandidate', write)).rejects.toThrow(/EDIT_VERSION_CONFLICT/);
  const current = { ...version, candidateHash };
  expect((await call('verifyRevisionCandidate', current)).verified).toBe(true);
  await client.close();
  const restarted = await connect(root);
  const restored = await restarted.call('getRevisionStatus', chapter);
  expect(restored.candidate).toBe(prose.replace('🐋', '鲸鱼'));
  const url = 'revisions?chapterId=' + chapterId;
  const diff = await (await api(url)).json();
  expect(diff.changes).toEqual([{ start: 3, end: 7, before: '🐋', after: '鲸鱼' }]);
  expect((await api('revisions/reject', version)).status).toBe(409);
  expect((await api('revisions/reject', { ...current, permissionId: randomUUID() })).status).toBe(409);
  const candidate = path.join(root, '.novel/edit-candidates', chapterId, permissionId + '.md');
  await fs.appendFile(candidate, '越界');
  expect((await (await api(url)).json()).valid).toBe(false);
  await expect(restarted.call('verifyRevisionCandidate', {
    ...current, candidateHash: await sha256File(candidate),
  })).rejects.toThrow(/EDIT_OUT_OF_BOUNDS/);
  expect(await fs.readFile(file, 'utf8')).toBe(prose);
  await fs.writeFile(candidate, restored.candidate);
  expect((await api('revisions/reject', current)).status).toBe(200);
  expect(await (await api(url)).json()).toBeNull();
  await expect(restarted.call('lockRevisionPermission', { ...chapter, baselineHash, noteId: authorized.id })).rejects.toThrow();
  expect(await fs.readFile(file, 'utf8')).toBe(prose);
  // 拒绝后作者需要重新授权，MCP 无法代替协调者批准或发布。
  const fresh = await (await api('notes', { ...note, authorize: true })).json();
  const next = await restarted.call('lockRevisionPermission', { ...chapter, baselineHash, noteId: fresh.id });
  const nextWrite = { ...write, permissionId: next.permissionId };
  const results = await Promise.allSettled([
    restarted.call('writeRevisionCandidate', nextWrite),
    restarted.call('writeRevisionCandidate', nextWrite),
  ]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await fs.readFile(file, 'utf8')).toBe(prose);
  expect((await submit()).code).toBe(0);
  expect((await commit()).code).not.toBe(0);
  await signOff(root, chapterId);
  expect((await commit()).code).toBe(0);
  expect(await fs.readFile(file, 'utf8')).toBe(prose.replace('🐋', '鲸鱼'));
  expect(await restarted.call('getRevisionStatus', chapter)).toBeNull();
}, 20000);

it('hands the selected Studio version to the archivist and guards delayed feedback across submission and commit', async () => {
  const { root, call, commit, file } = await setup();
  expect((await commit()).code).toBe(0);
  const studio = await startStudioServer({bookRoot:root,host:'127.0.0.1',port:0});
  cleanups.push(studio.close);
  const api = studio.url+'/api/';
  const workspaceId = (await (await fetch(api+'snapshot')).json()).workspaceId;
  const post = async (route: string, body: object) => {
    const result = await fetch(api+route,{method:'POST',body:JSON.stringify(body),
      headers:{...headers,'X-Novel-Workspace':workspaceId}});
    expect(result.ok).toBe(true);
    return result.json();
  };
  const preview = async () => (await fetch(api+'review?chapterId='+chapterId,
    {headers:{'X-Novel-Workspace':workspaceId}})).json();
  const note = await post('notes',{...chapter,quote:'🐋',note:'改为汉字',authorize:true});
  const baselineHash = await sha256File(file);
  const {permissionId} = await call('lockRevisionPermission',{...chapter,baselineHash,noteId:note.id});
  const {candidateHash} = await call('writeRevisionCandidate',{...chapter,permissionId,baselineHash,
    candidateHash:baselineHash,replacements:[{start:3,end:7,text:'鲸鱼'}]});
  const status = () => call('getRevisionStatus',chapter);
  expect((await status()).choiceId).toBeNull();
  const select = async () => post('review/select',(await preview()).candidate.version);
  const first = await select();
  expect(await status()).toMatchObject({choiceId:first.id,candidateHash,submissionId:null});
  const feedback = {...chapter,dimension:'reader',severity:'info',quote:'中段',message:'承接上文',expectedContentHash:candidateHash};
  await expect(call('recordReviewFinding',{...feedback,expectedContentHash:baselineHash})).rejects.toThrow(/REVIEW_VERSION_CONFLICT/);
  expect((await status()).choiceId).toBe(first.id);
  await call('recordReviewFinding',feedback);
  expect((await status()).choiceId).toBeNull();
  const choice = await select();
  const archivist = await connect(root);
  const selected = await archivist.call('getRevisionStatus',chapter);
  expect(selected.choiceId).toBe(choice.id);
  expect(selected).not.toHaveProperty('evidence');
  expect(selected.candidate).toBe(prose.replace('🐋','鲸鱼'));
  const sent = await invoke(root,'stage','submit','--chapter',chapterId,'--file',path.join(root,'delta.json'),'--choice',selected.choiceId);
  expect(sent.code).toBe(0);
  const expectedSubmissionId = sent.data.submission.id;
  expect(await status()).toMatchObject({choiceId:null,submissionId:expectedSubmissionId,candidateHash});
  const reader = await call('getReviewStatus',{...chapter,view:'reader'});
  expect(Object.keys(reader).sort()).toEqual(['body','chapterId','contentHash','submissionId']);
  expect(reader).toMatchObject({chapterId,contentHash:candidateHash,submissionId:expectedSubmissionId});
  expect(reader.body).toContain('甲鲸鱼乙');
  expect((await invoke(root,'review','reader','--chapter',chapterId)).data).toEqual(reader);
  const delayed = await invoke(root,'review','finalize','--chapter',chapterId,'--complete','consistency,reader,delta',
    '--expected-content-hash',candidateHash,'--expected-submission-id',randomUUID());
  expect(delayed.data.error.code).toBe('REVIEW_VERSION_CONFLICT');
  await call('recordReviewFinding',{...feedback,expectedSubmissionId});
  for (const role of ['reader','consistency']) {
    const ack = await invoke(root,'review','acknowledge','--chapter',chapterId,'--role',role,
      '--session-id',randomUUID(),'--expected-content-hash',candidateHash,'--expected-submission-id',expectedSubmissionId);
    expect(ack.code).toBe(0);
  }
  await signOff(root,chapterId);
  await expect(call('recordReviewFinding',{...feedback,expectedSubmissionId:randomUUID()})).rejects.toThrow(/REVIEW_VERSION_CONFLICT/);
  expect((await commit()).code).toBe(0);
  expect(await status()).toBeNull();
  await expect(call('getReviewStatus',{...chapter,view:'reader'})).rejects.toThrow(/STAGING_DELTA_NOT_FOUND/);
  await expect(call('recordReviewFinding',{...feedback,expectedSubmissionId})).rejects.toThrow(/REVIEW_VERSION_CONFLICT/);
  expect((await preview()).lastCommit.submission).toMatchObject({id:expectedSubmissionId,choiceId:choice.id});
},30000);

it('keeps hidden frontmatter and prior findings out of the staged reader copy', async () => {
  const { root, call } = await setup();
  const draft = 'ch-002';
  await fs.writeFile(path.join(root,'chapters',draft+'.md'),'---\nsecret: 真凶是船长\n---\n甲板上只剩下他的鞋。\n');
  const delta = path.join(root,'second.json');
  await fs.writeFile(delta,JSON.stringify({chapterId:draft,summary:'凶手藏在暗处',sceneDeltas:[{
    sceneId:'s2',storyTime:{era:'now',day:2,slot:1,orderKey:'t2'},
    mutations:[{type:'world.fact',key:'shoe',value:true,evidenceQuote:'鞋'}],
  }]}));
  const staged = await invoke(root,'stage','submit','--chapter',draft,'--file',delta);
  expect(staged.code).toBe(0);
  const copy = await call('getReviewStatus',{chapterId:draft,view:'reader'});
  expect(copy.body.trim()).toBe('甲板上只剩下他的鞋。');
  const restricted = await connect(root,'--reader-chapter',draft);
  const list = await restricted.client.listTools();
  expect(list.tools.map(t=>t.name)).toEqual(['getReviewStatus']);
  expect(list.tools[0]?.annotations?.readOnlyHint).toBe(true);
  expect(await restricted.call('getReviewStatus')).toEqual(copy);
  await expect(restricted.call('getReviewStatus',{chapterId})).rejects.toThrow();
  await expect(restricted.call('getReviewStatus',{view:'status'})).rejects.toThrow();
  await expect(restricted.call('readChapter',chapter)).rejects.toThrow();
  await expect(restricted.call('recordReviewFinding',chapter)).rejects.toThrow();
  const finding = await invoke(root,'review','record','--chapter',draft,'--dimension','reader','--severity','info',
    '--message','我怀疑船长','--lines','1-1','--expected-submission-id',copy.submissionId,'--expected-content-hash',copy.contentHash);
  expect(finding.code).toBe(0);
  expect(await call('getReviewStatus',{chapterId:draft,view:'reader'})).toEqual(copy);
  expect(await restricted.call('getReviewStatus')).toEqual(copy);
  await fs.appendFile(path.join(root,'chapters',draft+'.md'),'改变了正文');
  await expect(call('getReviewStatus',{chapterId:draft,view:'reader'})).rejects.toThrow(/SOURCE_HASH_DRIFT/);
  await expect(restricted.call('getReviewStatus')).rejects.toThrow(/READER_COPY_UNAVAILABLE/);
},20000);

it('keeps the two station chapters separate while both are staged', async () => {
  const root = await temporaryBook();
  await initBookWorkspace({bookRoot:root,title:'第七站台'});
  const [first,second] = await station(root,async (...args: string[]) => {
    const result = await invoke(root,...args);
    expect(result.code).toBe(0);
    return result.data;
  });
  const reader = await connect(root,'--reader-chapter',first.chapterId);
  const copy = async () => reader.client.callTool({name:'getReviewStatus',arguments:{}});
  const response = await copy();
  const firstText = JSON.stringify(response);
  for (const marker of hidden) expect(firstText).not.toContain(marker);
  const expected = ({chapterId,source,body,submissionId}: typeof first) =>
    ({chapterId,body,contentHash:sha256String(source),submissionId});
  expect(response.content).toHaveLength(1);
  expect(await reader.call('getReviewStatus')).toEqual(expected(first));
  await expect(reader.call('getReviewStatus',{chapterId:second.chapterId})).rejects.toThrow();
  const next = await connect(root,'--reader-chapter',second.chapterId);
  const reveal = await next.call('getReviewStatus');
  expect(reveal).toEqual(expected(second));
  expect(reveal.body).toContain('他说，拉我一把。');
  expect(await copy()).toEqual(response);
  await fs.appendFile(path.join(root,'chapters',first.chapterId+'.md'),'外部更改');
  await expect(reader.call('getReviewStatus')).rejects.toThrow(/READER_COPY_UNAVAILABLE/);
  await expect(invoke(root,'review','record','--chapter',first.chapterId,'--dimension','reader',
    '--severity','info','--message','旧版反馈','--quote','您坐那么近。',
    '--expected-content-hash',sha256String(first.source),'--expected-submission-id',first.submissionId))
    .resolves.toMatchObject({data:{error:{code:'SOURCE_HASH_DRIFT'}}});
},30000);

it('rejects a chapter directory redirected into another book', async () => {
  const root = await temporaryBook();
  const other = await temporaryBook();
  await initBookWorkspace({ bookRoot: root, title: '本书' });
  await initBookWorkspace({ bookRoot: other, title: '他书' });
  await fs.writeFile(path.join(other, 'chapters/ch-001.md'), 'other');
  await fs.rename(path.join(root, 'chapters'), path.join(root, 'original-chapters'));
  await fs.symlink(path.join(other, 'chapters'), path.join(root, 'chapters'), 'junction');
  const { call } = await connect(root);
  await expect(call('readChapter', chapter)).rejects.toThrow(/PATH_ESCAPE/);
}, 15000);

it('watches new nested candidate directories and subsequent candidate-only writes', async () => {
  const root = await temporaryBook();
  await initBookWorkspace({ bookRoot: root, title: 'SSE' });
  const studio = await startStudioServer({ bookRoot: root, host: '127.0.0.1', port: 0 });
  cleanups.push(studio.close);
  const events = await fetch(studio.url + '/api/events', { signal: AbortSignal.timeout(6500) });
  const reader = events.body!.getReader();
  cleanups.push(() => reader.cancel());
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await next()).toContain('event: connected');
  const dir = path.join(root, '.novel/edit-candidates/ch-001');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'test.md');
  await fs.writeFile(file, 'a');
  expect(await next()).toContain('event: update');
  await fs.writeFile(file, 'b');
  expect(await next()).toContain('event: update');
}, 10000);
