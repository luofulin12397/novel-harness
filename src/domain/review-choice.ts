import { z } from 'zod';
import { pathExists, readJsonFile, resolveWithinBookRoot as at, sha256String } from '../storage/index.js';
import type { GateRecord } from '../schemas/index.js';
import { block, type chapterSnapshot } from './candidate.js';
import { reviewEvidence } from './review.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const candidateVersion = z.object({
  chapterId:z.string().min(1), baselineHash:hash, permissionId:z.string().uuid(),
  permissionHash:hash, candidateHash:hash, gateHash:hash,
}).strict();
export const choiceSchema = z.object({
  id:z.string().uuid(), selectedAt:z.string().datetime(), version:candidateVersion,
});
export const choiceFile = (root: string, id: string) => at(root,'.novel/studio/review-choices/'+id+'.json');
export function gateFingerprint(gate: GateRecord | undefined, staged: string | null, baselineHash: string, revision: number) {
  return sha256String(JSON.stringify({gate,staged,baselineHash,reviewRevision:revision || undefined}));
}

// 暂存和工作台选版使用同一把书锁。旧授权的记录只用于追溯，不能绑定下一次修订。
export async function matchChoice(root: string, chapter: string, expected: string | undefined,
  snapshot: Awaited<ReturnType<typeof chapterSnapshot>>, gate: GateRecord | undefined,
  permissionHash: string | undefined, stagingPath: string) {
  const permission = snapshot.edit?.permission;
  const file = choiceFile(root,chapter);
  const choice = permission && await pathExists(file) ? await readJsonFile(file,choiceSchema) : null;
  if (!permission || !choice || choice.version.permissionId !== permission.permissionId) {
    if (expected !== undefined) block('CHOICE_STALE','No matching Studio selection for this edit');
    return;
  }
  if (expected !== choice.id) block('CHOICE_REQUIRED','Specify the selected Studio version with --choice <id>');
  const v = choice.version;
  const {revision} = await reviewEvidence(root,chapter,snapshot.contentHash);
  if (gate?.submission || await pathExists(stagingPath) || v.chapterId !== chapter ||
      v.permissionHash !== permissionHash || v.baselineHash !== permission.baselineHash ||
      v.candidateHash !== snapshot.contentHash || v.gateHash !== gateFingerprint(gate,null,v.baselineHash,revision))
    block('CHOICE_STALE','Selection changed or already staged. Check the Studio review again.');
  if (permission.sourceDraftHash) {
    const draft = await readJsonFile(at(root,'.novel/studio/drafts/'+chapter+'.json'),
      z.object({chapterId:z.string(),draftHash:hash,text:z.string(),baselineHash:hash}));
    if (draft.chapterId !== chapter || draft.baselineHash !== v.baselineHash || draft.draftHash !== v.candidateHash ||
        sha256String(draft.text) !== v.candidateHash || permission.sourceDraftHash !== v.candidateHash)
      block('CHOICE_STALE','Draft changed after selection');
  }
  return choice.id;
}
