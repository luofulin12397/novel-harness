import fs from 'node:fs/promises';
import { z } from 'zod';
import { editPermission } from '../domain/edit-permission.js';
import { reconstruct } from '../domain/edit-ranges.js';
import { resolveWithinBookRoot, sha256String, withWorkspaceLock } from '../storage/index.js';
import { DraftConflict } from './drafts.js';
import { readEditorNotes, selectionGrant } from './notes.js';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const request = z.object({
  chapterId: z.string().min(1), noteId: z.string().min(1), baselineHash: hash,
}).strict();
const response = request.extend({
  reply: z.object({ taskId: hash, text: z.string().min(1).max(32000) }).strict(),
});

// 交接单由工作区与授权批注确定，重开页面可重建。它不是执行端接单凭据。
async function inspect(root: string, input: z.infer<typeof request>) {
  const { chapterId, noteId, baselineHash } = input;
  const note = (await readEditorNotes(root)).find(n => n.id === noteId && n.chapterId === chapterId);
  if (!note?.grant || note.status !== 'open' || note.grant.baselineHash !== baselineHash ||
      note.grant.ranges.length !== 1)
    throw new DraftConflict('需要当前原文上已授权且未关闭的选段批注。');
  const [start,end] = note.grant.ranges[0]!;
  const grant = await selectionGrant(root,chapterId,note.quote,{start,end,baselineHash})
    .catch(() => { throw new DraftConflict('原文或授权已变化，或本章已有候选。请重新核对。'); });
  if (grant.reauthorize !== note.grant.reauthorize)
    throw new DraftConflict('这份授权已撤销，请重新选段授权。');
  const workspace = await fs.realpath(root);
  const taskId = sha256String(JSON.stringify([workspace,chapterId,noteId,baselineHash,
    note.createdAt,note.note,note.quote,start,end,grant.reauthorize]));
  return {packet:{taskId,quote:note.quote,instruction:note.note},grant,start,end};
}

export async function prepareHandoff(root: string, input: unknown) {
  const data = request.parse(input);
  return withWorkspaceLock(root,async () => (await inspect(root,data)).packet);
}

export async function receiveHandoff(root: string, input: unknown, source: 'manual' | 'codex' = 'manual') {
  const data = response.parse(input);
  const {chapterId,baselineHash,reply} = data;
  const result = await editPermission(root,'lock',async () => {
    const {packet,grant,start,end} = await inspect(root,data);
    if (reply.taskId !== packet.taskId)
      throw new DraftConflict('回复和当前交接单不匹配，请核对书籍与批注。');
    const base = await fs.readFile(resolveWithinBookRoot(root,'chapters/'+chapterId+'.md'));
    const replacements = [{start,end,text:reply.text}];
    const candidate = reconstruct(base,grant.ranges,replacements);
    if (candidate.equals(base) || !reply.text.trim())
      throw new DraftConflict('回复为空或与原文相同，请核对修改内容。');
    return {
      chapter:chapterId, baselineHash, candidateHash:sha256String(candidate), replacements,
      ranges:grant.ranges, reauthorize:grant.reauthorize, actor:'studio-author',
      reason:(source === 'codex' ? '作者授权 Codex 修订 ' : '作者导入手动交接回复 ')+data.noteId+' '+packet.taskId,
    };
  });
  return {permissionId:result.permissionId,candidateHash:result.contentHash};
}
