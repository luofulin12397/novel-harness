import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256String } from '../src/storage/hash.js';
import { DraftConflict, readDraft, saveDraft } from '../src/studio/drafts.js';

describe('Studio draft storage', () => {
  const chapterId = 'ch-001';
  const original = '\uFEFF---\r\nid: ch-001\r\n---\r\n\r\n# 第一章\r\n海风 🌊  \r\n';
  const baselineHash = sha256String(original);
  let root: string;
  let chapterPath: string;

  const input = (text: string, previousDraftHash: string | null = null) => ({
    chapterId, baselineHash, previousDraftHash, text,
  });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-drafts-'));
    chapterPath = path.join(root, 'chapters', `${chapterId}.md`);
    await fs.mkdir(path.dirname(chapterPath), { recursive: true });
    await fs.writeFile(chapterPath, original);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('round-trips exact UTF-8 Markdown without modifying the chapter', async () => {
    expect(await readDraft(root, chapterId)).toBeNull();
    const text = original + '\r\n新段落  \n末行';
    const draft = await saveDraft(root, input(text));
    expect(draft).toEqual({ chapterId, baselineHash, draftHash: sha256String(text), text,
      updatedAt: expect.any(String) });
    expect(await readDraft(root, chapterId)).toEqual(draft);
    expect(Buffer.from((await readDraft(root, chapterId))!.text)).toEqual(Buffer.from(text));
    expect(await fs.readFile(chapterPath)).toEqual(Buffer.from(original));
  });

  it('continues after the saved draft becomes the exact official text without reviving stale windows', async () => {
    const prior = await saveDraft(root,input(original+'正式版'));
    await fs.writeFile(chapterPath,prior.text);
    await expect(saveDraft(root,input('旧窗口',prior.draftHash))).rejects.toThrow(DraftConflict);
    const next = await saveDraft(root,{...input(prior.text+'新一轮',prior.draftHash),baselineHash:prior.draftHash});
    expect(next.baselineHash).toBe(prior.draftHash);
    expect(await fs.readFile(chapterPath,'utf8')).toBe(prior.text);
    await expect(saveDraft(root,{...input('其他窗口',prior.draftHash),baselineHash:prior.draftHash})).rejects.toThrow(DraftConflict);
  });

  it('admits only one competing edit based on the same version', async () => {
    const first = await saveDraft(root, input('第一稿'));
    const results = await Promise.allSettled([
      saveDraft(root, input('窗口 A', first.draftHash)),
      saveDraft(root, input('窗口 B', first.draftHash)),
    ]);
    const winner = results.find(result => result.status === 'fulfilled');
    const loser = results.find(result => result.status === 'rejected');
    expect(winner?.status).toBe('fulfilled');
    expect(loser?.status).toBe('rejected');
    if (winner?.status === 'fulfilled') expect(await readDraft(root, chapterId)).toEqual(winner.value);
    if (loser?.status === 'rejected') expect(loser.reason).toBeInstanceOf(DraftConflict);
    await expect(saveDraft(root, input('旧请求'))).rejects.toBeInstanceOf(DraftConflict);
  });

  it('admits only one competing first save', async () => {
    const results = await Promise.allSettled([
      saveDraft(root, input('窗口 A')),
      saveDraft(root, input('窗口 B')),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const loser = results.find(result => result.status === 'rejected');
    expect(loser?.status).toBe('rejected');
    if (loser?.status === 'rejected') expect(loser.reason).toBeInstanceOf(DraftConflict);
  });

  it('permits a no-op save of the current version', async () => {
    const first = await saveDraft(root, input('第一稿'));
    expect(await saveDraft(root, input(first.text, first.draftHash))).toEqual(first);
  });

  it('rejects a changed original and preserves both versions', async () => {
    const first = await saveDraft(root, input('工作稿'));
    const external = original + '\r\n外部修改';
    await fs.writeFile(chapterPath, external);
    await expect(saveDraft(root, input('过期请求', first.draftHash))).rejects.toBeInstanceOf(DraftConflict);
    await expect(saveDraft(root, { ...input('新基线请求', first.draftHash), baselineHash: sha256String(external) }))
      .rejects.toBeInstanceOf(DraftConflict);
    expect(await readDraft(root, chapterId)).toEqual(first);
    expect(await fs.readFile(chapterPath)).toEqual(Buffer.from(external));
  });

  it('backs up the previous version before replacing it', async () => {
    const first = await saveDraft(root, input('第一稿\r\n  '));
    const second = await saveDraft(root, input('第二稿', first.draftHash));
    const third = await saveDraft(root, input('第三稿', second.draftHash));
    const history = path.join(root, '.novel/studio/draft-history', chapterId);
    expect(JSON.parse(await fs.readFile(path.join(history, `${first.draftHash}.json`), 'utf8'))).toEqual(first);
    expect(JSON.parse(await fs.readFile(path.join(history, `${second.draftHash}.json`), 'utf8'))).toEqual(second);
    expect(await readDraft(root, chapterId)).toEqual(third);
  });

  it('leaves the prior complete version readable when replacement fails', async () => {
    const first = await saveDraft(root, input('第一稿'));
    const rename = fs.rename.bind(fs);
    const currentPath = path.join(root, '.novel/studio/drafts', `${chapterId}.json`);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === currentPath) throw new Error('simulated rename failure');
      await rename(from, to);
    });
    await expect(saveDraft(root, input('第二稿', first.draftHash))).rejects.toThrow('simulated rename failure');
    expect(await readDraft(root, chapterId)).toEqual(first);
    expect(JSON.parse(await fs.readFile(path.join(root, '.novel/studio/draft-history', chapterId,
      `${first.draftHash}.json`), 'utf8'))).toEqual(first);
  });

  it('does not replace the active version if backup creation fails', async () => {
    const first = await saveDraft(root, input('第一稿'));
    const history = path.join(root, '.novel/studio/draft-history');
    await fs.writeFile(history, 'blocking file');
    await expect(saveDraft(root, input('第二稿', first.draftHash))).rejects.toThrow();
    expect(await readDraft(root, chapterId)).toEqual(first);
  });

  it('rejects arbitrary paths and malformed request bodies', async () => {
    for (const unsafe of ['../ch-001', 'nested/ch-001', 'nested\\ch-001', 'ch-001:stream', '..', '']) {
      await expect(readDraft(root, unsafe)).rejects.toThrow();
      await expect(saveDraft(root, { ...input('x'), chapterId: unsafe })).rejects.toThrow();
    }
    await expect(saveDraft(root, { ...input('x'), path: chapterPath })).rejects.toThrow();
    await expect(saveDraft(root, { ...input('x'), baselineHash: 'invalid' })).rejects.toThrow();
    await expect(saveDraft(root, { ...input('x'), previousDraftHash: '' })).rejects.toThrow();
    await expect(saveDraft(root, { ...input('x'), text: '\uD800' })).rejects.toThrow();
    expect(await readDraft(root, chapterId)).toBeNull();
    expect(await fs.readFile(chapterPath)).toEqual(Buffer.from(original));
  });

  it('refuses a redirected draft directory outside the book', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-drafts-outside-'));
    try {
      await fs.mkdir(path.join(root, '.novel/studio'), { recursive: true });
      await fs.symlink(outside, path.join(root, '.novel/studio/drafts'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(readDraft(root, chapterId)).rejects.toThrow();
      await expect(saveDraft(root, input('第一稿'))).rejects.toThrow();
      expect(await fs.readdir(outside)).toEqual([]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses to read or overwrite corrupted drafts', async () => {
    const first = await saveDraft(root, input('第一稿'));
    const currentPath = path.join(root, '.novel/studio/drafts', `${chapterId}.json`);
    for (const malformed of ['{broken', JSON.stringify({ ...first, text: 'tampered' })]) {
      await fs.writeFile(currentPath, malformed);
      await expect(readDraft(root, chapterId)).rejects.toThrow();
      await expect(saveDraft(root, input('第二稿', first.draftHash))).rejects.toThrow();
      expect(await fs.readFile(currentPath, 'utf8')).toBe(malformed);
    }
    const malformedBytes = Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    await fs.writeFile(currentPath, malformedBytes);
    await expect(readDraft(root, chapterId)).rejects.toThrow('not valid UTF-8');
    expect(await fs.readFile(currentPath)).toEqual(malformedBytes);
  });
});
