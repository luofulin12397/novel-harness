import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { initBookWorkspace, sha256File, acquireWorkspaceLock } from '../src/index.js';
import { invoke, signOff } from './review-helper.js';
import { reviewPreview, selectCandidate } from '../src/studio/review.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const id = 'ch-001',
  stage = ['stage', 'submit', '--chapter', id],
  commit = ['stage', 'commit', '--chapter', id];
const text = '甲🐋乙\r\n同段\r\n中段\r\n同段\r\n' + '桥'.repeat(2600);
const revised = text.replace('🐋', '鲸鱼');
const edit = JSON.stringify([{ start: 3, end: 7, text: '鲸鱼' }]);
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'novel-edit-'));
  roots.push(root);
  await initBookWorkspace({ bookRoot: root, title: '修订' });
  const file = root + '/chapters/' + id + '.md';
  await fs.writeFile(file, text);
  const hash = await sha256File(file);
  const cli = (...args: string[]) => invoke(root, ...args);
  const delta = root + '/delta.json';
  await fs.writeFile(
    delta,
    JSON.stringify({
      chapterId: id,
      sceneDeltas: [
        {
          sceneId: 's1',
          storyTime: { era: 'now', day: 1, slot: 1, orderKey: 't1' },
          mutations: [{ type: 'world.fact', key: 'bridge', value: true, evidenceQuote: '中段' }],
        },
      ],
    }),
  );
  const submit = () => cli(...stage, '--file', delta);
  const ep = (op: string, ...args: string[]) => cli('edit-permission', op, '--chapter', id, ...args);
  const lock = (...args: string[]) =>
    ep(
      'lock',
      '--ranges',
      '[[0,10]]',
      '--baseline-hash',
      hash,
      '--actor',
      '作者',
      '--reason',
      '修改称谓',
      ...args,
    );
  expect((await submit()).code).toBe(0);
  await signOff(root, id);
  expect((await cli(...commit)).code).toBe(0);
  return { root, file, hash, cli, submit, ep, lock };
}
it('binds a Studio choice to one submission and its committed receipt', async () => {
  const { root, cli, file, ep, lock, submit } = await setup();
  const { data } = await lock();
  await fs.writeFile(data.candidatePath, revised);
  await ep('verify', '--replacements', edit);
  const preview = () => reviewPreview(root, id);
  const select = async () => selectCandidate(root, (await preview()).candidate!.version);
  const first = await select();
  const send = (choice: string) => cli(...stage, '--file', root + '/delta.json', '--choice', choice);
  expect((await submit()).code).toBe(4);
  expect((await send('wrong')).code).toBe(4);
  await fs.writeFile(data.candidatePath, text);
  expect((await send(first.id)).code).toBe(4);
  await fs.writeFile(data.candidatePath, revised);
  const { reviewChapter } = await import('../src/domain/review.js');
  await reviewChapter(root,'record',{chapter:id,dimension:'reader',severity:'info',quote:'鲸鱼',message:'保留意象'});
  expect((await send(first.id)).code).toBe(4);
  const choice = await select();
  expect(choice.id).not.toBe(first.id);
  const auditFailure = vi.spyOn(fs,'appendFile').mockRejectedValueOnce(new Error('audit unavailable'));
  try {
    expect((await send(choice.id)).code).not.toBe(0);
    expect(auditFailure).toHaveBeenCalled();
  } finally { auditFailure.mockRestore(); }
  expect((await preview()).candidate?.choice?.id).toBe(choice.id);
  const sent = await send(choice.id);
  expect(sent.code).toBe(0);
  expect(sent.data.submission.choiceId).toBe(choice.id);
  expect((await preview()).submission).toEqual(sent.data.submission);
  expect((await send(choice.id)).code).toBe(4);
  expect((await submit()).code).toBe(4);
  expect(await fs.readFile(file,'utf8')).toBe(text);
  const copy = (await cli('review','reader','--chapter',id)).data;
  const ack = (role: string, session: string, hash = copy.contentHash, submission = copy.submissionId, round?: string) =>
    cli('review','acknowledge','--chapter',id,'--role',role,'--session-id',session,
      '--expected-content-hash',hash,'--expected-submission-id',submission,...(round ? ['--round',round] : []));
  const finalize = (...args: string[]) => cli('review','finalize','--chapter',id,'--complete','consistency,reader,delta',...args);
  expect((await finalize()).data.error.code).toBe('REVIEW_RECEIPTS_REQUIRED');
  expect((await ack('reader',' ')).code).toBe(4);
  expect((await ack('reader','reader-run',copy.contentHash,'old')).data.error.code).toBe('REVIEW_VERSION_CONFLICT');
  expect((await ack('reader','reader-run','wrong')).data.error.code).toBe('REVIEW_VERSION_CONFLICT');
  const reader = await ack('reader','reader-run');
  expect(reader.code).toBe(0);
  expect((await preview()).evidence.missingRoles).toEqual(['consistency']);
  expect(JSON.stringify(await preview())).not.toContain('reader-run');
  expect((await ack('consistency',' reader-run ')).code).toBe(4);
  expect((await finalize()).code).toBe(4);
  expect((await ack('consistency','other-run')).code).toBe(0);
  const style = root + '/style_guide.md';
  const saved = await fs.readFile(style);
  try {
    await fs.appendFile(style,'改变叙事人称');
    const drifted = await preview();
    expect(drifted.evidence.missingRoles).toBeNull();
    expect(drifted.candidate?.submissionId).toBeFalsy();
    expect((await finalize()).data.error.code).toBe('CONTEXT_DRIFT');
  } finally {
    await fs.writeFile(style,saved);
  }
  expect((await finalize('--round','2')).code).toBe(4);
  expect(await ack('reader','reader-run')).toEqual(reader);
  expect((await cli('review','record','--chapter',id,'--round','2','--dimension','reader',
    '--severity','info','--quote','鲸鱼','--message','第二轮保留意象')).code).toBe(0);
  expect((await preview()).evidence.missingRoles).toEqual(['reader','consistency']);
  expect((await ack('reader','reader-run')).data.error.code).toBe('INVALID_ROUND');
  expect((await ack('reader','reader-run',undefined,undefined,'1')).code).toBe(4);
  expect((await ack('reader','reader-next',undefined,undefined,'2')).code).toBe(0);
  expect((await ack('consistency','other-next',undefined,undefined,'2')).code).toBe(0);
  await signOff(root,id);
  expect((await ack('reader','reader-next',undefined,undefined,'2')).code).toBe(0);
  expect((await preview()).evidence.missingRoles).toEqual([]);
  expect((await cli(...commit)).code).toBe(0);
  expect((await cli(...commit)).code).toBe(4);
  expect(await fs.readFile(file,'utf8')).toBe(revised);
  expect((await preview()).lastCommit).toMatchObject({submission:sent.data.submission});
  await fs.appendFile(file,'未经提交');
  expect((await preview()).lastCommit).toBeNull();
});
it('rejects post-edit authorization, swapped originals and a second lock', async () => {
  const { file, lock, submit, ep } = await setup();
  await fs.writeFile(file, revised);
  expect((await lock()).data.error.code).toBe('BASELINE_DRIFT');
  expect((await submit()).code).toBe(4);
  await fs.writeFile(file, text);
  const locked = await lock();
  expect(locked.code).toBe(0);
  expect((await lock()).code).toBe(4);
  await fs.writeFile(file, revised);
  expect((await ep('verify')).data.error.code).toBe('BASELINE_DRIFT');
  expect(await fs.readFile(locked.data.baselinePath, 'utf8')).toBe(text);
});
it('rebuilds the entire candidate, rejecting duplicated, reordered or inserted protected bytes', async () => {
  const { file, ep, lock, submit } = await setup();
  const locked = await lock();
  expect(locked.code).toBe(0);
  for (const bad of [
    revised.replace('中段', '中段插入'),
    revised.replace('同段', '篡改') + '同段',
    revised.replace('同段\r\n中段', '中段\r\n同段'),
    revised.replace('乙', '乙插入'),
    revised.replace('\r\n', '\n'),
    revised.replace('中段', '同段'),
  ]) {
    await fs.writeFile(locked.data.candidatePath, bad);
    expect((await ep('verify', '--replacements', edit)).data.error.code).toBe('EDIT_OUT_OF_BOUNDS');
    expect((await submit()).code).toBe(4);
    expect(await fs.readFile(file, 'utf8')).toBe(text);
  }
});
it('narrows only to strict subsets and freezes withdrawn bytes at the baseline', async () => {
  const { lock, ep } = await setup();
  const { data, code } = await lock();
  expect(code).toBe(0);
  await fs.writeFile(data.candidatePath, revised);
  expect((await ep('verify', '--replacements', edit)).code).toBe(0);
  const narrow = (ranges: string) => ep('narrow', '--ranges', ranges);
  for (const ranges of ['[[0,10]]', '[[0,3],[3,10]]', '[[0,12]]', '[[0,3]]'])
    expect((await narrow(ranges)).code).toBe(4);
  expect((await narrow('[[3,7]]')).code).toBe(0);
  expect((await narrow('[[0,7]]')).code).toBe(4);
  expect((await ep('verify')).code).toBe(0);
});
it('cancels a staged candidate, rejects replay and requires explicit reauthorization', async () => {
  const { root, cli, file, ep, lock, submit } = await setup();
  const { data, code } = await lock();
  expect(code).toBe(0);
  await fs.writeFile(data.candidatePath, revised);
  await ep('verify', '--replacements', edit);
  expect((await submit()).code).toBe(0);
  await signOff(root, id);
  expect((await ep('clear', '--actor', '作者', '--reason', '取消改稿')).code).toBe(0);
  expect(await fs.readFile(file, 'utf8')).toBe(text);
  await expect(fs.stat(data.candidatePath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await cli(...commit)).code).toBe(4);
  expect((await submit()).code).toBe(4);
  expect((await lock()).code).toBe(4);
  expect((await lock('--reauthorize', data.permissionId)).code).toBe(0);
  expect((await cli(...commit)).code).toBe(4);
  expect(await fs.readFile(root + '/.novel/audit.jsonl', 'utf8')).toContain('edit-permission.clear');
});
it('rechecks after waiting for the commit lock, preserves ledgers on error and consumes exactly once', async () => {
  const { root, cli, file, hash, ep, lock, submit } = await setup();
  const { data, code } = await lock();
  expect(code).toBe(0);
  await fs.writeFile(data.candidatePath, revised);
  expect((await ep('verify', '--replacements', edit)).code).toBe(0);
  expect((await submit()).code).toBe(0);
  expect((await cli('lint', '--chapter', id)).code).toBe(0);
  await signOff(root, id);
  const latest = root + '/.novel/state/materialized/latest.json';
  const before = await sha256File(latest);
  const guard = await acquireWorkspaceLock(root);
  const pending = cli(...commit);
  try {
    await new Promise((r) => setTimeout(r, 60));
    await fs.appendFile(data.candidatePath, '篡改');
  } finally {
    await guard.release();
  }
  expect((await pending).data.error.code).toBe('EDIT_OUT_OF_BOUNDS');
  expect(await sha256File(latest)).toBe(before);
  expect(await sha256File(file)).toBe(hash);
  await fs.writeFile(data.candidatePath, revised);
  const done = await cli(...commit);
  expect(done.code, JSON.stringify(done.data)).toBe(0);
  expect(await fs.readFile(file, 'utf8')).toBe(revised);
  expect(await fs.readFile(data.baselinePath, 'utf8')).toBe(text);
  expect((await ep('verify')).code).toBe(4);
  expect((await submit()).code).toBe(4);
  expect((await lock()).code).toBe(4);
  expect((await cli(...commit)).code).toBe(4);
});

it('never overrides out-of-bounds bytes even with an explicit quality override', async () => {
  const { cli, ep, lock, submit, file } = await setup();
  const { data } = await lock();
  await fs.writeFile(data.candidatePath, revised);
  expect((await ep('verify', '--replacements', edit)).code).toBe(0);
  expect((await submit()).code).toBe(0);
  const finding = await cli(
    'review',
    'record',
    '--chapter',
    id,
    '--dimension',
    'reader',
    '--severity',
    'blocking',
    '--message',
    '断裂',
    '--quote',
    '鲸鱼',
  );
  expect(finding.code).toBe(0);
  const review = await cli('review', 'finalize', '--chapter', id, '--complete', 'consistency,reader,delta');
  expect(review.data.verdict).toBe('revise');
  const approve = () =>
    cli(
      'gate',
      'approve',
      '--target',
      id,
      '--actor',
      '作者',
      '--reason',
      '保留',
      '--review-id',
      review.data.id,
      '--override',
      finding.data.id,
    );
  await fs.appendFile(data.candidatePath, '越界');
  expect((await approve()).data.error.code).toBe('EDIT_OUT_OF_BOUNDS');
  await fs.writeFile(data.candidatePath, revised);
  expect((await approve()).code).toBe(0);
  await fs.appendFile(data.candidatePath, '越界');
  expect((await cli(...commit)).data.error.code).toBe('EDIT_OUT_OF_BOUNDS');
  expect(await fs.readFile(file, 'utf8')).toBe(text);
});
it('restores the chapter, grant and candidate on late commit failure and permits a retry', async () => {
  const { root, cli, ep, lock, submit, file } = await setup();
  const { data } = await lock();
  await fs.writeFile(data.candidatePath, revised);
  expect((await ep('verify', '--replacements', edit)).code).toBe(0);
  expect((await submit()).code).toBe(0);
  await signOff(root, id);
  const audit = root + '/.novel/audit.jsonl';
  const before = await sha256File(audit);
  const unlink = fs.unlink;
  let injected = false;
  const spy = vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
    if (path.basename(String(file)) === 'ch-001.delta.json') {
      injected = true;
      throw Error('late commit failure');
    }
    return unlink(file);
  });
  try {
    expect((await cli(...commit)).code).not.toBe(0);
  } finally {
    spy.mockRestore();
  }
  expect(injected).toBe(true);
  expect(await sha256File(audit)).toBe(before);
  expect(await fs.readFile(file, 'utf8')).toBe(text);
  expect(await fs.readFile(data.candidatePath, 'utf8')).toBe(revised);
  expect((await ep('verify')).code).toBe(0);
  expect((await cli(...commit)).code).toBe(0);
});
it('reports committed hashes and refuses modified permission records or baseline bytes', async () => {
  const { root, hash, cli, ep, lock } = await setup();
  const { data } = await lock();
  expect((await cli('status')).data.baselines[id].hash).toBe(hash);
  const record = root + '/.novel/edit-permissions/' + id + '.json';
  const prior = await fs.readFile(record);
  await fs.appendFile(record, ' ');
  expect((await ep('verify')).data.error.code).toBe('EDIT_PERMISSION_DRIFT');
  await fs.writeFile(record, prior);
  await fs.appendFile(data.baselinePath, '改');
  expect((await ep('verify')).data.error.code).toBe('BASELINE_DRIFT');
});
it('bootstraps a legacy baseline only from bytes matching the last commit receipt', async () => {
  const { root, file, hash, lock } = await setup();
  const gates = root + '/.novel/gates.json';
  const ledger = JSON.parse(await fs.readFile(gates, 'utf8'));
  delete ledger.baselines;
  await fs.unlink(root + '/.novel/baselines/' + id + '/' + hash + '.md');
  await fs.writeFile(file, revised);
  ledger.gates[id].sourceHashes['chapters/' + id + '.md'] = await sha256File(file);
  await fs.writeFile(gates, JSON.stringify(ledger));
  expect((await lock()).data.error.code).toBe('BASELINE_DRIFT');
  await fs.writeFile(file, text);
  const result = await lock();
  expect(result.code).toBe(0);
  expect(await sha256File(result.data.baselinePath)).toBe(hash);
});
