import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { validateRanges } from '../domain/edit-ranges.js';
import { assertSafeId, atomicWriteJson, readJsonFile, resolveWithinBookRoot, sha256String, WORKSPACE_PATHS } from '../storage/index.js';
import { GatesLedgerSchema } from '../schemas/index.js';

export interface StudioEditorNote {
  id: string;
  chapterId: string;
  quote: string;
  note: string;
  status: 'open' | 'resolved';
  createdAt: string;
  selection?: z.infer<typeof selectionSchema>;
  grant?: { baselineHash: string; ranges: [number, number][]; reauthorize?: string };
}

const selectionSchema = z.object({
  baselineHash: z.string().regex(/^[a-f0-9]{64}$/),
  start: z.number().int().nonnegative().safe(),
  end: z.number().int().nonnegative().safe(),
}).strict();

const displayText = (text: string) => text.replace(/\r\n?/g, '\n');

// 旧客户端只提供引文。先在统一换行的视图中判重，再映射回原文，避免混合换行指向另一处。
function uniqueRange(raw: string, quote: string): [number, number] {
  const view = displayText(raw);
  const first = view.indexOf(quote);
  if (first < 0 || first !== view.lastIndexOf(quote))
    throw new Error('选区与原文不符或出现多次，请重新选择唯一的原文片段。');
  const byteOffset = (index: number) => {
    let end = index;
    for (const match of raw.matchAll(/\r\n/g)) {
      if (match.index! >= end) break;
      end++;
    }
    return Buffer.byteLength(raw.slice(0, end));
  };
  return [byteOffset(first), byteOffset(first + quote.length)];
}

export async function locateSelection(root: string, chapter: string, quote: string, selection?: unknown) {
  const id = assertSafeId(chapter, 'chapterId');
  const bytes = await fs.readFile(resolveWithinBookRoot(root, 'chapters/' + id + '.md'));
  if (!quote.trim()) throw new Error('请选择非空原文。');
  const baselineHash = sha256String(bytes);
  const raw = bytes.toString('utf8');
  const selected = selection === undefined ? undefined : selectionSchema.parse(selection);
  if (selected && selected.baselineHash !== baselineHash) throw new Error('章节已更新，请重新选择原文。');
  const [start, end] = selected ? [selected.start, selected.end] : uniqueRange(raw, displayText(quote));
  validateRanges(bytes, [[start, end]]);
  if (displayText(bytes.toString('utf8', start, end)) !== displayText(quote))
    throw new Error('选区与原文不符，请重新选择。');
  const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(raw);
  for (const offset of [start, end]) {
    const index = bytes.toString('utf8', 0, offset).length;
    if (index < raw.length && segments.containing(index)?.index !== index)
      throw new Error('请完整选择字符。');
  }
  return { baselineHash, start, end };
}

export async function selectionGrant(root: string, chapter: string, quote: string, selection?: unknown) {
  const { baselineHash, start, end } = await locateSelection(root, chapter, quote, selection);
  const ledger = await readJsonFile(resolveWithinBookRoot(root, WORKSPACE_PATHS.gates), GatesLedgerSchema);
  const head = ledger.baselines?.[chapter];
  if (!ledger.gates[chapter]?.committedDeltaHash || head?.permissionHash || head?.hash !== baselineHash)
    throw new Error('只能授权未发生变更且没有活跃修订的已提交章节。');
  const ranges: [number, number][] = [[start, end]];
  return { baselineHash, ranges, reauthorize: head.cancelled };
}

function notesPath(bookRoot: string): string {
  return resolveWithinBookRoot(path.resolve(bookRoot), '.novel/studio-notes.json');
}

export async function readEditorNotes(bookRoot: string): Promise<StudioEditorNote[]> {
  try {
    const data = JSON.parse(await fs.readFile(notesPath(bookRoot), 'utf8'));
    if (!Array.isArray(data)) throw new Error('批注文件格式错误，已停止写入。');
    return data;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export async function writeEditorNotes(bookRoot: string, notes: StudioEditorNote[]): Promise<void> {
  await atomicWriteJson(notesPath(bookRoot), notes);
}
