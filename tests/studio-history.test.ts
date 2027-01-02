import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initBookWorkspace, sha256String } from '../src/index.js';
import { revisionStatus } from '../src/domain/edit-permission.js';
import { DraftConflict, listHistory, previewHistory, readDraft, restoreHistory, saveDraft } from '../src/studio/drafts.js';

const chapterId = 'ch-001';
const original = '\uFEFF甲🐋乙\r\n  ';
const prior = original.replace('🐋', '🐬');
const baselineHash = sha256String(original);
const hash = sha256String(prior);
const request = { chapterId, baselineHash, hash, previousDraftHash: null, kind: 'committed' };
let root: string;
const file = (name: string) => path.join(root, name);
const chapter = 'chapters/ch-001.md';
const history = '.novel/studio/draft-history/ch-001/';
const baselines = '.novel/baselines/ch-001/';

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-history-'));
  await initBookWorkspace({ bookRoot: root, title: '历史' });
  await fs.writeFile(file(chapter), original);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function drafts() {
  const first = await saveDraft(root, { chapterId, baselineHash, previousDraftHash: null, text: prior });
  const second = await saveDraft(root, { chapterId, baselineHash, previousDraftHash: first.draftHash, text: '当前稿' });
  return { ...request, kind: 'draft', previousDraftHash: second.draftHash };
}

it('backs up a divergent draft before restarting from exact official bytes and keeps it read-only', async () => {
  const old = await saveDraft(root,{chapterId,baselineHash,previousDraftHash:null,text:'旧稿🐋'});
  const restart = {chapterId,action:'restartFromOriginal',baselineHash:hash,previousDraftHash:old.draftHash};
  await expect(saveDraft(root,{...restart,baselineHash})).rejects.toThrow(DraftConflict);
  await fs.writeFile(file(chapter),prior);
  await expect(saveDraft(root,{...restart,baselineHash})).rejects.toThrow(DraftConflict);
  await expect(saveDraft(root,{...restart,previousDraftHash:baselineHash})).rejects.toThrow(DraftConflict);
  await expect(saveDraft(root,{...restart,text:'不能夹带替换内容'})).rejects.toThrow();
  expect(await readDraft(root,chapterId)).toEqual(old);
  const results = await Promise.allSettled([saveDraft(root,restart),saveDraft(root,restart)]);
  expect(results.filter(r=>r.status === 'fulfilled')).toHaveLength(1);
  expect(await readDraft(root,chapterId)).toMatchObject({text:prior,baselineHash:hash,draftHash:hash});
  expect(JSON.parse(await fs.readFile(file(history+old.draftHash+'.json'),'utf8'))).toEqual(old);
  expect((await listHistory(root,chapterId)).versions).toContainEqual(expect.objectContaining({hash:old.draftHash}));
  const preview = {chapterId,baselineHash:hash,previousDraftHash:hash,kind:'draft',hash:old.draftHash};
  expect(await previewHistory(root,preview)).toMatchObject({current:prior,selected:old.text,readOnly:true});
  await expect(restoreHistory(root,preview)).rejects.toThrow(DraftConflict);
  await expect(saveDraft(root,{chapterId,baselineHash,previousDraftHash:old.draftHash,text:'旧窗口'})).rejects.toThrow(DraftConflict);
  await saveDraft(root,{chapterId,baselineHash:hash,previousDraftHash:hash,text:prior+'续写'});
  expect(await fs.readFile(file(chapter))).toEqual(Buffer.from(prior));
  await expect(previewHistory(root,preview)).rejects.toThrow(DraftConflict);
});

it('keeps both baselines when identical draft bytes recur after a restart', async () => {
  const text = '相同的稿子';
  const first = await saveDraft(root,{chapterId,baselineHash,previousDraftHash:null,text});
  await fs.writeFile(file(chapter),prior);
  await saveDraft(root,{chapterId,action:'restartFromOriginal',baselineHash:hash,previousDraftHash:first.draftHash});
  const copy = await saveDraft(root,{chapterId,baselineHash:hash,previousDraftHash:hash,text});
  const next = await saveDraft(root,{chapterId,baselineHash:hash,previousDraftHash:copy.draftHash,text:'第三稿'});
  const versions = (await listHistory(root,chapterId)).versions;
  expect(versions.filter(v=>v.hash === first.draftHash)).toHaveLength(1);
  expect(JSON.parse(await fs.readFile(file(history+first.draftHash+'.json'),'utf8'))).toEqual(first);
  const selection = {chapterId,kind:'draft',baselineHash:hash,previousDraftHash:next.draftHash,hash:first.draftHash};
  expect(await restoreHistory(root,selection)).toMatchObject({draft:{text,baselineHash:hash}});
});

it('shows committed history during a draft conflict without granting restore permission', async () => {
  await fs.writeFile(file(chapter),prior);
  const old = await saveDraft(root,{chapterId,baselineHash:hash,previousDraftHash:null,text:'不同意的改稿'});
  await fs.writeFile(file(chapter),original);
  await committed();
  const selection = {...request,previousDraftHash:old.draftHash};
  expect(await previewHistory(root,selection)).toMatchObject({selected:prior,readOnly:true});
  await expect(restoreHistory(root,selection)).rejects.toBeInstanceOf(DraftConflict);
  expect(await readDraft(root,chapterId)).toEqual(old);
  expect(await revisionStatus(root,chapterId)).toBeNull();
});

it('retains the divergent draft if its backup cannot be created', async () => {
  const old = await saveDraft(root,{chapterId,baselineHash,previousDraftHash:null,text:'不可丢失'});
  await fs.writeFile(file(chapter),prior);
  await fs.writeFile(file('.novel/studio/draft-history'),'blocked');
  await expect(saveDraft(root,{chapterId,baselineHash:hash,previousDraftHash:old.draftHash,
    action:'restartFromOriginal'})).rejects.toThrow();
  expect(await readDraft(root,chapterId)).toEqual(old);
  expect(await fs.readFile(file(chapter),'utf8')).toBe(prior);
});

it('previews possible impact without writing, then saves a reversible working copy', async () => {
  const input = await drafts();
  await fs.writeFile(file('chapters/ch-010.md'), '后章');
  await fs.writeFile(file('chapters/ch-002.md'), '后章');
  const gates = await fs.readFile(file('.novel/gates.json'));
  expect(await listHistory(root, chapterId)).toEqual({
    chapterId, baselineHash, previousDraftHash: input.previousDraftHash,
    versions: [{ kind: 'draft', hash, updatedAt: expect.any(String), bytes: Buffer.byteLength(prior) }],
  });
  expect(await previewHistory(root, input)).toMatchObject({
    current: '当前稿', selected: prior, affected: ['ch-002', 'ch-010'], impact: 'pending',
  });
  expect((await readDraft(root, chapterId))?.text).toBe('当前稿');
  expect(await restoreHistory(root, input)).toMatchObject({ kind: 'draft', draft: { text: prior } });
  expect((await readDraft(root, chapterId))?.text).toBe(prior);
  expect((await listHistory(root, chapterId)).versions.map(v => v.hash)).toEqual([input.previousDraftHash]);
  expect(await fs.readFile(file(chapter), 'utf8')).toBe(original);
  expect(await fs.readFile(file('.novel/gates.json'))).toEqual(gates);
});

it('rejects invalid inputs, stale requests, swapped backups and failed backup writes', async () => {
  const input = await drafts();
  await previewHistory(root, input);
  for (const invalid of [{ path: chapter }, { hash: '../x' }, { chapterId: '../x' }, { kind: 'other' }]) {
    await expect(restoreHistory(root, { ...input, ...invalid })).rejects.toThrow();
  }
  await expect(restoreHistory(root, { ...input, previousDraftHash: null })).rejects.toBeInstanceOf(DraftConflict);
  await fs.writeFile(file(chapter), '外部改写');
  await expect(restoreHistory(root, input)).rejects.toBeInstanceOf(DraftConflict);
  await fs.writeFile(file(chapter), original);
  const fail = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('backup failed'));
  await expect(restoreHistory(root, input)).rejects.toThrow('backup failed');
  fail.mockRestore();
  await fs.copyFile(file('.novel/studio/drafts/ch-001.json'), file(history + hash + '.json'));
  await expect(restoreHistory(root, input)).rejects.toThrow();
  expect((await readDraft(root, chapterId))?.text).toBe('当前稿');
});

async function committed() {
  const now = new Date().toISOString();
  const gate = { targetId: chapterId, targetType: 'chapter', status: 'approved', retryCount: 0,
    updatedAt: now, committedDeltaHash: 'delta', sourceHashes: { [chapter]: baselineHash } };
  await fs.writeFile(file('.novel/gates.json'), JSON.stringify({
    gates: { [chapterId]: gate }, baselines: { [chapterId]: { hash: baselineHash } },
  }));
  await fs.mkdir(file(baselines), { recursive: true });
  for (const text of [prior, original]) {
    const version = sha256String(text);
    await fs.writeFile(file(baselines + version + '.md'), text);
    await fs.appendFile(file('.novel/audit.jsonl'), JSON.stringify({
      action: 'stage.commit', target: chapterId, timestamp: now,
      details: { sourceHashes: { [chapter]: version }, committedDeltaHash: 'delta' },
    }) + '\n');
  }
  return gate;
}

it('only restores receipted bytes to a narrow candidate and never overwrites an active revision', async () => {
  const gate = await committed();
  const fake = sha256String('unpublished');
  await fs.writeFile(file(baselines + fake + '.md'), 'unpublished');
  expect((await listHistory(root, chapterId)).versions).toMatchObject([{ kind: 'committed', hash }]);
  await expect(restoreHistory(root, { ...request, hash: fake })).rejects.toThrow();
  expect(await previewHistory(root, request)).toMatchObject({ current: original, selected: prior, impact: 'pending' });
  expect(await revisionStatus(root, chapterId)).toBeNull();
  expect(await restoreHistory(root, request)).toMatchObject({ kind: 'committed', candidateHash: hash });
  const candidate = await revisionStatus(root, chapterId);
  expect(candidate).toMatchObject({ valid: true, candidate: prior, ranges: [[6, 10]] });
  await expect(restoreHistory(root, request)).rejects.toThrow();
  expect(await revisionStatus(root, chapterId)).toEqual(candidate);
  expect(JSON.parse(await fs.readFile(file('.novel/gates.json'), 'utf8')).gates[chapterId]).toEqual(gate);
  expect(await fs.readFile(file(chapter), 'utf8')).toBe(original);
});

it('rolls back failed audit writes and rechecks corrupted historical bytes after preview', async () => {
  await committed();
  await previewHistory(root, request);
  vi.spyOn(fs, 'appendFile').mockRejectedValueOnce(new Error('audit failed'));
  await expect(restoreHistory(root, request)).rejects.toThrow('audit failed');
  expect(await revisionStatus(root, chapterId)).toBeNull();
  await fs.writeFile(file(baselines + hash + '.md'), 'tampered');
  await expect(restoreHistory(root, request)).rejects.toThrow();
  expect(await revisionStatus(root, chapterId)).toBeNull();
  expect(await fs.readFile(file(chapter), 'utf8')).toBe(original);
});
