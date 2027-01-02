import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { z } from 'zod';
import { editPermission, revisionStatus } from '../domain/edit-permission.js';
import { reconstruct } from '../domain/edit-ranges.js';
import { reviewEvidence } from '../domain/review.js';
import { AuditEntrySchema, GateRecordSchema, GatesLedgerSchema } from '../schemas/index.js';
import { candidateVersion, choiceFile, choiceSchema, gateFingerprint } from '../domain/review-choice.js';
import {
  atomicWriteJson, pathExists, readJsonFile, readJsonl, resolveWithinBookRoot as at,
  sha256String, withWorkspaceLock, WORKSPACE_PATHS as paths,
} from '../storage/index.js';
import { change, DraftConflict, readDraft } from './drafts.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const binding = z.object({ chapterId:z.string().min(1), baselineHash:hash }).strict();
const proposalVersion = binding.extend({ draftHash:hash, reauthorize:z.string().uuid().nullable() });
type Version = z.infer<typeof candidateVersion>;
const same = (a: Version, b: Version) => JSON.stringify(candidateVersion.parse(a)) === JSON.stringify(candidateVersion.parse(b));

async function commitReceipt(root: string, chapter: string, baseline: string, committed?: string) {
  if (!committed) return null;
  const log = await readJsonl(at(root,paths.audit),AuditEntrySchema);
  const entry = log.reverse().find(e => e.action === 'stage.commit' && e.target === chapter);
  const details = entry?.details;
  const sources = details?.sourceHashes as Record<string,unknown> | undefined;
  const parsed = GateRecordSchema.shape.submission.safeParse(details?.submission);
  if (!entry || details?.committedDeltaHash !== committed || sources?.['chapters/'+chapter+'.md'] !== baseline ||
      !parsed.success || !parsed.data?.choiceId || typeof details.reviewId !== 'string') return null;
  return {submission:parsed.data,reviewId:details.reviewId,at:entry.timestamp,
    affected:z.array(z.string()).catch([]).parse(details.staleImpacted)};
}

async function inspect(root: string, chapterId: string, active?: NonNullable<Awaited<ReturnType<typeof revisionStatus>>>) {
  const draft = await readDraft(root,chapterId);
  const ledger = await readJsonFile(at(root,paths.gates),GatesLedgerSchema);
  const head = ledger.baselines?.[chapterId], gate = ledger.gates[chapterId];
  const stage = at(root,paths.stagingDir+'/'+chapterId+'.delta.json');
  const staged = await pathExists(stage) ? sha256String(await fs.readFile(stage)) : null;
  const revision = active ?? await revisionStatus(root,chapterId);
  const bytes = await fs.readFile(at(root,'chapters/'+chapterId+'.md'));
  const baselineHash = sha256String(bytes);
  const progress = {submission:gate?.submission ?? null,gateStatus:gate?.status,
    lastCommit:revision ? null : await commitReceipt(root,chapterId,baselineHash,gate?.committedDeltaHash)};
  const evidence = await reviewEvidence(root,chapterId,revision?.candidateHash ?? baselineHash,gate);
  const baseline = bytes.toString('utf8');
  if (!Buffer.from(baseline).equals(bytes)) throw new DraftConflict('原文编码异常，请先核对原文件。');
  const blocked = gate?.submission || staged ? '已有暂存，请先核对暂存和批准状态。' : '';
  if (revision) {
    const { permissionId, candidateHash, sourceDraftHash } = revision;
    const version = candidateVersion.parse({
      chapterId, permissionId, baselineHash:revision.baselineHash, candidateHash,
      permissionHash:head?.permissionHash, gateHash:gateFingerprint(gate,staged,baselineHash,evidence.revision),
    });
    const conflict = baselineHash !== revision.baselineHash ? '正式正文已变化，无法沿用旧授权。'
      : !revision.valid ? '候选与授权范围内可重建的内容不符。'
      : sourceDraftHash && (draft?.draftHash !== sourceDraftHash || candidateHash !== sourceDraftHash)
        ? '工作稿或对应候选已变化，请重新核对并授权。'
      : blocked || (candidateHash === baselineHash ? '候选与原文相同，等待实际修改。' : '');
    const file = choiceFile(root,chapterId);
    const saved = await pathExists(file) ? await readJsonFile(file,choiceSchema) : null;
    const choice = !conflict && saved && same(saved.version,version) ? saved : null;
    const submissionId = revision.valid && evidence.missingRoles !== null && gate?.submission && gate.submission.deltaHash === staged
      ? gate.submission.id : null;
    return {...progress,evidence,candidate:{revision,version,conflict,choice,submissionId,staged:!!blocked},proposal:null,
      otherDraft:draft && draft.draftHash !== candidateHash ? draft.text : null, message:''};
  }
  const message = blocked || (!gate?.committedDeltaHash || head?.hash !== baselineHash
    ? '需要已提交且与基线一致的正式正文。未提交章节可继续写工作稿。'
    : !draft ? '尚无候选。保存工作稿后，可在这里核对改动并授权。'
    : draft.draftHash === baselineHash ? '工作稿与原文相同。'
    : draft.baselineHash !== baselineHash ? '工作稿基于其他版本，请先核对原文。' : '');
  const empty = {...progress,evidence,candidate:null,proposal:null,otherDraft:null};
  if (message || !draft) return {...empty,message};
  try {
    const edit = change(baseline,draft.text);
    const range: [number,number] = [edit.start,edit.end];
    if (!reconstruct(bytes,[range],[edit]).equals(Buffer.from(draft.text))) throw Error();
    const version = {chapterId,baselineHash,draftHash:draft.draftHash,reauthorize:head?.cancelled ?? null};
    return {...empty,proposal:{version,edit,baseline,text:draft.text,range},message:''};
  } catch {
    return {...empty,message:'改动无法按现有授权规则重建。请检查章首、章尾的纯插入或异常换行。'};
  }
}

export function reviewPreview(root: string, chapterId: string) {
  return withWorkspaceLock(root,()=>inspect(root,chapterId));
}

// 只交接同一快照下的正文和编号，避免把其他工作稿、审稿意见带进独立角色的上下文。
export function revisionHandoff(root: string, chapterId: string) {
  return withWorkspaceLock(root,async () => {
    const revision = await revisionStatus(root,chapterId);
    if (!revision) return null;
    const {candidate} = await inspect(root,chapterId,revision);
    return {...revision,choiceId:candidate?.choice?.id ?? null,submissionId:candidate?.submissionId ?? null};
  });
}

export async function generateCandidate(root: string, input: unknown) {
  const expected = proposalVersion.parse(input);
  const result = await editPermission(root,'lock',async () => {
    const {proposal} = await inspect(root,expected.chapterId);
    if (!proposal || JSON.stringify(proposalVersion.parse(proposal.version)) !== JSON.stringify(expected))
      throw new DraftConflict('工作稿、原文或授权已变化，请重新预览。');
    return {chapter:expected.chapterId,baselineHash:expected.baselineHash,sourceDraftHash:expected.draftHash,
      candidateHash:expected.draftHash,reauthorize:expected.reauthorize ?? undefined,
      actor:'studio-author',reason:'作者确认工作稿差异范围',ranges:[proposal.range],replacements:[proposal.edit]};
  });
  return {permissionId:result.permissionId};
}

// 仅供已持有书锁的调用者使用，避免预览后换版、缩窄授权或新增暂存。
async function checked(root: string, version: Version) {
  const {candidate} = await inspect(root,version.chapterId);
  if (!candidate || !same(candidate.version,version))
    throw new DraftConflict('候选、授权或审核状态已变化，请重新读取。');
  return candidate;
}

export async function selectCandidate(root: string, input: unknown) {
  const version = candidateVersion.parse(input);
  return withWorkspaceLock(root,async () => {
    const candidate = await checked(root,version);
    if (candidate.conflict) throw new DraftConflict(candidate.conflict);
    if (candidate.choice) return candidate.choice;
    const choice = {id:randomUUID(),selectedAt:new Date().toISOString(),version};
    await atomicWriteJson(choiceFile(root,version.chapterId),choice);
    return choice;
  });
}

export async function rejectCandidate(root: string, input: unknown) {
  const version = candidateVersion.parse(input);
  await editPermission(root,'clear',async () => {
    await checked(root,version);
    return {chapter:version.chapterId,permissionId:version.permissionId,baselineHash:version.baselineHash,
      candidateHash:version.candidateHash,actor:'studio-author',reason:'作者拒绝候选修订'};
  });
  return {ok:true};
}
