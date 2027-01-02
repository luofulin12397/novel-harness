import fs from 'node:fs/promises';
import { z } from 'zod';
import { editPermission } from '../domain/edit-permission.js';
import { compareChapterOrder } from '../domain/foreshadow.js';
import { AuditEntrySchema } from '../schemas/index.js';
import { assertSafeId, atomicWriteJson, readJsonl, resolveWithinBookRoot, sha256String, withWorkspaceLock, WORKSPACE_PATHS } from '../storage/index.js';

const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const TextSchema = z.string().refine(text => Buffer.from(text, 'utf8').toString('utf8') === text, {
  message: 'Draft text must be valid UTF-8',
});
const SaveDraftSchema = z.object({
  chapterId: z.string(),
  baselineHash: HashSchema,
  previousDraftHash: HashSchema.nullable(),
  text: TextSchema,
}).strict();
const DraftRequestSchema = z.union([SaveDraftSchema, SaveDraftSchema.omit({ text: true }).extend({
  previousDraftHash: HashSchema,
  action: z.literal('restartFromOriginal'),
}).strict()]);
const DraftSchema = SaveDraftSchema.omit({ previousDraftHash: true }).extend({
  draftHash: HashSchema,
  updatedAt: z.string().datetime(),
});

export type Draft = z.infer<typeof DraftSchema>;

export class DraftConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftConflict';
  }
}

function chapterIdForPath(chapterId: string): string {
  const id = assertSafeId(chapterId, 'chapterId');
  if (id !== chapterId || /[<>:"|?*\x00-\x1f]/.test(id) || id.endsWith('.') ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id)) {
    throw new Error('Invalid chapterId');
  }
  return id;
}

function draftPath(root: string, chapterId: string): string {
  return resolveWithinBookRoot(root, `.novel/studio/drafts/${chapterId}.json`);
}

async function readDraftFile(file: string, chapterId: string): Promise<Draft | null> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const raw = bytes.toString('utf8');
  if (!Buffer.from(raw, 'utf8').equals(bytes)) throw new Error('Draft data is not valid UTF-8');
  const draft = DraftSchema.parse(JSON.parse(raw));
  if (draft.chapterId !== chapterId || sha256String(draft.text) !== draft.draftHash) {
    throw new Error('Draft data failed integrity validation');
  }
  return draft;
}

export async function readDraft(root: string, chapterId: string): Promise<Draft | null> {
  const id = chapterIdForPath(chapterId);
  return readDraftFile(draftPath(root, id), id);
}

export async function saveDraft(root: string, input: unknown): Promise<Draft> {
  const request = DraftRequestSchema.parse(input);
  return withWorkspaceLock(root, async () => {
    const { current, bytes, diverged } = await checkVersions(root, request);
    if ('action' in request) {
      if (!diverged) throw new DraftConflict('Draft is not in conflict');
      return replaceDraft(root, request.chapterId, request.baselineHash, current, decode(bytes));
    }
    if (diverged) throw new DraftConflict('Draft was created from a different original');
    return replaceDraft(root, request.chapterId, request.baselineHash, current, request.text);
  });
}

async function readCurrent(root: string, chapterId: string) {
  const file = resolveWithinBookRoot(root, `chapters/${chapterIdForPath(chapterId)}.md`);
  const bytes = await fs.readFile(file).catch(err => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new DraftConflict('Original chapter no longer exists');
    throw err;
  });
  const current = await readDraft(root, chapterId);
  return { bytes, current, baselineHash: sha256String(bytes), previousDraftHash: current?.draftHash ?? null };
}

type Version = Pick<z.infer<typeof SaveDraftSchema>, 'chapterId' | 'baselineHash' | 'previousDraftHash'>;

async function checkVersions(root: string, request: Version) {
  const state = await readCurrent(root, request.chapterId);
  if (state.baselineHash !== request.baselineHash) throw new DraftConflict('Original chapter has changed');
  if (state.previousDraftHash !== request.previousDraftHash) throw new DraftConflict('Draft version has changed');
  // 已提交的工作稿与当前正文逐字相同时，可从新正文续写。旧窗口仍须通过上面的双版本检查。
  const diverged = !!state.current && state.current.baselineHash !== request.baselineHash &&
    state.current.draftHash !== state.baselineHash;
  return { ...state, diverged };
}

function backupPath(root: string, chapterId: string, hash: string, baseline?: string) {
  const name = baseline ? hash + '.' + baseline : hash;
  return resolveWithinBookRoot(root, `.novel/studio/draft-history/${chapterId}/${name}.json`);
}

async function replaceDraft(root: string, chapterId: string, baselineHash: string, current: Draft | null, text: string) {
  if (current?.text === text) return current;

  if (current) {
    let backup = backupPath(root, chapterId, current.draftHash);
    let saved = await readDraftFile(backup, chapterId);
    // 同一份文字可能在多个正文版本下保存。保留旧备份，另存新基线的恢复凭据。
    if (saved && saved.text === current.text && saved.baselineHash !== current.baselineHash) {
      backup = backupPath(root, chapterId, current.draftHash, current.baselineHash);
      saved = await readDraftFile(backup, chapterId);
    }
    if (!saved) await atomicWriteJson(backup, current);
    const verified = saved ?? await readDraftFile(backup, chapterId);
    if (verified?.text !== current.text || verified.baselineHash !== current.baselineHash) {
      throw new Error('Draft backup failed integrity validation');
    }
  }

  const draft: Draft = {
    chapterId,
    baselineHash,
    draftHash: sha256String(text),
    text,
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteJson(draftPath(root, chapterId), draft);
  return draft;
}

const HistorySchema = SaveDraftSchema.omit({ text: true }).extend({
  kind: z.enum(['draft', 'committed']),
  hash: HashSchema,
}).strict();
type HistoryRequest = z.infer<typeof HistorySchema>;
export type HistoryVersion = Pick<HistoryRequest, 'kind' | 'hash'> & { updatedAt: string; bytes: number };

async function directory(root: string, dir: string) {
  return fs.readdir(resolveWithinBookRoot(root, dir)).catch(err => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  });
}

async function receipts(root: string, chapterId: string) {
  const result = new Map<string, string>();
  const log = await readJsonl(resolveWithinBookRoot(root, WORKSPACE_PATHS.audit), AuditEntrySchema);
  for (const entry of log) {
    if (entry.action !== 'stage.commit' || entry.target !== chapterId || !entry.details?.committedDeltaHash) continue;
    const sources = entry.details.sourceHashes as Record<string, unknown> | undefined;
    const hash = HashSchema.safeParse(sources?.[`chapters/${chapterId}.md`]);
    if (hash.success) result.set(hash.data, new Date(entry.timestamp).toISOString());
  }
  return result;
}

async function backupDraft(root: string, chapterId: string, hash: string, baselineHash: string) {
  const draft = await readDraftFile(backupPath(root, chapterId, hash), chapterId);
  if (draft?.draftHash !== hash) throw new DraftConflict('Draft backup missing or changed');
  if (draft.baselineHash !== baselineHash) {
    const match = await readDraftFile(backupPath(root, chapterId, hash, baselineHash), chapterId);
    if (match) {
      if (match.draftHash !== hash || match.baselineHash !== baselineHash)
        throw new DraftConflict('Draft backup changed');
      return match;
    }
  }
  return draft;
}

function decode(bytes: Buffer) {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new DraftConflict('Invalid UTF-8 chapter');
  return text;
}

async function committedText(root: string, chapterId: string, hash: string) {
  const path = resolveWithinBookRoot(root, `.novel/baselines/${chapterId}/${hash}.md`);
  const bytes = await fs.readFile(path);
  if (sha256String(bytes) !== hash) throw new DraftConflict('Committed backup changed');
  return decode(bytes);
}

export async function listHistory(root: string, chapterId: string) {
  return withWorkspaceLock(root, async () => {
    const { baselineHash, previousDraftHash } = await readCurrent(root, chapterId);
    const versions: HistoryVersion[] = [];
    for (const name of await directory(root, `.novel/studio/draft-history/${chapterId}`)) {
      const hash = /^([a-f0-9]{64})\.json$/.exec(name)?.[1];
      if (!hash || hash === previousDraftHash) continue;
      const draft = await backupDraft(root, chapterId, hash, baselineHash);
      versions.push({ kind: 'draft', hash, updatedAt: draft.updatedAt, bytes: Buffer.byteLength(draft.text) });
    }
    const published = await receipts(root, chapterId);
    for (const name of await directory(root, `.novel/baselines/${chapterId}`)) {
      const hash = /^([a-f0-9]{64})\.md$/.exec(name)?.[1];
      if (!hash || hash === baselineHash) continue;
      const updatedAt = published.get(hash);
      if (!updatedAt) continue;
      const text = await committedText(root, chapterId, hash);
      versions.push({ kind: 'committed', hash, updatedAt, bytes: Buffer.byteLength(text) });
    }
    versions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { chapterId, baselineHash, previousDraftHash, versions };
  });
}

async function selection(root: string, request: HistoryRequest) {
  const { chapterId, hash, baselineHash } = request;
  const { current, bytes, diverged } = await checkVersions(root, request);
  if (request.kind === 'draft') {
    const draft = await backupDraft(root, chapterId, hash, baselineHash);
    return { draft: current, current: current?.text ?? decode(bytes), selected: draft.text,
      readOnly: diverged || draft.baselineHash !== baselineHash };
  }
  if (hash === baselineHash || !(await receipts(root, chapterId)).has(hash))
    throw new DraftConflict('Expected a previous committed chapter');
  return { draft: current, current: decode(bytes), selected: await committedText(root, chapterId, hash), readOnly: diverged };
}

async function restorableSelection(root: string, request: HistoryRequest) {
  const result = await selection(root, request);
  if (result.readOnly) throw new DraftConflict('Cannot restore across draft baselines');
  return result;
}

export async function previewHistory(root: string, input: unknown) {
  const request = HistorySchema.parse(input);
  return withWorkspaceLock(root, async () => {
    const { current, selected, readOnly } = await selection(root, request);
    // 未有新 State Delta，先按交付顺序提示潜在影响，不能据此判定无冲突。
    const chapters = await directory(root, WORKSPACE_PATHS.chaptersDir);
    const outlines = await directory(root, WORKSPACE_PATHS.chaptersOutlineDir);
    const affected = [...new Set([...chapters, ...outlines])]
      .filter(name => name.endsWith('.md')).map(name => name.slice(0, -3))
      .filter(id => compareChapterOrder(id, request.chapterId) > 0).sort(compareChapterOrder);
    return { current, selected, readOnly, affected, impact: 'pending' as const };
  });
}

// 以完整 Unicode 码点和 CRLF 为单位收窄授权。纯插入需保留两侧锚点。
export function change(current: string, selected: string) {
  const a = current.match(/\r\n|./gsu) ?? [];
  const b = selected.match(/\r\n|./gsu) ?? [];
  let left = 0, right = a.length, tail = b.length;
  while (left < right && a[left] === b[left]) left++;
  while (right > left && tail > left && a[right - 1] === b[tail - 1]) {
    right--;
    tail--;
  }
  if (left === right) {
    if (left === 0 || right === a.length) throw new DraftConflict('Cannot insert at an authorization boundary');
    left--;
    right++;
    tail++;
  }
  const start = Buffer.byteLength(a.slice(0, left).join(''));
  const end = start + Buffer.byteLength(a.slice(left, right).join(''));
  return { start, end, text: b.slice(left, tail).join('') };
}

export async function restoreHistory(root: string, input: unknown) {
  const request = HistorySchema.parse(input);
  const { chapterId, baselineHash } = request;
  if (request.kind === 'draft') {
    return withWorkspaceLock(root, async () => {
      const { draft, selected } = await restorableSelection(root, request);
      const restored = await replaceDraft(root, chapterId, baselineHash, draft, selected);
      return { kind: 'draft' as const, draft: restored };
    });
  }
  const result = await editPermission(root, 'lock', async () => {
    const { current, selected } = await restorableSelection(root, request);
    const edit = change(current, selected);
    return {
      chapter: chapterId, baselineHash, candidateHash: request.hash,
      ranges: [[edit.start, edit.end]], replacements: [edit],
      actor: 'studio-author', reason: '恢复历史版本为待审候选 ' + request.hash,
    };
  });
  return { kind: 'committed' as const, permissionId: result.permissionId, candidateHash: result.contentHash! };
}
