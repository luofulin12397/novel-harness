import {
  compareOrderKey,
  loadCommittedSceneDeltas,
  materializeWorkspaceContinuityState,
} from '../domain/continuity.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { revisionStatus } from '../domain/edit-permission.js';
import { measurePinnedBudget } from '../domain/pinned-budget.js';
import { reviewEvidence } from '../domain/review.js';
import { getWorkspaceStatus } from '../domain/status.js';
import { ContextBudgetConfigSchema, type GateRecord } from '../schemas/index.js';
import { parseMarkdownWithFrontmatter } from '../storage/markdown.js';
import { sha256String } from '../storage/hash.js';
import { resolveWithinBookRoot } from '../storage/path-guard.js';
import { loadGenreProfile } from '../storage/workspace.js';
import type { CommittedSceneDelta, EpistemicFact, StateMutation } from '../schemas/index.js';
import { readEditorNotes, type StudioEditorNote } from './notes.js';
import { extractHeadingTitle, listFiles, readManuscript, readTextOptional } from './export.js';

export { buildExportDocument } from './export.js';
export { readEditorNotes, writeEditorNotes, type StudioEditorNote } from './notes.js';
export type StudioMutation = StateMutation;
export type StudioSceneDelta = CommittedSceneDelta;

export interface StudioChapterReviewSummary {
  activeBlockingCount: number;
  activeWarningCount: number;
  activeInfoCount: number;
  staleBlockerCount: number;
  missingRoles: Array<'reader' | 'consistency'>;
  candidateUnverified: boolean;
  hasActiveCandidate: boolean;
  findings: Array<{
    id: string;
    dimension: 'consistency' | 'reader' | 'delta';
    severity: 'blocking' | 'warning' | 'info';
    message: string;
    startLine: number;
    endLine: number;
  }>;
}

export interface StudioChapter {
  id: string;
  title: string;
  wordCount: number;
  targetWords: [number, number] | null;
  prose: string;
  baselineHash: string;
  canAuthorize: boolean;
  committed: boolean;
  summary: string | null;
  outline: {
    frontmatter: Record<string, unknown>;
    body: string;
  } | null;
  gate: Record<string, unknown> | null;
  review: Record<string, unknown> | null;
  reviewSummary: StudioChapterReviewSummary;
  submitCount: number;
  deltas: StudioSceneDelta[];
  updatedAt: string;
}

export interface StudioPart {
  id: string;
  title: string;
  arcGoal: string;
  climax: string;
  minChapters: number | null;
  maxChapters: number | null;
  events: string[];
  body: string;
}

export interface StudioEvent {
  id: string;
  partId: string;
  title: string;
  turn: string;
  consequence: string;
  pacingBeat: string;
  suggestedChapters: string;
  preconditions: string[];
  postconditions: string[];
  participants: string[];
  locations: string[];
  storyTime: Record<string, unknown> | null;
  scene: Record<string, string> | null;
  sequel: Record<string, string> | null;
  body: string;
}

export interface StudioEntity {
  id: string;
  type: string;
  name: string;
  aliases: string[];
  links: string[];
  eras: Array<{ id?: string; validFromStoryTime?: string; content?: string }>;
  body: string;
}

export interface StudioPlannedCast {
  id: string;
  name: string;
  subtitle: string;
  identity: string;
  inCanon: boolean;
  entityId: string | null;
}

export interface StudioTimelinePoint extends EpistemicFact {
  chapterId: string;
  chapterTitle: string;
  asOfStoryTime: string;
  characters: Record<string, { alive: boolean; location: string | null; possessions: string[] }>;
}

export interface StudioAuditEntry {
  timestamp: string;
  actor: string;
  action: string;
  target: string;
  summary: string;
}

export interface StudioForeshadowEvent {
  seq: number;
  foreshadowId: string;
  op: string;
  chapterId?: string;
  storyTime?: Record<string, unknown>;
  origin?: string;
  revealMode?: string;
  description?: string;
  evidenceQuote?: string;
}

export interface StudioForeshadowThread {
  id: string;
  status: 'planted' | 'advanced' | 'paid_off' | 'cancelled';
  plantedChapter: string | null;
  lastChapter: string | null;
  description: string;
  events: StudioForeshadowEvent[];
}

export interface StudioSnapshot {
  pilot?: { taskId: string; noteId: string; chapterId: string; editable?: boolean };
  generatedAt: string;
  bookRoot: string;
  workspaceId: string;
  book: {
    id: string;
    title: string;
    author: string;
    targetChapters: number | null;
    configHash: string;
    raw: Record<string, unknown>;
  };
  stats: {
    totalWords: number;
    chapterCount: number;
    partCount: number;
    eventCount: number;
    entityCount: number;
    openForeshadowCount: number;
    paidOffForeshadowCount: number;
    openNoteCount: number;
  };
  health: {
    profile: string;
    dirty: unknown[];
    stale: unknown[];
    unscheduledForeshadow: unknown[];
  };
  prewrite: {
    gates: Record<string, Record<string, unknown>>;
    premise: string;
    cast: string;
    arc: string;
  };
  rules: {
    axioms: { content: string; chars: number; limit: number };
    styleGuide: { content: string; chars: number; limit: number };
  };
  chapters: StudioChapter[];
  parts: StudioPart[];
  events: StudioEvent[];
  entities: StudioEntity[];
  plannedCast: StudioPlannedCast[];
  state: Record<string, unknown> | null;
  stateTimeline: StudioTimelinePoint[];
  foreshadows: StudioForeshadowThread[];
  audit: StudioAuditEntry[];
  notes: StudioEditorNote[];
}

async function readJsonOptional<T = Record<string, unknown>>(absPath: string): Promise<T | null> {
  const raw = await readTextOptional(absPath);
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function toStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((v) => String(v));
}

function parsePlannedCast(castMd: string, entities: StudioEntity[]): StudioPlannedCast[] {
  if (!castMd.trim()) return [];
  const results: StudioPlannedCast[] = [];
  const sections = castMd.split(/^###\s+/m).slice(1);
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i] ?? '';
    const firstLine = sec.split(/\r?\n/)[0]?.trim() ?? '';
    const cleaned = firstLine.replace(/^\d+\.\s*/, '');
    const nameMatch = /^([^（(\s—-]+)/.exec(cleaned);
    const name = nameMatch?.[1]?.trim() || cleaned;
    if (!name) continue;
    const identityMatch = /-\s*\*\*开局身份\*\*[：:]\s*(.+)/.exec(sec);
    const identity = identityMatch?.[1]?.trim() || '';
    const matchedEntity = entities.find(
      (e) =>
        e.type === 'character' &&
        (e.name === name || e.aliases.includes(name) || cleaned.includes(e.name)),
    );
    results.push({
      id: matchedEntity?.id ?? `planned:cast-${i + 1}`,
      name,
      subtitle: cleaned,
      identity,
      inCanon: Boolean(matchedEntity),
      entityId: matchedEntity?.id ?? null,
    });
  }
  return results;
}

async function buildTimeline(root: string, chapters: StudioChapter[]): Promise<StudioTimelinePoint[]> {
  const timeline: StudioTimelinePoint[] = [];
  const visible: CommittedSceneDelta[] = [];
  let mainline: string | undefined;
  for (const chapter of chapters) {
    // Delivery order limits disclosure. Flashbacks contribute facts without rewinding the clock.
    const scenes = chapter.outline?.frontmatter.scenes;
    const flashbacks = new Set(Array.isArray(scenes)
      ? scenes.filter(s => s?.isFlashback === true).map(s => s.id)
      : []);
    for (const delta of chapter.deltas) {
      visible.push(delta);
      const key = delta.storyTime.orderKey;
      if (!flashbacks.has(delta.sceneId) && (!mainline || compareOrderKey(key, mainline) > 0)) {
        mainline = key;
      }
    }
    const state = await materializeWorkspaceContinuityState(root, { asOfOrderKey: mainline }, visible);
    timeline.push({
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      asOfStoryTime: state.asOfStoryTime ?? '开局',
      characters: Object.fromEntries(Object.entries(state.characters).map(([id, c]) =>
        [id, { alive: c.alive, location: c.location ?? null, possessions: c.possessions }])),
      ...state.epistemic,
    });
  }
  return timeline;
}

export async function buildStudioSnapshot(bookRoot: string): Promise<StudioSnapshot> {
  const root = path.resolve(bookRoot);
  const at = (rel: string) => resolveWithinBookRoot(root, rel);

  const [
    manuscript,
    premiseRaw,
    castRaw,
    arcRaw,
    axiomsRaw,
    styleGuideRaw,
    summariesJson,
    stateJson,
    foreshadowRaw,
    auditRaw,
    notes,
    workspaceStatus,
  ] = await Promise.all([
    readManuscript(root),
    readTextOptional(at('premise.md')),
    readTextOptional(at('cast.md')),
    readTextOptional(at('arc.md')),
    readTextOptional(at('canon/axioms/core.md')),
    readTextOptional(at('style_guide.md')),
    readJsonOptional<{ chapters?: Record<string, string> }>(at('.novel/summaries.json')),
    readJsonOptional<Record<string, unknown>>(at('.novel/state/materialized/latest.json')),
    readTextOptional(at('.novel/foreshadow/events.jsonl')),
    readTextOptional(at('.novel/audit.jsonl')),
    readEditorNotes(root),
    getWorkspaceStatus(root).catch(() => null),
  ]);

  const { bookRaw } = manuscript;
  const profileName = String(bookRaw.profile ?? 'mystery-mid');
  const genreProfile = await loadGenreProfile(root, profileName).catch(() => null);
  const targetWordRange: [number, number] | null = genreProfile
    ? [...genreProfile.pacing.targetWords] as [number, number]
    : [2500, 3500];

  const budgetConfig = ContextBudgetConfigSchema.parse(bookRaw.contextBudget ?? {});
  const measuredBudget = await measurePinnedBudget(root, budgetConfig).catch(() => ({
    axiomsChars: [...axiomsRaw.replace(/\r\n?/g, '\n')].length,
    axiomsLimit: budgetConfig.maxPinnedAxiomsChars,
    styleChars: [...styleGuideRaw.replace(/\r\n?/g, '\n')].length,
    styleLimit: budgetConfig.maxStyleGuideChars,
  }));
  const { axiomsChars, axiomsLimit, styleChars, styleLimit } = measuredBudget;

  const allGates = workspaceStatus?.gates ?? {};
  const prewriteGates: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(allGates)) {
    if (k.startsWith('prewrite:')) {
      prewriteGates[k] = v;
    }
  }

  // Parse audit log & count submit rounds per chapter
  const auditEntries: StudioAuditEntry[] = [];
  const submitCounts = new Map<string, number>();
  for (const line of auditRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const item = JSON.parse(trimmed) as {
        timestamp?: string;
        actor?: string;
        action?: string;
        target?: string;
        details?: Record<string, unknown>;
      };
      const action = String(item.action ?? '');
      const target = String(item.target ?? '');
      if (action === 'stage.submit' && target) {
        submitCounts.set(target, (submitCounts.get(target) ?? 0) + 1);
      }
      const det = item.details ?? {};
      let summary = '';
      if (det.verdict) summary = `verdict=${String(det.verdict)}`;
      else if (Array.isArray(det.committedScenes)) summary = `入库场景 ${det.committedScenes.join(', ')}`;
      else if (Array.isArray(det.sceneIds)) summary = `提交场景 ${det.sceneIds.join(', ')}`;
      else if (det.title) summary = String(det.title);
      auditEntries.push({
        timestamp: String(item.timestamp ?? ''),
        actor: String(item.actor ?? ''),
        action,
        target,
        summary,
      });
    } catch {
      // Ignore malformed audit line
    }
  }

  // Load scene deltas
  const sceneDeltas = await loadCommittedSceneDeltas(root);
  const deltasByChapter = new Map<string, StudioSceneDelta[]>();
  for (const d of sceneDeltas) {
    const list = deltasByChapter.get(d.chapterId) ?? [];
    list.push(d);
    deltasByChapter.set(d.chapterId, list);
  }

  const chapters: StudioChapter[] = await Promise.all(
    manuscript.chapters.map(async (chapter) => {
      const { id } = chapter;
      const baselineHash = sha256String(chapter.prose);
      const baseline = workspaceStatus?.baselines?.[id];
      const gateRecord = (allGates[id] ?? allGates[`chapter:${id}`] ?? null) as GateRecord | null;
      const committed = Boolean(gateRecord?.committedDeltaHash);
      const [activeRevision, reviewRaw] = await Promise.all([
        revisionStatus(root, id).catch(() => null),
        readJsonOptional(at(`.novel/reviews/${id}.json`)),
      ]);
      const targetHash = activeRevision?.candidateHash ?? baselineHash;
      const evidence = reviewRaw || gateRecord?.submission?.choiceId
        ? await reviewEvidence(root, id, targetHash, gateRecord ?? undefined).catch(() => null)
        : null;
      const currentFindings = evidence?.current ?? [];
      const reviewSummary: StudioChapterReviewSummary = {
        activeBlockingCount: currentFindings.filter((f) => f.severity === 'blocking').length,
        activeWarningCount: currentFindings.filter((f) => f.severity === 'warning').length,
        activeInfoCount: currentFindings.filter((f) => f.severity === 'info').length,
        staleBlockerCount: evidence?.previousBlockers.length ?? 0,
        missingRoles: Array.isArray(evidence?.missingRoles) ? evidence.missingRoles : [],
        candidateUnverified: evidence?.missingRoles === null,
        hasActiveCandidate: Boolean(activeRevision),
        findings: currentFindings.map((f) => ({
          id: f.id,
          dimension: f.dimension,
          severity: f.severity,
          message: f.message,
          startLine: f.startLine,
          endLine: f.endLine,
        })),
      };
      return {
        ...chapter,
        baselineHash,
        canAuthorize: !!allGates[id]?.committedDeltaHash && baseline?.hash === baselineHash && !baseline.permissionHash,
        committed,
        targetWords: targetWordRange,
        summary: summariesJson?.chapters?.[id] ?? null,
        gate: gateRecord,
        review: reviewRaw,
        reviewSummary,
        submitCount: submitCounts.get(id) ?? 0,
        deltas: deltasByChapter.get(id) ?? [],
      };
    }),
  );

  // Load parts
  const partFiles = await listFiles(at('outline/parts'), '.md');
  const parts: StudioPart[] = [];
  for (const file of partFiles) {
    const raw = await readTextOptional(at(`outline/parts/${file}`));
    const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, file);
    const fm = parsed.frontmatter;
    parts.push({
      id: String(fm.id || file.replace(/\.md$/, '')),
      title: String(fm.title || extractHeadingTitle(parsed.body, file.replace(/\.md$/, ''))),
      arcGoal: String(fm.arcGoal ?? ''),
      climax: String(fm.climax ?? ''),
      minChapters: typeof fm.minChapters === 'number' ? fm.minChapters : null,
      maxChapters: typeof fm.maxChapters === 'number' ? fm.maxChapters : null,
      events: toStringArray(fm.events),
      body: parsed.body.trim(),
    });
  }

  // Load events
  const eventFiles = await listFiles(at('outline/events'), '.md');
  const events: StudioEvent[] = [];
  for (const file of eventFiles) {
    const raw = await readTextOptional(at(`outline/events/${file}`));
    const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, file);
    const fm = parsed.frontmatter;
    events.push({
      id: String(fm.id || file.replace(/\.md$/, '')),
      partId: String(fm.partId ?? ''),
      title: String(fm.title || file.replace(/\.md$/, '')),
      turn: String(fm.turn ?? ''),
      consequence: String(fm.consequence ?? ''),
      pacingBeat: String(fm.pacingBeat ?? ''),
      suggestedChapters: fm.suggestedChapters !== undefined ? String(fm.suggestedChapters) : '',
      preconditions: toStringArray(fm.preconditions),
      postconditions: toStringArray(fm.postconditions),
      participants: toStringArray(fm.participants),
      locations: toStringArray(fm.locations),
      storyTime: (fm.storyTime as Record<string, unknown>) ?? null,
      scene: (fm.scene as Record<string, string>) ?? null,
      sequel: (fm.sequel as Record<string, string>) ?? null,
      body: parsed.body.trim(),
    });
  }

  // Load canon entities
  const entityFiles = await listFiles(at('canon/entities'), '.md');
  const entities: StudioEntity[] = [];
  for (const file of entityFiles) {
    const raw = await readTextOptional(at(`canon/entities/${file}`));
    const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, file);
    const fm = parsed.frontmatter;
    entities.push({
      id: String(fm.id || file.replace(/\.md$/, '')),
      type: String(fm.type || 'entity'),
      name: String(fm.name || fm.id || file.replace(/\.md$/, '')),
      aliases: toStringArray(fm.aliases),
      links: toStringArray(fm.links),
      eras: Array.isArray(fm.eras)
        ? (fm.eras as Array<{ id?: string; validFromStoryTime?: string; content?: string }>)
        : [],
      body: parsed.body.trim(),
    });
  }

  const plannedCast = parsePlannedCast(castRaw, entities);
  const stateTimeline = await buildTimeline(root, chapters);

  // Parse foreshadowing jsonl
  const foreshadowMap = new Map<string, StudioForeshadowEvent[]>();
  for (const line of foreshadowRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const ev = JSON.parse(trimmed) as StudioForeshadowEvent;
      if (!ev.foreshadowId) continue;
      const list = foreshadowMap.get(ev.foreshadowId) ?? [];
      list.push(ev);
      foreshadowMap.set(ev.foreshadowId, list);
    } catch {
      // Ignore malformed line
    }
  }

  const foreshadows: StudioForeshadowThread[] = [...foreshadowMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([id, evs]) => {
      const sorted = evs.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      const last = sorted[sorted.length - 1];
      const first = sorted[0];
      let status: StudioForeshadowThread['status'] = 'planted';
      if (last?.op === 'pay_off') status = 'paid_off';
      else if (last?.op === 'cancel') status = 'cancelled';
      else if (last?.op === 'advance') status = 'advanced';
      return {
        id,
        status,
        plantedChapter: first?.chapterId ?? null,
        lastChapter: last?.chapterId ?? null,
        description: first?.description ?? last?.description ?? '',
        events: sorted,
      };
    });

  const { totalWords, id, title } = manuscript;
  const paidOffForeshadowCount = foreshadows.filter((f) => f.status === 'paid_off').length;
  const openForeshadowCount = foreshadows.filter(
    (f) => f.status === 'planted' || f.status === 'advanced',
  ).length;
  const openNoteCount = notes.filter((n) => n.status === 'open').length;

  const bookYamlBytes = await fs.readFile(at('book.yaml')).catch(() => Buffer.alloc(0));
  const configHash = sha256String(bookYamlBytes);

  return {
    generatedAt: new Date().toISOString(),
    bookRoot: root,
    workspaceId: sha256String(root),
    book: {
      id,
      title,
      author: String(bookRaw.author || ''),
      targetChapters: typeof bookRaw.targetChapters === 'number' ? bookRaw.targetChapters : null,
      configHash,
      raw: bookRaw,
    },
    stats: {
      totalWords,
      chapterCount: chapters.length,
      partCount: parts.length,
      eventCount: events.length,
      entityCount: entities.length,
      openForeshadowCount,
      paidOffForeshadowCount,
      openNoteCount,
    },
    health: {
      profile: workspaceStatus?.profile ?? String(bookRaw.profile ?? 'default'),
      dirty: workspaceStatus?.dirty ?? [],
      stale: workspaceStatus?.stale ?? [],
      unscheduledForeshadow: workspaceStatus?.unscheduledForeshadow ?? [],
    },
    prewrite: {
      gates: prewriteGates,
      premise: premiseRaw,
      cast: castRaw,
      arc: arcRaw,
    },
    rules: {
      axioms: { content: axiomsRaw, chars: axiomsChars, limit: axiomsLimit },
      styleGuide: { content: styleGuideRaw, chars: styleChars, limit: styleLimit },
    },
    chapters,
    parts,
    events,
    entities,
    plannedCast,
    state: stateJson,
    stateTimeline,
    foreshadows,
    audit: auditEntries.slice(-100).reverse(),
    notes,
  };
}
