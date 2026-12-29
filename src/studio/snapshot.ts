import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getWorkspaceStatus } from '../domain/status.js';
import { parseMarkdownWithFrontmatter } from '../storage/markdown.js';
import { resolveWithinBookRoot } from '../storage/path-guard.js';

export interface StudioMutation {
  type: string;
  characterId?: string;
  itemId?: string;
  locationId?: string;
  holderId?: string;
  propositionId?: string;
  stance?: string;
  truthValue?: boolean;
  key?: string;
  value?: unknown;
  evidenceQuote?: string;
}

export interface StudioSceneDelta {
  sceneId: string;
  chapterId: string;
  eventId?: string;
  pov?: string;
  storyTime?: Record<string, unknown>;
  mutations: StudioMutation[];
  committedAt?: string;
}

export interface StudioEditorNote {
  id: string;
  chapterId: string;
  quote: string;
  note: string;
  status: 'open' | 'resolved';
  createdAt: string;
}

export interface StudioChapter {
  id: string;
  title: string;
  wordCount: number;
  targetWords: [number, number] | null;
  prose: string;
  summary: string | null;
  outline: {
    frontmatter: Record<string, unknown>;
    body: string;
  } | null;
  gate: Record<string, unknown> | null;
  review: Record<string, unknown> | null;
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

export interface StudioTimelinePoint {
  chapterId: string;
  chapterTitle: string;
  asOfStoryTime: string;
  characters: Record<string, { alive: boolean; location: string | null; possessions: string[] }>;
  beliefs: Array<{ holderId: string; propositionId: string; stance: string; truthValue?: boolean }>;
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
  generatedAt: string;
  bookRoot: string;
  book: {
    id: string;
    title: string;
    author: string;
    targetChapters: number | null;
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

async function readTextOptional(absPath: string): Promise<string> {
  try {
    return await fs.readFile(absPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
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

async function listFiles(dirPath: string, ext: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith(ext))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

function countProseWords(markdown: string): number {
  const stripped = markdown
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/^#+\s.*$/gm, '')
    .replace(/\s+/g, '');
  return [...stripped].length;
}

function extractHeadingTitle(markdown: string, fallback: string): string {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match?.[1]?.trim() || fallback;
}

function normalizeLf(text: string): string {
  return text.replace(/\r\n?/g, '\n');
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

function replayTimeline(
  chapters: Array<{ id: string; title: string }>,
  sceneDeltas: StudioSceneDelta[],
): StudioTimelinePoint[] {
  const chars: Record<string, { alive: boolean; location: string | null; possessions: string[] }> = {};
  const beliefMap = new Map<
    string,
    { holderId: string; propositionId: string; stance: string; truthValue?: boolean }
  >();
  let asOf = '';

  const deltasByCh = new Map<string, StudioSceneDelta[]>();
  for (const d of sceneDeltas) {
    const list = deltasByCh.get(d.chapterId) ?? [];
    list.push(d);
    deltasByCh.set(d.chapterId, list);
  }

  const ensureChar = (cid: string) => {
    if (!chars[cid]) chars[cid] = { alive: true, location: null, possessions: [] };
    return chars[cid];
  };

  const timeline: StudioTimelinePoint[] = [];
  for (const ch of chapters) {
    const list = deltasByCh.get(ch.id) ?? [];
    for (const sc of list) {
      if (sc.storyTime?.orderKey) asOf = String(sc.storyTime.orderKey);
      for (const m of sc.mutations ?? []) {
        if (m.type === 'character.location' && m.characterId) {
          ensureChar(m.characterId).location = m.locationId ?? null;
        } else if (m.type === 'character.possession.add' && m.characterId && m.itemId) {
          const c = ensureChar(m.characterId);
          if (!c.possessions.includes(m.itemId)) c.possessions.push(m.itemId);
        } else if (m.type === 'character.possession.remove' && m.characterId && m.itemId) {
          const c = ensureChar(m.characterId);
          c.possessions = c.possessions.filter((x) => x !== m.itemId);
        } else if (m.type === 'character.alive' && m.characterId) {
          ensureChar(m.characterId).alive = Boolean(m.value);
        } else if (m.type === 'epistemic.belief' && m.holderId && m.propositionId && m.stance) {
          const key = `${m.holderId}::${m.propositionId}`;
          beliefMap.set(key, {
            holderId: m.holderId,
            propositionId: m.propositionId,
            stance: m.stance,
            truthValue: m.truthValue,
          });
        }
      }
    }

    // Snapshot deep copy after this chapter
    const charCopy: StudioTimelinePoint['characters'] = {};
    for (const [k, v] of Object.entries(chars)) {
      charCopy[k] = { alive: v.alive, location: v.location, possessions: [...v.possessions] };
    }
    timeline.push({
      chapterId: ch.id,
      chapterTitle: ch.title,
      asOfStoryTime: asOf || '开局',
      characters: charCopy,
      beliefs: [...beliefMap.values()].map((b) => ({ ...b })),
    });
  }

  return timeline;
}

export async function readEditorNotes(bookRoot: string): Promise<StudioEditorNote[]> {
  const abs = resolveWithinBookRoot(path.resolve(bookRoot), '.novel/studio-notes.json');
  const data = await readJsonOptional<StudioEditorNote[]>(abs);
  return Array.isArray(data) ? data : [];
}

export async function writeEditorNotes(bookRoot: string, notes: StudioEditorNote[]): Promise<void> {
  const abs = resolveWithinBookRoot(path.resolve(bookRoot), '.novel/studio-notes.json');
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, JSON.stringify(notes, null, 2), 'utf8');
}

export async function buildExportDocument(
  bookRoot: string,
  format: 'txt' | 'md',
): Promise<{ filename: string; content: string; contentType: string }> {
  const snap = await buildStudioSnapshot(bookRoot);
  const safeTitle = snap.book.title.replace(/[/\\:*?"<>|]/g, '_') || snap.book.id;
  if (format === 'md') {
    const parts = [
      `# ${snap.book.title}\n`,
      `> 累计 ${snap.stats.chapterCount} 章 · ${snap.stats.totalWords.toLocaleString('zh-CN')} 字 · 导出时间 ${snap.generatedAt}\n`,
      ...snap.chapters.map((c) => c.prose.trim()),
    ];
    return {
      filename: `${safeTitle}.md`,
      content: parts.join('\n\n---\n\n') + '\n',
      contentType: 'text/markdown; charset=utf-8',
    };
  }
  const txtChapters = snap.chapters.map((c) => {
    const body = c.prose
      .replace(/^---[\s\S]*?---\r?\n?/, '')
      .replace(/^#\s+.*\r?\n?/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    return `${c.title}\n\n${body}`;
  });
  const header = `${snap.book.title}\n共 ${snap.stats.chapterCount} 章 · ${snap.stats.totalWords} 字\n========================================\n\n`;
  return {
    filename: `${safeTitle}.txt`,
    content: header + txtChapters.join('\n\n\n') + '\n',
    contentType: 'text/plain; charset=utf-8',
  };
}

export async function buildStudioSnapshot(bookRoot: string): Promise<StudioSnapshot> {
  const root = path.resolve(bookRoot);
  const at = (rel: string) => resolveWithinBookRoot(root, rel);

  const [
    bookYamlRaw,
    profileYamlRaw,
    premiseRaw,
    castRaw,
    arcRaw,
    axiomsRaw,
    styleGuideRaw,
    gatesJson,
    summariesJson,
    stateJson,
    foreshadowRaw,
    auditRaw,
    notes,
    workspaceStatus,
  ] = await Promise.all([
    readTextOptional(at('book.yaml')),
    readTextOptional(at('profile/default.yaml')),
    readTextOptional(at('premise.md')),
    readTextOptional(at('cast.md')),
    readTextOptional(at('arc.md')),
    readTextOptional(at('canon/axioms/core.md')),
    readTextOptional(at('style_guide.md')),
    readJsonOptional<Record<string, Record<string, unknown>>>(at('.novel/gates.json')),
    readJsonOptional<{ chapters?: Record<string, string> }>(at('.novel/summaries.json')),
    readJsonOptional<Record<string, unknown>>(at('.novel/state/materialized/latest.json')),
    readTextOptional(at('.novel/foreshadow/events.jsonl')),
    readTextOptional(at('.novel/audit.jsonl')),
    readEditorNotes(root),
    getWorkspaceStatus(root).catch(() => null),
  ]);

  const bookRaw = (bookYamlRaw ? parseYaml(bookYamlRaw) : {}) as Record<string, unknown>;
  const profileRaw = (profileYamlRaw ? parseYaml(profileYamlRaw) : {}) as Record<string, unknown>;
  const budgetCfg = (profileRaw.contextBudget ?? {}) as Record<string, unknown>;
  const axiomsLimit = typeof budgetCfg.maxPinnedAxiomsChars === 'number' ? budgetCfg.maxPinnedAxiomsChars : 1500;
  const styleLimit = typeof budgetCfg.maxStyleGuideChars === 'number' ? budgetCfg.maxStyleGuideChars : 1200;
  const targetWordRange: [number, number] | null =
    Array.isArray((profileRaw.chapterLength as Record<string, unknown> | undefined)?.targetWords)
      ? ((profileRaw.chapterLength as { targetWords: [number, number] }).targetWords)
      : [2500, 3500];

  const parsedAxioms = axiomsRaw ? parseMarkdownWithFrontmatter(axiomsRaw) : { frontmatter: {}, body: '' };
  const axiomEras = Array.isArray((parsedAxioms.frontmatter as Record<string, unknown>).eras)
    ? ((parsedAxioms.frontmatter as Record<string, unknown>).eras as Array<{ content?: string }>)
    : [];
  const axiomsChars = axiomEras.length
    ? axiomEras.reduce((sum, era) => sum + [...normalizeLf(String(era.content ?? ''))].length, 0)
    : [...normalizeLf(axiomsRaw)].length;
  const styleChars = [...normalizeLf(styleGuideRaw)].length;

  const allGates = (gatesJson && typeof gatesJson === 'object' ? gatesJson : {}) as Record<
    string,
    Record<string, unknown>
  >;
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
  const sceneFiles = await listFiles(at('.novel/state/scenes'), '.json');
  const sceneDeltas: StudioSceneDelta[] = [];
  for (const file of sceneFiles) {
    const d = await readJsonOptional<StudioSceneDelta>(at(`.novel/state/scenes/${file}`));
    if (d && d.sceneId) sceneDeltas.push(d);
  }
  const deltasByChapter = new Map<string, StudioSceneDelta[]>();
  for (const d of sceneDeltas) {
    const list = deltasByChapter.get(d.chapterId) ?? [];
    list.push(d);
    deltasByChapter.set(d.chapterId, list);
  }

  // Load chapter outlines
  const chapterOutlineFiles = await listFiles(at('outline/chapters'), '.md');
  const chapterOutlines = new Map<string, { frontmatter: Record<string, unknown>; body: string }>();
  for (const file of chapterOutlineFiles) {
    const raw = await readTextOptional(at(`outline/chapters/${file}`));
    const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, file);
    const id = String(parsed.frontmatter.id || file.replace(/\.md$/, ''));
    chapterOutlines.set(id, { frontmatter: parsed.frontmatter, body: parsed.body.trim() });
  }

  // Load chapters
  const chapterFiles = await listFiles(at('chapters'), '.md');
  const chapters: StudioChapter[] = [];
  for (const file of chapterFiles) {
    const abs = at(`chapters/${file}`);
    const [raw, stat] = await Promise.all([readTextOptional(abs), fs.stat(abs)]);
    const id = file.replace(/\.md$/, '');
    const outline = chapterOutlines.get(id) ?? null;
    const review = await readJsonOptional<Record<string, unknown>>(at(`.novel/reviews/${id}.json`));
    const gate = allGates[`chapter:${id}`] ?? allGates[id] ?? null;
    const summary = summariesJson?.chapters?.[id] ?? null;
    const outlineTitle = outline?.frontmatter?.title ? String(outline.frontmatter.title) : '';
    chapters.push({
      id,
      title: extractHeadingTitle(raw, outlineTitle || id),
      wordCount: countProseWords(raw),
      targetWords: targetWordRange,
      prose: raw,
      summary,
      outline,
      gate,
      review,
      submitCount: submitCounts.get(id) ?? 0,
      deltas: deltasByChapter.get(id) ?? [],
      updatedAt: stat.mtime.toISOString(),
    });
  }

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
  const stateTimeline = replayTimeline(
    chapters.map((c) => ({ id: c.id, title: c.title })),
    sceneDeltas,
  );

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

  const totalWords = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
  const paidOffForeshadowCount = foreshadows.filter((f) => f.status === 'paid_off').length;
  const openForeshadowCount = foreshadows.filter(
    (f) => f.status === 'planted' || f.status === 'advanced',
  ).length;
  const openNoteCount = notes.filter((n) => n.status === 'open').length;

  return {
    generatedAt: new Date().toISOString(),
    bookRoot: root,
    book: {
      id: String(bookRaw.id || path.basename(root)),
      title: String(bookRaw.title || path.basename(root)),
      author: String(bookRaw.author || ''),
      targetChapters: typeof bookRaw.targetChapters === 'number' ? bookRaw.targetChapters : null,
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
