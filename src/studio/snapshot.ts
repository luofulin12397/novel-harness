import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseMarkdownWithFrontmatter } from '../storage/markdown.js';
import { resolveWithinBookRoot } from '../storage/path-guard.js';

export interface StudioChapter {
  id: string;
  title: string;
  wordCount: number;
  prose: string;
  summary: string | null;
  outline: {
    frontmatter: Record<string, unknown>;
    body: string;
  } | null;
  gate: Record<string, unknown> | null;
  review: Record<string, unknown> | null;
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
  state: Record<string, unknown> | null;
  foreshadows: StudioForeshadowThread[];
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

async function listMarkdownFiles(dirPath: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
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
  ]);

  const bookRaw = (bookYamlRaw ? parseYaml(bookYamlRaw) : {}) as Record<string, unknown>;
  const profileRaw = (profileYamlRaw ? parseYaml(profileYamlRaw) : {}) as Record<string, unknown>;
  const budgetCfg = (profileRaw.contextBudget ?? {}) as Record<string, unknown>;
  const axiomsLimit = typeof budgetCfg.maxPinnedAxiomsChars === 'number' ? budgetCfg.maxPinnedAxiomsChars : 1500;
  const styleLimit = typeof budgetCfg.maxStyleGuideChars === 'number' ? budgetCfg.maxStyleGuideChars : 1200;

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

  // Load chapter outlines
  const chapterOutlineFiles = await listMarkdownFiles(at('outline/chapters'));
  const chapterOutlines = new Map<string, { frontmatter: Record<string, unknown>; body: string }>();
  for (const file of chapterOutlineFiles) {
    const raw = await readTextOptional(at(`outline/chapters/${file}`));
    const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, file);
    const id = String(parsed.frontmatter.id || file.replace(/\.md$/, ''));
    chapterOutlines.set(id, { frontmatter: parsed.frontmatter, body: parsed.body.trim() });
  }

  // Load chapters
  const chapterFiles = await listMarkdownFiles(at('chapters'));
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
      prose: raw,
      summary,
      outline,
      gate,
      review,
      updatedAt: stat.mtime.toISOString(),
    });
  }

  // Load parts
  const partFiles = await listMarkdownFiles(at('outline/parts'));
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
  const eventFiles = await listMarkdownFiles(at('outline/events'));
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
  const entityFiles = await listMarkdownFiles(at('canon/entities'));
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
    state: stateJson,
    foreshadows,
  };
}
