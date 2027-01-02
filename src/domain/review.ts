import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isNovelError } from '../errors.js';
import { z } from 'zod';
import { GatesLedgerSchema, type GateRecord, type BookConfig } from '../schemas/index.js';
import {
  assertSafeId,
  assertValidWorkspace,
  atomicWriteJson,
  readJsonFile,
  pathExists,
  resolveWithinBookRoot as at,
  sha256String,
  withWorkspaceLock,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { block, candidate, chapterSnapshot, type Candidate } from './candidate.js';

const dimensions = ['consistency', 'reader', 'delta'] as const;
const binding = z.object({
  book: z.string(),
  targetType: z.literal('chapter'),
  targetId: z.string(),
  contentHash: z.string(),
  round: z.number().int().positive(),
  requiredDimensions: z.array(z.enum(dimensions)).nonempty(),
});
const finding = binding.extend({
  id: z.string(),
  dimension: z.enum(dimensions),
  severity: z.enum(['blocking', 'warning', 'info']),
  message: z.string().trim().min(1),
  excerpt: z.string().min(1),
  startLine: z.number(),
  endLine: z.number(),
});
const roles = ['reader', 'consistency'] as const;
const reviewer = z.object({ role: z.enum(roles), sessionId: z.string().trim().min(1) });
const receipt = reviewer.extend({
  submissionId: z.string().uuid(),
  round: z.number().int().positive(),
  snapshotHash: z.string(),
});
const report = binding.extend({
  receiptDigest: z.string().optional(),
  id: z.string(),
  submissionId: z.string(),
  deltaHash: z.string(),
  dependencyDigest: z.string(),
  revision: z.number(),
  findings: z.array(finding),
  verdict: z.enum(['pass', 'revise']),
});
const revocation = z.object({
  id: z.string(),
  reason: z.string().trim().min(1),
  actor: z.string().trim().min(1),
  timestamp: z.string(),
});
const ledger = z.object({
  round: z.number().int().positive().default(1),
  revision: z.number().default(0),
  receipts: z.array(receipt).default([]),
  observations: z.array(finding).default([]),
  revocations: z.array(revocation).default([]),
  reports: z.array(report).default([]),
});
type Ledger = z.infer<typeof ledger>;
export type Review = z.infer<typeof report>;

async function load(root: string, id: string) {
  const file = at(root, '.novel/reviews/' + id + '.json');
  const data = (await pathExists(file)) ? await readJsonFile(file, ledger) : ledger.parse({});
  return { file, data };
}
async function bindingFor(root: string, config: BookConfig, id: string, contentHash: string, round: number) {
  return {
    book: sha256String(JSON.stringify([await fs.realpath(root), config.id])),
    targetType: 'chapter' as const,
    targetId: id,
    contentHash,
    round,
    requiredDimensions: [...dimensions],
  };
}

function receiptState(data: Ledger, base: Awaited<ReturnType<typeof bindingFor>>, snap: Candidate, choiceId: string) {
  const {submissionId, deltaHash, dependencyDigest} = snap;
  const snapshotHash = sha256String(JSON.stringify({...base, choiceId, submissionId, deltaHash, dependencyDigest}));
  const target = {submissionId, round:base.round, snapshotHash};
  const current = data.receipts.filter(r => r.snapshotHash === snapshotHash &&
    r.submissionId === submissionId && r.round === base.round);
  const missingRoles = roles.filter(role => !current.some(r => r.role === role));
  if (new Set(current.map(r => r.sessionId)).size !== current.length ||
      new Set(current.map(r => r.role)).size !== current.length)
    block('INVALID_REVIEW_RECEIPT', 'Each role requires a distinct review session');
  return {target, current, missingRoles};
}

// Studio 在同一书锁下读取候选和审稿意见。旧版阻塞项需要复核，不能贴到新正文的行号上。
export async function reviewEvidence(root: string, chapter: string, contentHash: string, gate?: GateRecord) {
  const id = assertSafeId(chapter,'chapterId');
  const { data } = await load(root,id);
  const config = await assertValidWorkspace(root);
  const base = await bindingFor(root,config,id,contentHash,data.round);
  let missingRoles: Array<typeof roles[number]> | null | undefined;
  if (gate?.submission?.choiceId) {
    try {
      const snap = await candidate(root,id,config,gate);
      missingRoles = receiptState(data,base,snap,gate.submission.choiceId).missingRoles;
    } catch (error) {
      if (!isNovelError(error)) throw error;
      missingRoles = null;
    }
  }
  const revoked = new Set(data.revocations.map(r=>r.id));
  const active = data.observations.filter(f=>f.book === base.book && f.targetId === id && !revoked.has(f.id));
  const current = active.filter(f=>f.contentHash === contentHash);
  const previousBlockers = active.filter(f=>f.contentHash !== contentHash && f.severity === 'blocking');
  return {current,previousBlockers,revision:data.revision,missingRoles};
}

function derive(data: Ledger, base: Awaited<ReturnType<typeof bindingFor>>, snapshot: Candidate, choiceId?: string) {
  const revoked = new Set(data.revocations.map((r) => r.id));
  const active = data.observations.filter((f) => !revoked.has(f.id));
  const matches = (f: z.infer<typeof finding>) =>
    f.contentHash === base.contentHash && f.book === base.book && f.targetId === base.targetId;
  const stale = active.filter((f) => f.severity === 'blocking' && !matches(f));
  if (stale.length)
    block(
      'STALE_EVIDENCE',
      'Resolve prior blocking findings with review revoke and a reason before finalizing a changed version',
      { findingIds: stale.map((f) => f.id) },
    );
  const findings = active.filter(matches);
  let receiptDigest;
  if (choiceId) {
    const {current, missingRoles} = receiptState(data,base,snapshot,choiceId);
    if (missingRoles.length)
      block('REVIEW_RECEIPTS_REQUIRED', 'Missing review receipts: ' + missingRoles.join(', '), {missingRoles});
    receiptDigest = sha256String(JSON.stringify(current));
  }
  const record = {
    ...base,
    ...(receiptDigest ? {receiptDigest} : {}),
    deltaHash: snapshot.deltaHash,
    submissionId: snapshot.submissionId,
    dependencyDigest: snapshot.dependencyDigest,
    revision: data.revision,
    findings,
    verdict: findings.some((f) => f.severity === 'blocking') ? 'revise' : 'pass',
  };
  return report.parse({ ...record, id: sha256String(JSON.stringify(record)) });
}

export async function verifiedReview(root: string, config: BookConfig, id: string, snapshot: Candidate) {
  const { data } = await load(root, id);
  const gates = await readJsonFile(at(root, WORKSPACE_PATHS.gates), GatesLedgerSchema);
  const expected = derive(
    data,
    await bindingFor(root, config, id, snapshot.contentHash, data.round),
    snapshot,
    gates.gates[id]?.submission?.choiceId,
  );
  const last = data.reports.at(-1);
  if (!last || JSON.stringify(last) !== JSON.stringify(expected))
    block('REVIEW_REQUIRED', 'Finalize the current chapter and staged Delta');
  return expected;
}

export function approved(gate: GateRecord | undefined, review: Review) {
  const a = gate?.approval;
  return (
    gate?.status === 'approved' &&
    a?.reviewId === review.id &&
    a.contentHash === review.contentHash &&
    a.deltaHash === review.deltaHash &&
    a.verdict === review.verdict &&
    JSON.stringify(a.findingIds) === JSON.stringify(blockers(review)) &&
    (review.verdict === 'pass' || !!a.reason?.trim())
  );
}
export function blockers(review: Review) {
  return review.findings
    .filter((f) => f.severity === 'blocking')
    .map((f) => f.id)
    .sort();
}

interface Options {
  chapter: string;
  expectedContentHash?: string;
  expectedSubmissionId?: string | null;
  round?: string;
  lines?: string;
  quote?: string;
  message?: string;
  dimension?: string;
  severity?: string;
  complete?: string;
  id?: string;
  reason?: string;
  actor?: string;
  role?: string;
  sessionId?: string;
}

function slice(body: string, options: Options) {
  const text = body.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const quote = options.quote?.replace(/\r\n?/g, '\n');
  if (options.lines !== undefined) {
    const pair = /^([1-9]\d*)-([1-9]\d*)$/.exec(options.lines);
    const startLine = Number(pair?.[1]),
      endLine = Number(pair?.[2]);
    if (!pair || endLine < startLine || endLine > lines.length)
      block('INVALID_EVIDENCE', 'Use 1-based inclusive body lines START-END');
    const excerpt = lines.slice(startLine - 1, endLine).join('\n');
    if (!excerpt.trim() || (quote !== undefined && quote !== excerpt))
      block('INVALID_EVIDENCE', 'The supplied lines and quotation must match');
    return { startLine, endLine, excerpt };
  }
  if (!quote?.trim()) block('INVALID_EVIDENCE', 'Provide a quote or body lines');
  const index = text.indexOf(quote);
  if (index < 0 || index !== text.lastIndexOf(quote))
    block('INVALID_EVIDENCE', 'Quote absent or ambiguous. Specify exact lines.');
  const startLine = text.slice(0, index).split('\n').length;
  return {
    startLine,
    endLine: startLine + quote.split('\n').length - 1,
    excerpt: text.slice(index, index + quote.length),
  };
}

// 独立阅读只传正文和版本。提取正文沿用审稿引文的解析路径，避免文件头造成行号偏移。
export async function readStagedProse(root: string, chapter: string) {
  const id = assertSafeId(chapter,'chapterId');
  await assertValidWorkspace(root);
  return withWorkspaceLock(root, async () => {
    const config = await assertValidWorkspace(root);
    const gates = await readJsonFile(at(root,WORKSPACE_PATHS.gates),GatesLedgerSchema);
    const {body,contentHash,submissionId} = await candidate(root,id,config,gates.gates[id]);
    return {chapterId:id,body,contentHash,submissionId};
  });
}

export async function reviewChapter(
  root: string,
  action: 'status' | 'record' | 'revoke' | 'acknowledge' | 'finalize',
  options: Options,
) {
  const id = assertSafeId(options.chapter, 'chapterId');
  await assertValidWorkspace(root);
  return withWorkspaceLock(root, async () => {
    const config = await assertValidWorkspace(root);
    const { data, file } = await load(root, id);
    if (action === 'status') return { ...data, requiredDimensions: dimensions };
    const gatesPath = at(root, WORKSPACE_PATHS.gates);
    const gates = await readJsonFile(gatesPath, GatesLedgerSchema);
    async function save() {
      // Invalidate authorization before replacing the ledger. A failed write must never grant approval.
      const gate = gates.gates[id];
      if (gate?.submission && gate.status === 'approved') {
        delete gate.approval;
        gate.status = 'staged';
        gate.updatedAt = new Date().toISOString();
        await atomicWriteJson(gatesPath, gates);
      }
      await atomicWriteJson(file, data);
    }
    const round = options.round === undefined ? data.round : Number(options.round);
    if (!Number.isSafeInteger(round) || round < data.round)
      block('INVALID_ROUND', 'Review rounds must be positive and cannot go backwards');
    if (action === 'acknowledge' && (round !== data.round || (round > 1 && options.round === undefined)))
      block('INVALID_ROUND', 'A receipt must match the current review round');
    data.round = round;
    if (action === 'revoke') {
      if (
        (options.actor !== undefined && !options.actor.trim()) ||
        !options.reason?.trim() ||
        !data.observations.some((f) => f.id === options.id) ||
        data.revocations.some((r) => r.id === options.id)
      )
        block('INVALID_REVOCATION', 'Name an active finding and give a reason');
      const revoked = revocation.parse({
        id: options.id,
        reason: options.reason,
        actor: options.actor ?? 'cli',
        timestamp: new Date().toISOString(),
      });
      data.revocations.push(revoked);
      data.revision++;
      await save();
      return revoked;
    }
    // 同一句话可能跨版本保留。冲突时不登记意见，也不撤销现有批准。
    if (options.expectedSubmissionId !== undefined && options.expectedSubmissionId !== (gates.gates[id]?.submission?.id ?? null))
      block('REVIEW_VERSION_CONFLICT', 'Submission changed. Read the current review copy.');
    function checkContent(hash: string) {
      if (options.expectedContentHash !== undefined && options.expectedContentHash !== hash)
        block('REVIEW_VERSION_CONFLICT', 'Review target changed. Read the current text and submission before recording feedback.');
    }
    if (action === 'record') {
      const { body, contentHash } = options.expectedSubmissionId
        ? await candidate(root,id,config,gates.gates[id]) : await chapterSnapshot(root, id);
      checkContent(contentHash);
      const parsed = finding.safeParse({
        ...(await bindingFor(root, config, id, contentHash, round)),
        id: randomUUID(),
        ...slice(body, options),
        dimension: options.dimension,
        severity: options.severity,
        message: options.message,
      });
      if (!parsed.success)
        block('INVALID_FINDING', 'Invalid dimension, severity or message', parsed.error.issues);
      const entry = parsed.data;
      data.observations.push(entry);
      data.revision++;
      await save();
      return entry;
    }
    const choiceId = gates.gates[id]?.submission?.choiceId;
    if (action === 'acknowledge') {
      const actor = reviewer.safeParse(options);
      if (!actor.success || !choiceId || !options.expectedContentHash || !options.expectedSubmissionId)
        block('INVALID_REVIEW_RECEIPT', 'Name the Studio submission, content hash, critic role and session');
      const snap = await candidate(root,id,config,gates.gates[id]);
      checkContent(snap.contentHash);
      const base = await bindingFor(root,config,id,snap.contentHash,round);
      const {current, target} = receiptState(data,base,snap,choiceId);
      const {role, sessionId} = actor.data;
      const prior = current.find(r => r.role === role);
      if (prior?.sessionId === sessionId) return prior;
      if (prior || current.some(r => r.sessionId === sessionId))
        block('INVALID_REVIEW_RECEIPT', 'Each role requires a distinct review session');
      const entry = receipt.parse({...actor.data, ...target});
      data.receipts.push(entry);
      data.revision++;
      await save();
      return entry;
    }
    const completed = options.complete
      ?.split(',')
      .map((s) => s.trim())
      .sort();
    if (JSON.stringify(completed) !== JSON.stringify([...dimensions].sort()))
      block('INCOMPLETE_REVIEW', 'Explicitly complete consistency,reader,delta');
    const snap = await candidate(root, id, config, gates.gates[id]);
    checkContent(snap.contentHash);
    const result = derive(data, await bindingFor(root, config, id, snap.contentHash, round), snap, choiceId);
    if (data.reports.at(-1)?.id !== result.id) {
      data.reports.push(result);
      await save();
    }
    return result;
  });
}
