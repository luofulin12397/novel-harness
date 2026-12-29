import { isGateRecordDrifted } from './gate-sources.js';
import { EXIT_GATE_BLOCK, NovelError } from '../errors.js';
import {
  GatesLedgerSchema,
  SummariesLedgerSchema,
  type GatesLedger,
  type GateRecord,
  type StateDelta,
} from '../schemas/index.js';
import {
  readJsonFile,
  sha256String,
  resolveWithinBookRoot as at,
  WORKSPACE_PATHS as paths,
} from '../storage/index.js';
import { loadAndValidateOutline, type LoadedOutline } from './outline.js';

export type Progress = NonNullable<GatesLedger['prewrite']>;
export const levels = ['L0', 'L1', 'L2', 'L3', 'L4'];
export const key = (stage: string) => 'prewrite:' + stage;
export const digest = (value: unknown) => sha256String(JSON.stringify(value));
export function reject(code: string, message: string): never {
  throw new NovelError(code, EXIT_GATE_BLOCK, message);
}
export const gateDigest = (gate: GateRecord) => digest([gate.prewrite, gate.sourceHashes]);
export const partStage = (state: Progress, id: string) => (state.parts[0]?.id === id ? 'L4' : id);

// Event lists are expanded later, independently per Part. All other Part fields belong to L3.
export function structure(loaded: LoadedOutline) {
  return digest(
    loaded.book?.data.parts.map((id) => {
      const doc = loaded.parts.get(id);
      return doc && [doc.file, { ...doc.data, events: undefined }, doc.body];
    }),
  );
}

export async function inspectPrewrite(root: string, ledger: GatesLedger) {
  const state = ledger.prewrite;
  const gates: Record<string, GateRecord> = {};
  if (!state) return;
  const order = [...levels, ...state.parts.slice(1).map((p) => p.id)];
  for (const stage of order) {
    const target = key(stage);
    const record = ledger.gates[target];
    const plan = record?.prewrite;
    if (!record) continue;
    if (!plan) {
      gates[target] = record;
      continue;
    }
    const parent = plan.upstream ? gates[plan.upstream] : undefined;
    let stale =
      !!plan.upstream && (parent?.status !== 'approved' || gateDigest(parent) !== plan.dependencyDigest);
    stale ||= await isGateRecordDrifted(root, record);
    if (plan.structureHash && !stale) {
      const { loaded, result } = await loadAndValidateOutline(root, 'part');
      stale = !result.ok || structure(loaded) !== plan.structureHash;
    }
    gates[target] = { ...record, status: stale ? 'stale' : record.status };
  }
  for (const [target, record] of Object.entries(ledger.gates)) {
    if (record.targetType === 'prewrite' && !gates[target]) gates[target] = { ...record, status: 'stale' };
  }
  const activePartId = state.activePartId;
  const active = state.parts.find((p) => p.id === activePartId);
  const gate = active && gates[key(partStage(state, active.id))];
  const ready = gate?.status === 'approved' && gate.prewrite?.partId === activePartId;
  const chapters = Object.values(state.chapters).filter((c) => c.partId === activePartId);
  const last = gate?.prewrite?.events?.at(-1);
  const finalEventCompleted = !!last && chapters.some((c) => c.completedEventIds.includes(last));
  const hints: string[] = [];
  if (active) {
    if (chapters.length >= active.maxChapters) hints.push('MAX_CHAPTERS_REACHED');
    else if (chapters.length >= active.minChapters) hints.push('MIN_CHAPTERS_REACHED');
    if (finalEventCompleted) hints.push('FINAL_EVENT_COMPLETED');
  }
  const boundary = active
    ? { ...active, committedChapters: chapters.length, finalEventCompleted, hints }
    : undefined;
  return { gates, activePartId, ready, boundary };
}

export type PrewriteStatus = Omit<NonNullable<Awaited<ReturnType<typeof inspectPrewrite>>>, 'gates'>;

export async function draftScope(root: string, id: string) {
  const ledger = await readJsonFile(at(root, paths.gates), GatesLedgerSchema);
  const state = ledger.prewrite;
  if (!state) return;
  const view = await inspectPrewrite(root, ledger);
  const partId = state.chapters[id]?.partId ?? state.activePartId;
  const gate = partId && view?.gates[key(partStage(state, partId))];
  if (!partId || !gate || gate.status !== 'approved' || gate.prewrite?.partId !== partId) {
    if (view && Object.values(view.gates).some((g) => g.status === 'stale'))
      reject('PREWRITE_STALE', 'Refresh stale prewriting approvals before drafting');
    reject('PREWRITE_REQUIRED', 'Approve the current Part plan before drafting');
  }
  const { loaded: outline, result } = await loadAndValidateOutline(root, 'chapter');
  const chapter = outline.chapters.get(id)?.data;
  const allowed = new Set(gate.prewrite.events);
  if (
    !chapter ||
    chapter.eventIds.some(
      (e) =>
        !allowed.has(e) ||
        outline.events.get(e)?.data.partId !== partId ||
        !gate.sourceHashes[outline.events.get(e)!.file] ||
        result.errors.some((issue) => issue.file === outline.events.get(e)!.file),
    ) ||
    chapter.scenes.some((s) => s.eventId && !chapter.eventIds.includes(s.eventId))
  )
    reject('PART_SCOPE', 'Chapter must use events from its approved Part');
  return {
    partId,
    events: chapter.eventIds,
    version: gateDigest(gate),
    boundary: partId === state.activePartId ? view?.boundary : undefined,
  };
}

type DraftScope = Awaited<ReturnType<typeof draftScope>>;
export function validateEvents(scope: DraftScope, delta: StateDelta) {
  if (!scope) return;
  const completedEventIds = delta.completedEventIds ?? [];
  if (
    delta.sceneDeltas.some((s) => s.eventId && !scope.events.includes(s.eventId)) ||
    completedEventIds.some(
      (id) => !scope.events.includes(id) || !delta.sceneDeltas.some((s) => s.eventId === id),
    )
  )
    reject('PART_SCOPE', 'Completion markers must refer to a scene event in this chapter');
}
export function recordPublication(ledger: GatesLedger, scope: DraftScope, delta: StateDelta) {
  if (!scope || !ledger.prewrite) return;
  const completedEventIds = [...new Set(delta.completedEventIds)];
  ledger.prewrite.chapters[delta.chapterId] = {
    partId: scope.partId,
    completedEventIds,
    summaryHash: delta.summary.trim() ? sha256String(delta.summary) : undefined,
  };
}

// A candidate is bound to the exact chapter publications and summaries it was prepared against.
export async function handoff(root: string, ledger: GatesLedger) {
  const state = ledger.prewrite!;
  const summaries = await readJsonFile(at(root, paths.summaries), SummariesLedgerSchema);
  const chapters = Object.entries(state.chapters)
    .filter(([, c]) => c.partId === state.activePartId)
    .sort(([a], [b]) => a.localeCompare(b));
  const entries = [];
  for (const [id, c] of chapters) {
    const gate = ledger.gates[id];
    const file = paths.chaptersDir + '/' + id + '.md';
    if (
      !c.summaryHash ||
      c.summaryHash !== sha256String(summaries.chapters[id] ?? '') ||
      gate?.status !== 'approved' ||
      !gate.committedDeltaHash ||
      gate.sourceHashes[file] !== ledger.baselines?.[id]?.hash ||
      (await isGateRecordDrifted(root, gate))
    )
      return;
    entries.push([id, gate.committedDeltaHash, c.summaryHash]);
  }
  if (entries.length) return digest([entries, summaries.parts[state.activePartId!]]);
}
