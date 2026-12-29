import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXIT_GATE_BLOCK,
  EXIT_OK,
  EXIT_SYSTEM_ERROR,
  ForeshadowEventSchema,
  GatesLedgerSchema,
  SummariesLedgerSchema,
  WORKSPACE_PATHS,
  appendJsonl,
  approveGate,
  atomicWriteJson,
  buildContextPack,
  estimateTokens,
  expandProseContext,
  initBookWorkspace,
  readJsonFile,
  runCli,
  serializeMarkdownWithFrontmatter,
  sha256File,
  stageCommit,
  stageSubmit,
  type CliIo,
  type StateDelta,
  type TokenEstimator,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-ctx-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMemoryIo(): { io: CliIo; stdout: () => string; stderr: () => string } {
  let out = '';
  let err = '';
  return {
    io: {
      stdout: (chunk) => {
        out += chunk;
      },
      stderr: (chunk) => {
        err += chunk;
      },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

async function writeMd(
  bookRoot: string,
  relPath: string,
  frontmatter: Record<string, unknown>,
  body: string,
): Promise<string> {
  const full = path.join(bookRoot, relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, serializeMarkdownWithFrontmatter(frontmatter, body), 'utf8');
  return full;
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function writePassingCriticReport(bookRoot: string, chapterId: string): Promise<string> {
  const reportPath = path.join(bookRoot, `${chapterId}-critic-pass.json`);
  await writeJson(reportPath, {
    chapterId,
    passed: true,
    deltaAuditPassed: true,
    critics: [
      { critic: 'consistency', passed: true, issues: [] },
      { critic: 'reader', passed: true, issues: [] },
    ],
  });
  return reportPath;
}

async function setupRichWorkspace(bookRoot: string, approve = true): Promise<void> {
  await initBookWorkspace({ bookRoot, title: 'Harbor of Ash' });
  const profilePath = path.join(bookRoot, WORKSPACE_PATHS.defaultProfile);
  const profileRaw = await fs.readFile(profilePath, 'utf8');
  await fs.writeFile(
    profilePath,
    profileRaw.replace(/targetWords:\s*\n\s*-\s*\d+\s*\n\s*-\s*\d+/, 'targetWords:\n    - 1\n    - 5000'),
    'utf8',
  );

  // Outline: Book -> Part -> Events -> Chapters (including a flashback ch-003 to era1!)
  await writeMd(
    bookRoot,
    WORKSPACE_PATHS.bookOutline,
    {
      id: 'book-01',
      type: 'book',
      title: 'Harbor of Ash',
      parts: ['part-01'],
      premise: 'A detective uncovers a smuggling ring tied to an old dock fire.',
    },
    'Main book premise body.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.partsDir, 'part-01.md'),
    {
      id: 'part-01',
      type: 'part',
      bookId: 'book-01',
      title: 'Part I: The Fog',
      arcGoal: 'Expose the dockmaster and recover the iron ledger.',
      climax: 'Confrontation at the sunken pier.',
      events: ['ev-001', 'ev-002', 'ev-003'],
    },
    'Part I notes.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.eventsDir, 'ev-001.md'),
    {
      id: 'ev-001',
      type: 'event',
      partId: 'part-01',
      title: 'The Fire Night',
      preconditions: [],
      postconditions: [],
      participants: ['char:lin'],
      locations: ['loc:dock'],
      scene: { goal: 'Inspect pier', conflict: 'Ambush', outcome: 'Escapes with key' },
      sequel: { reaction: 'Shock', dilemma: 'Trust Su?', decision: 'Hide key' },
    },
    'Event 1',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.eventsDir, 'ev-002.md'),
    {
      id: 'ev-002',
      type: 'event',
      partId: 'part-01',
      title: 'Modern Investigation',
      preconditions: [],
      postconditions: [],
      participants: ['char:lin'],
      locations: ['loc:dock'],
      scene: { goal: 'Search ruins', conflict: 'Guards', outcome: 'Finds glove' },
      sequel: { reaction: 'Suspicion', dilemma: 'Confront?', decision: 'Recall night' },
    },
    'Event 2',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.eventsDir, 'ev-003.md'),
    {
      id: 'ev-003',
      type: 'event',
      partId: 'part-01',
      title: 'Flashback to Old Dock',
      preconditions: [],
      postconditions: [],
      participants: ['char:lin'],
      locations: ['loc:dock'],
      scene: { goal: 'Meet informant', conflict: 'Storm', outcome: 'Receives bell' },
      sequel: { reaction: 'Dread', dilemma: 'Warn guild?', decision: 'Keep quiet' },
    },
    'Event 3',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-001.md'),
    {
      id: 'ch-001',
      type: 'chapter',
      title: 'Chapter 1',
      eventIds: ['ev-001'],
      pov: 'char:lin',
      hook: 'The brass key glows cold.',
      scenes: [
        {
          id: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          location: 'loc:dock',
          pov: 'char:lin',
          eventId: 'ev-001',
          entities: ['char:lin', 'loc:dock'],
        },
      ],
    },
    'Chapter 1 plan.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-002.md'),
    {
      id: 'ch-002',
      type: 'chapter',
      title: 'Chapter 2',
      eventIds: ['ev-002'],
      pov: 'char:lin',
      hook: 'A burnt ledger.',
      scenes: [
        {
          id: 'sc-002',
          storyTime: { era: 'era2', day: 10, slot: 1, orderKey: 'era2:d10:s01' },
          location: 'loc:dock',
          pov: 'char:lin',
          eventId: 'ev-002',
          entities: ['char:lin', 'loc:dock'],
        },
      ],
    },
    'Chapter 2 plan.',
  );

  // ch-003 is a flashback to era1:d01:s02 (after ch-001, BEFORE ch-002 in StoryTime!)
  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-003.md'),
    {
      id: 'ch-003',
      type: 'chapter',
      title: 'Chapter 3 (Flashback)',
      eventIds: ['ev-003'],
      pov: 'char:lin',
      hook: 'The cracked bell rings once.',
      scenes: [
        {
          id: 'sc-003',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
          location: 'loc:dock',
          pov: 'char:lin',
          eventId: 'ev-003',
          entities: ['char:lin', 'loc:dock'],
        },
      ],
    },
    'Flashback chapter plan.',
  );

  // Canon: Pinned Axiom + 0-hop -> 1-hop -> 2-hop -> 3-hop chain + omitted secret entity with aliases
  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.axiomsDir, 'no-teleport.md'),
    {
      id: 'axiom:no-teleport',
      type: 'axiom',
      pinned: true,
      name: 'No Teleportation',
    },
    'Spatial teleportation is impossible and always fatal.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'char-lin.md'),
    {
      id: 'char:lin',
      type: 'character',
      name: '林深',
      aliases: ['Lin Shen', 'Inspector Lin'],
      links: ['faction:guild'],
    },
    'Senior harbor inspector.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'loc-dock.md'),
    {
      id: 'loc:dock',
      type: 'location',
      name: '旧码头',
      aliases: ['Old Dock'],
      links: [],
      eras: [
        {
          id: 'era1',
          validFromStoryTime: 'era1:d01:s01',
          validUntilStoryTime: 'era1:d99:s99',
          content: 'ERA1_INTACT_WOODEN_DOCK: Busy timber piers before the great fire.',
        },
        {
          id: 'era2',
          validFromStoryTime: 'era2:d01:s01',
          content: 'ERA2_CHARRED_RUINS: Collapsed black pilings after the great fire.',
        },
      ],
    },
    '',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'faction-guild.md'),
    {
      id: 'faction:guild',
      type: 'faction',
      name: 'Dock Guild',
      links: ['rule:oath'],
    },
    '1-hop faction controlling harbor tariffs.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'rule-oath.md'),
    {
      id: 'rule:oath',
      type: 'rule',
      name: 'Guild Oath',
      links: ['char:far-away'],
    },
    '2-hop rule: members never betray the harbor ledger.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'char-far-away.md'),
    {
      id: 'char:far-away',
      type: 'character',
      name: 'Distant Senator',
      links: [],
    },
    '3-hop entity that must NOT appear in 2-hop outline slice.',
  );

  // Entity NOT linked from outline, with CJK and Latin aliases, and era-versioned lore!
  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'char-su.md'),
    {
      id: 'char:su',
      type: 'character',
      name: '苏晚',
      aliases: ['黑手套', 'Velvet Hand'],
      links: [],
      eras: [
        {
          id: 'era1',
          validFromStoryTime: 'era1:d01:s01',
          validUntilStoryTime: 'era1:d99:s99',
          content: 'ERA1_SU: Undercover bookkeeper working at the timber piers.',
        },
        {
          id: 'era2',
          validFromStoryTime: 'era2:d01:s01',
          content: 'ERA2_SU: Fugitive syndicate leader in hiding.',
        },
      ],
    },
    '',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.entitiesDir, 'item-key.md'),
    {
      id: 'item:iron_key',
      type: 'item',
      name: '铜钥匙',
      aliases: ['Iron Key'],
      links: [],
    },
    'Opens the harbor vault.',
  );

  if (approve) await approveGate({ bookRoot, targetId: 'book' });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Context Pack Assembly & Prose Expansion (Ticket 06)', () => {
  it('estimates tokens heuristically for CJK (~1.5 chars/token) and Latin (~4 chars/token)', () => {
    expect(estimateTokens('')).toBe(0);
    // 15 CJK chars -> 15 / 1.5 = 10 tokens
    expect(estimateTokens('林深站在旧码头看着黑雾缓缓升起')).toBe(10);
    // 16 Latin chars -> 16 / 4 = 4 tokens
    expect(estimateTokens('1234567890123456')).toBe(4);
    // Mixed: 3 CJK (2 tokens) + 8 Latin (2 tokens) = 4 tokens
    expect(estimateTokens('林深啊abcdefgh')).toBe(4);
  });

  it('assembles Stage 1 Context Pack with Pinned Axioms, 2-hop Era-appropriate Canon, Story-Time State, and asOf Foreshadowing', async () => {
    const bookRoot = await makeTempDir();
    await setupRichWorkspace(bookRoot);

    // Commit ch-001 (era1:d01:s01) and ch-002 (era2:d10:s01)
    await writeMd(bookRoot, 'chapters/ch-001.md', { id: 'ch-001' }, '林深拿起了铜钥匙，站在旧码头。');
    const delta1Path = path.join(bookRoot, 'delta1.json');
    const delta1: StateDelta = {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:dock',
              evidenceQuote: '站在旧码头',
            },
            {
              type: 'character.possession.add',
              characterId: 'char:lin',
              itemId: 'item:iron_key',
              evidenceQuote: '林深拿起了铜钥匙',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-001',
          op: 'plant',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-003' },
          description: 'Cracked brass bell',
          evidenceQuote: '站在旧码头',
        },
      ],
      callbackAdds: [],
      summary: 'Ch1 summary: Lin finds the iron key at the intact dock.',
      sourceHashes: {},
    };
    await writeJson(delta1Path, delta1);
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: delta1Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-001'),
    });

    await writeMd(bookRoot, 'chapters/ch-002.md', { id: 'ch-002' }, '十年后林深左臂受伤，在废墟找到手套。');
    const delta2Path = path.join(bookRoot, 'delta2.json');
    const delta2: StateDelta = {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era2', day: 10, slot: 1, orderKey: 'era2:d10:s01' },
          mutations: [
            {
              type: 'character.injury.add',
              characterId: 'char:lin',
              injury: 'era2_left_arm_burn',
              evidenceQuote: '十年后林深左臂受伤',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Ch2 summary: Ten years later Lin investigates the ruins.',
      sourceHashes: {},
    };
    await writeJson(delta2Path, delta2);
    await stageSubmit({ bookRoot, chapterId: 'ch-002', deltaFilePath: delta2Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-002',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-002'),
    });

    // Append a future chapter foreshadowing event (ch-005) to verify asOf(ch-003) does not leak it
    const foreshadowPath = path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    await appendJsonl(
      foreshadowPath,
      {
        seq: 99,
        foreshadowId: 'fs-future',
        op: 'plant',
        chapterId: 'ch-005',
        storyTime: { era: 'era2', day: 20, slot: 1, orderKey: 'era2:d20:s01' },
        origin: 'outline',
        revealMode: 'forward',
        targetAnchor: { partId: 'part-01' },
        description: 'Future secret from ch-005',
      },
      ForeshadowEventSchema,
    );

    // Build Context Pack for ch-003 (flashback to era1:d01:s02!)
    const res = await buildContextPack(bookRoot, { chapterId: 'ch-003', budget: 12000 });

    expect(res.chapterId).toBe('ch-003');
    expect(res.storyTimeRange).toEqual({ from: 'era1:d01:s02', to: 'era1:d01:s02' });
    expect(res.tokenEstimate).toBeLessThanOrEqual(12000);

    // 100% Pinned Axioms present
    expect(res.pack.pinnedAxioms.map((a) => a.id)).toEqual(['axiom:no-teleport']);

    // 2-hop Canon scope: char:lin (0), loc:dock (0), faction:guild (1), rule:oath (2); NO char:far-away (3) or char:su (unlinked)
    const cardIds = res.pack.canonCards.map((c) => c.id);
    expect(cardIds).toContain('char:lin');
    expect(cardIds).toContain('loc:dock');
    expect(cardIds).toContain('faction:guild');
    expect(cardIds).toContain('rule:oath');
    expect(cardIds).not.toContain('char:far-away');
    expect(cardIds).not.toContain('char:su');

    // Era-appropriate Canon resolution: loc:dock must have era1 content, NOT era2
    const dockCard = res.pack.canonCards.find((c) => c.id === 'loc:dock');
    expect(dockCard?.eraId).toBe('era1');
    expect(dockCard?.content).toContain('ERA1_INTACT_WOODEN_DOCK');
    expect(dockCard?.content).not.toContain('ERA2_CHARRED_RUINS');

    // Story-Time Continuity State slice: Lin has iron_key from era1:d01:s01, NOT era2_left_arm_burn from era2:d10:s01!
    expect(res.pack.continuitySlice.characters['char:lin']?.possessions).toEqual(['item:iron_key']);
    expect(res.pack.continuitySlice.characters['char:lin']?.injuries).toEqual([]);

    // Active foreshadowing asOf(ch-003): includes fs-001, excludes fs-future from ch-005
    expect(res.pack.activeForeshadowing.map((f) => f.foreshadowId)).toEqual(['fs-001']);

    // Recent summaries include ch-001 and ch-002 in order
    expect(res.pack.summaries.recentChapters.map((s) => s.chapterId)).toEqual(['ch-001', 'ch-002']);

    // Custom swappable TokenEstimator works
    const customEstimator: TokenEstimator = {
      estimateText: () => 42,
      estimateValue: () => 42,
    };
    const customRes = await buildContextPack(bookRoot, {
      chapterId: 'ch-003',
      budget: 100,
      estimator: customEstimator,
    });
    expect(customRes.tokenEstimate).toBe(42);
  });

  it('passes 200-chapter synthetic book stress test within budget while retaining 100% of Pinned Axioms', async () => {
    const bookRoot = await makeTempDir('novel-stress-200-');
    await initBookWorkspace({ bookRoot, title: '200-Chapter Epic' });

    await writeMd(
      bookRoot,
      WORKSPACE_PATHS.bookOutline,
      { id: 'book-epic', type: 'book', title: '200-Chapter Epic', parts: ['part-01'] },
      'A sweeping 200-chapter saga.',
    );
    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.partsDir, 'part-01.md'),
      {
        id: 'part-01',
        type: 'part',
        title: 'Part 1',
        arcGoal: 'Survive the long winter.',
        climax: 'The gate opens.',
      },
      'Part 1',
    );
    await approveGate({ bookRoot, targetId: 'book' });
    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.eventsDir, 'ev-200.md'),
      {
        id: 'ev-200',
        type: 'event',
        partId: 'part-01',
        title: 'Final Reckoning',
        preconditions: [],
        postconditions: [],
        participants: ['char:hero'],
        locations: ['loc:citadel'],
        scene: { goal: 'Enter', conflict: 'Guard', outcome: 'Victory' },
        sequel: { reaction: 'Relief', dilemma: 'Spare?', decision: 'Mercy' },
      },
      'Final event',
    );

    // 10 Pinned Axioms that MUST NEVER be truncated
    const expectedAxiomIds: string[] = [];
    for (let i = 1; i <= 10; i += 1) {
      const id = `axiom:law-${String(i).padStart(2, '0')}`;
      expectedAxiomIds.push(id);
      await writeMd(
        bookRoot,
        path.posix.join(WORKSPACE_PATHS.axiomsDir, `law-${String(i).padStart(2, '0')}.md`),
        { id, type: 'axiom', pinned: true, name: `Inviolable Law ${i}` },
        `Global rule #${i}: Magic always exacts an equal blood price and cannot revive the dead.`,
      );
    }

    // 1-hop and 2-hop Canon graph with heavy descriptions
    const hop1Ids: string[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const h1 = `faction:f-${String(i).padStart(2, '0')}`;
      const h2 = `rule:r-${String(i).padStart(2, '0')}`;
      hop1Ids.push(h1);
      await writeMd(
        bookRoot,
        path.posix.join(WORKSPACE_PATHS.entitiesDir, `f-${String(i).padStart(2, '0')}.md`),
        { id: h1, type: 'faction', name: `Faction ${i}`, links: [h2] },
        `Detailed faction ${i} history. `.repeat(25),
      );
      await writeMd(
        bookRoot,
        path.posix.join(WORKSPACE_PATHS.entitiesDir, `r-${String(i).padStart(2, '0')}.md`),
        { id: h2, type: 'rule', name: `Rule ${i}`, links: [] },
        `Detailed 2-hop rule ${i} clause. `.repeat(25),
      );
    }

    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.entitiesDir, 'char-hero.md'),
      { id: 'char:hero', type: 'character', name: 'Hero', links: hop1Ids },
      'Protagonist of the 200-chapter epic.',
    );
    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.entitiesDir, 'loc-citadel.md'),
      { id: 'loc:citadel', type: 'location', name: 'Citadel', links: [] },
      'Northern fortress.',
    );

    // Chapter 200 outline
    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-200.md'),
      {
        id: 'ch-200',
        type: 'chapter',
        title: 'Chapter 200',
        eventIds: ['ev-200'],
        pov: 'char:hero',
        hook: 'The final seal breaks.',
        scenes: [
          {
            id: 'sc-200',
            storyTime: { era: 'era1', day: 200, slot: 1, orderKey: 'era1:d200:s01' },
            location: 'loc:citadel',
            pov: 'char:hero',
            eventId: 'ev-200',
            entities: ['char:hero', 'loc:citadel'],
          },
        ],
      },
      'Chapter 200 plan.',
    );

    // 199 prior chapter summaries (~250 chars each -> ~15,000+ tokens alone!)
    const chaptersMap: Record<string, string> = {};
    for (let i = 1; i <= 199; i += 1) {
      const cid = `ch-${String(i).padStart(3, '0')}`;
      chaptersMap[cid] =
        `第${i}章摘要：主角在漫长旅途中调查线索，与各方势力周旋并推进主线剧情，发现了关于古老契约的新证据。`.repeat(3);
    }
    const summariesPath = path.join(bookRoot, WORKSPACE_PATHS.summaries);
    await atomicWriteJson(
      summariesPath,
      SummariesLedgerSchema.parse({
        schemaVersion: 1,
        book: 'A 200-chapter epic.',
        parts: { 'part-01': 'Part 1 long summary. '.repeat(30) },
        chapters: chaptersMap,
      }),
    );

    const budget = 3500;
    const res1 = await buildContextPack(bookRoot, { chapterId: 'ch-200', budget });
    const res2 = await buildContextPack(bookRoot, { chapterId: 'ch-200', budget });

    // Strict budget compliance
    expect(res1.tokenEstimate).toBeLessThanOrEqual(budget);
    expect(res1.trimmedSections).toContain('summaries.recentChapters');
    // 100% of Pinned Axioms retained!
    expect(res1.pack.pinnedAxioms.map((a) => a.id)).toEqual(expectedAxiomIds);
    // Deterministic output across runs
    expect(JSON.stringify(res1)).toBe(JSON.stringify(res2));

    // If budget is smaller than Pinned Axioms + mandatory core, refuse with exit code 4 (NEVER truncate Axioms!)
    const { io, stdout } = createMemoryIo();
    const exitCode = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-200', '--budget', '100'],
      io,
    );
    expect(exitCode).toBe(EXIT_GATE_BLOCK);
    const errPayload = JSON.parse(stdout()) as { ok: false; error: { code: string; exitCode: number } };
    expect(errPayload.error.code).toBe('CONTEXT_BUDGET_EXCEEDED');
    expect(errPayload.error.exitCode).toBe(EXIT_GATE_BLOCK);
  });

  it('refuses context build with exit code 4 when an upstream Chapter or Canon file is dirty', async () => {
    const bookRoot = await makeTempDir('novel-dirty-');
    await setupRichWorkspace(bookRoot);

    // Commit ch-002 cleanly
    const ch2Path = await writeMd(
      bookRoot,
      'chapters/ch-002.md',
      { id: 'ch-002' },
      '林深站在旧码头。',
    );
    const delta2Path = path.join(bookRoot, 'delta2.json');
    await writeJson(delta2Path, {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era2', day: 10, slot: 1, orderKey: 'era2:d10:s01' },
          mutations: [],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Ch2',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-002', deltaFilePath: delta2Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-002',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-002'),
    });

    // Human edits ch-002.md directly -> triggers dirty hash mismatch
    await fs.writeFile(ch2Path, '---\nid: ch-002\n---\n人工直接改写了第二章正文。\n', 'utf8');

    const { io, stdout } = createMemoryIo();
    const exitCode = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-003'],
      io,
    );
    expect(exitCode).toBe(EXIT_GATE_BLOCK);
    const payload = JSON.parse(stdout()) as { ok: false; error: { code: string } };
    expect(payload.error.code).toBe('DIRTY_UPSTREAM_BLOCK');

    // Now test dirty Canon file blocking ch-001
    const bookRoot2 = await makeTempDir('novel-dirty-canon-');
    await setupRichWorkspace(bookRoot2);
    const canonRel = path.posix.join(WORKSPACE_PATHS.axiomsDir, 'no-teleport.md');
    const canonAbs = path.join(bookRoot2, canonRel);
    const origHash = await sha256File(canonAbs);
    const gatesPath = path.join(bookRoot2, WORKSPACE_PATHS.gates);
    const gates = await readJsonFile(gatesPath, GatesLedgerSchema);
    await atomicWriteJson(
      gatesPath,
      GatesLedgerSchema.parse({
        ...gates,
        gates: {
          ...gates.gates,
          'book-01': {
            targetId: 'book-01',
            targetType: 'book',
            status: 'approved',
            retryCount: 0,
            sourceHashes: { [canonRel]: origHash },
            updatedAt: new Date().toISOString(),
          },
        },
      }),
    );
    await fs.appendFile(canonAbs, '\nUnauthorized manual edit.\n', 'utf8');

    const mem2 = createMemoryIo();
    const exitCode2 = await runCli(
      ['node', 'novel', '--book', bookRoot2, '--json', 'context', 'build', '--chapter', 'ch-001'],
      mem2.io,
    );
    expect(exitCode2).toBe(EXIT_GATE_BLOCK);
    const payload2 = JSON.parse(mem2.stdout()) as { ok: false; error: { code: string } };
    expect(payload2.error.code).toBe('DIRTY_UPSTREAM_BLOCK');
  });

  it('Stage 2 expand-prose recalls unreferenced Canon entities and aliases with Era-appropriate cards and Story-Time state', async () => {
    const bookRoot = await makeTempDir('novel-expand-');
    await setupRichWorkspace(bookRoot);

    // Commit ch-001 (era1:d01:s01) setting state for char:su (omitted from ch-003 outline!) and item:iron_key
    await writeMd(bookRoot, 'chapters/ch-001.md', { id: 'ch-001' }, '苏晚带着铜钥匙在旧码头怀疑林深。');
    const delta1Path = path.join(bookRoot, 'delta1.json');
    await writeJson(delta1Path, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:su',
              location: 'loc:dock',
              evidenceQuote: '在旧码头',
            },
            {
              type: 'character.possession.add',
              characterId: 'char:su',
              itemId: 'item:iron_key',
              evidenceQuote: '苏晚带着铜钥匙',
            },
            {
              type: 'epistemic.belief',
              holderId: 'char:su',
              propositionId: 'prop:lin_knows_ledger',
              stance: 'suspects',
              truthValue: true,
              evidenceQuote: '怀疑林深',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Ch1',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: delta1Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-001'),
    });

    // Missing prose file -> exit code 1
    const memMissing = createMemoryIo();
    const missingExit = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'context', 'expand-prose', '--chapter', 'ch-003'],
      memMissing.io,
    );
    expect(missingExit).toBe(EXIT_SYSTEM_ERROR);

    // Draft ch-003 (flashback in era1:d01:s02) mentioning char:su ONLY by her CJK alias "黑手套" and item:iron_key by Latin alias "Iron Key"
    await writeMd(
      bookRoot,
      'chapters/ch-003.md',
      { id: 'ch-003' },
      '林深在雾中认出了黑手套的背影，她手里攥着那把 Iron Key。',
    );

    const expanded = await expandProseContext(bookRoot, { chapterId: 'ch-003' });
    expect(expanded.chapterId).toBe('ch-003');
    expect(expanded.storyTime).toBe('era1:d01:s02');

    // Detected char:lin (in outline), char:su (omitted from outline, matched by alias "黑手套"), item:iron_key (omitted, matched by "Iron Key")
    const suDetected = expanded.detectedEntities.find((e) => e.id === 'char:su');
    expect(suDetected).toBeDefined();
    expect(suDetected?.inOutlineScope).toBe(false);
    expect(suDetected?.matchedTerms).toContain('黑手套');

    const keyDetected = expanded.detectedEntities.find((e) => e.id === 'item:iron_key');
    expect(keyDetected).toBeDefined();
    expect(keyDetected?.inOutlineScope).toBe(false);
    expect(keyDetected?.matchedTerms).toContain('Iron Key');

    const linDetected = expanded.detectedEntities.find((e) => e.id === 'char:lin');
    expect(linDetected?.inOutlineScope).toBe(true);

    // Era-appropriate Canon card for char:su in era1 flashback
    const suCard = expanded.extraCanon.find((c) => c.id === 'char:su');
    expect(suCard?.eraId).toBe('era1');
    expect(suCard?.content).toContain('ERA1_SU');
    expect(suCard?.content).not.toContain('ERA2_SU');

    // Story-Time Continuity State slice for char:su and item:iron_key
    const suState = expanded.extraState.find((s) => s.entityId === 'char:su');
    expect(suState?.character?.location).toBe('loc:dock');
    expect(suState?.character?.possessions).toEqual(['item:iron_key']);
    expect(suState?.beliefs).toHaveLength(1);
    expect(suState?.beliefs[0]?.propositionId).toBe('prop:lin_knows_ledger');

    const keyState = expanded.extraState.find((s) => s.entityId === 'item:iron_key');
    expect(keyState?.heldBy).toEqual(['char:su']);
  });

  it('executes built CLI binary for context build and expand-prose with proper exit codes (0, 1, 4)', async () => {
    const bookRoot = await makeTempDir('novel-ctx-bin-');
    await setupRichWorkspace(bookRoot);

    const cliEntry = path.resolve(process.cwd(), 'dist/cli/index.js');

    // 1. context build -> exit 0
    const buildOut = await execFileAsync(process.execPath, [
      cliEntry,
      '--book',
      bookRoot,
      '--json',
      'context',
      'build',
      '--chapter',
      'ch-001',
      '--budget',
      '12000',
    ]);
    const built = JSON.parse(buildOut.stdout) as { chapterId: string; tokenEstimate: number };
    expect(built.chapterId).toBe('ch-001');
    expect(built.tokenEstimate).toBeLessThanOrEqual(12000);

    // 2. context expand-prose missing prose -> exit 1
    let missingCode: number | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        '--book',
        bookRoot,
        '--json',
        'context',
        'expand-prose',
        '--chapter',
        'ch-001',
      ]);
    } catch (err) {
      missingCode = (err as { code?: number }).code;
    }
    expect(missingCode).toBe(EXIT_SYSTEM_ERROR);

    // 3. context build with tiny budget -> exit 4
    let overflowCode: number | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        '--book',
        bookRoot,
        '--json',
        'context',
        'build',
        '--chapter',
        'ch-001',
        '--budget',
        '20',
      ]);
    } catch (err) {
      overflowCode = (err as { code?: number }).code;
    }
    expect(overflowCode).toBe(EXIT_GATE_BLOCK);

    // 4. Write prose and run expand-prose -> exit 0
    await writeMd(bookRoot, 'chapters/ch-001.md', { id: 'ch-001' }, 'Velvet Hand appeared at Old Dock.');
    const expandOut = await execFileAsync(process.execPath, [
      cliEntry,
      '--book',
      bookRoot,
      '--json',
      'context',
      'expand-prose',
      '--chapter',
      'ch-001',
    ]);
    const expanded = JSON.parse(expandOut.stdout) as { detectedEntities: Array<{ id: string }> };
    expect(expanded.detectedEntities.map((e) => e.id)).toContain('char:su');
    expect(EXIT_OK).toBe(0);
  });

  it('Stage 2 expand-prose resolves multiple Eras and StoryTime state slices in a mixed-era Chapter', async () => {
    const bookRoot = await makeTempDir('novel-expand-multi-era-');
    await setupRichWorkspace(bookRoot);

    // Commit ch-001 (era1:d01:s01) placing char:lin at loc:dock
    await writeMd(bookRoot, 'chapters/ch-001.md', { id: 'ch-001' }, '林深在旧码头巡查。');
    const d1Path = path.join(bookRoot, 'd1.json');
    await writeJson(d1Path, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:dock',
              evidenceQuote: '林深在旧码头巡查',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Ch1',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: d1Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-001'),
    });

    // Commit ch-002 (era2:d10:s01) adding an era2 injury to char:lin
    await writeMd(bookRoot, 'chapters/ch-002.md', { id: 'ch-002' }, '十年后林深左臂被灼伤。');
    const d2Path = path.join(bookRoot, 'd2.json');
    await writeJson(d2Path, {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era2', day: 10, slot: 1, orderKey: 'era2:d10:s01' },
          mutations: [
            {
              type: 'character.injury.add',
              characterId: 'char:lin',
              injury: 'era2_burn',
              evidenceQuote: '左臂被灼伤',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Ch2',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-002', deltaFilePath: d2Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-002',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-002'),
    });

    // Create mixed-era ch-004 with Scene 1 in era1 (flashback) and Scene 2 in era2 (present-day)
    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-004.md'),
      {
        id: 'ch-004',
        type: 'chapter',
        title: 'Chapter 4: Echoes Across Eras',
        eventIds: ['ev-003'],
        pov: 'char:lin',
        hook: 'The dock burns in memory and in ashes.',
        scenes: [
          {
            id: 'sc-004a',
            eventId: 'ev-003',
            storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
            location: 'loc:dock',
            pov: 'char:lin',
            entities: ['char:lin', 'loc:dock'],
            summary: 'Flashback at intact Old Dock in era1.',
          },
          {
            id: 'sc-004b',
            eventId: 'ev-003',
            storyTime: { era: 'era2', day: 12, slot: 1, orderKey: 'era2:d12:s01' },
            location: 'loc:dock',
            pov: 'char:lin',
            entities: ['char:lin', 'loc:dock'],
            summary: 'Present-day return to ruined Old Dock in era2.',
          },
        ],
      },
      'Mixed-era chapter outline.',
    );

    await writeMd(
      bookRoot,
      'chapters/ch-004.md',
      { id: 'ch-004' },
      '林深回忆起十年前的旧码头，随即在今日的废墟上握紧了拳头。',
    );

    const expanded = await expandProseContext(bookRoot, { chapterId: 'ch-004' });
    expect(expanded.storyTimes).toEqual(['era1:d01:s02', 'era2:d12:s01']);

    // loc:dock must have BOTH era1 and era2 Canon cards returned
    const dockCards = expanded.extraCanon.filter((c) => c.id === 'loc:dock');
    expect(dockCards.map((c) => c.eraId)).toEqual(['era1', 'era2']);

    // char:lin must have distinct Continuity State slices for era1 (uninjured) and era2 (injured)
    const linStates = expanded.extraState.filter((s) => s.entityId === 'char:lin');
    expect(linStates).toHaveLength(2);
    const era1State = linStates.find((s) => s.storyTime === 'era1:d01:s02');
    const era2State = linStates.find((s) => s.storyTime === 'era2:d12:s01');
    expect(era1State?.character?.injuries).toEqual([]);
    expect(era2State?.character?.injuries).toEqual(['era2_burn']);
  });

  it('protects pinned: true non-axiom Canon entities from tight budget trimming in buildContextPack', async () => {
    const bookRoot = await makeTempDir('novel-pinned-entity-');
    await setupRichWorkspace(bookRoot);

    // Add a pinned non-axiom entity in canon/entities/ (not even listed in ch-001 outline seeds)
    await writeMd(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.entitiesDir, 'rule-harbor-law.md'),
      {
        id: 'rule:harbor-law',
        type: 'rule',
        pinned: true,
        name: 'Harbor Curfew Law',
        aliases: ['Curfew Law'],
        links: [],
        eras: [
          {
            id: 'era1',
            validFromStoryTime: 'era1:d01:s01',
            validUntilStoryTime: 'era1:d99:s99',
            content: 'PINNED_RULE: No vessel may depart the harbor after midnight without the Dockmaster seal.',
          },
        ],
      },
      '',
    );

    // Measure full pack, then tighten budget enough to force trimming of unpinned hop0/hop1/hop2 cards
    const full = await buildContextPack(bookRoot, { chapterId: 'ch-001', budget: 12000 });
    expect(full.pack.canonCards.some((c) => c.id === 'rule:harbor-law' && c.pinned === true)).toBe(true);

    // Tight budget that trims non-pinned Canon cards while leaving room for core + axioms + pinned entity
    const tightBudget = full.tokenEstimate - 150;
    const tight = await buildContextPack(bookRoot, { chapterId: 'ch-001', budget: tightBudget });
    expect(tight.tokenEstimate).toBeLessThanOrEqual(tightBudget);
    expect(tight.trimmedSections.length).toBeGreaterThan(0);

    // Pinned Axioms AND pinned: true non-axiom entity MUST survive budget trimming
    expect(tight.pack.pinnedAxioms.length).toBe(full.pack.pinnedAxioms.length);
    const pinnedCard = tight.pack.canonCards.find((c) => c.id === 'rule:harbor-law');
    expect(pinnedCard).toBeDefined();
    expect(pinnedCard?.pinned).toBe(true);
    expect(pinnedCard?.content).toContain('PINNED_RULE');
  });
});

describe('book lint and pinned content', () => {
  async function cli(root: string, ...args: string[]) {
    const io = createMemoryIo();
    const code = await runCli(['node', 'novel', '--book', root, '--json', ...args], io.io);
    return { code, result: JSON.parse(io.stdout()) };
  }

  const build = ['context', 'build', '--chapter', 'ch-001'];

  it('supports legacy books and round-trips chapter ranges and only the selected event', async () => {
    const root = await makeTempDir();
    await setupRichWorkspace(root);
    await fs.rm(path.join(root, 'style_guide.md'), { force: true });
    expect((await cli(root, 'lint')).code).toBe(0);
    expect((await cli(root, 'lint', '--chapter', 'ch-001')).code).not.toBe(0);
    const config = path.join(root, 'book.yaml');
    await fs.appendFile(config, 'targetChapters: 2\n');
    const part = path.join(root, WORKSPACE_PATHS.partsDir, 'part-01.md');
    const event = path.join(root, WORKSPACE_PATHS.eventsDir, 'ev-001.md');
    const original = await fs.readFile(part, 'utf8');
    await fs.writeFile(part, original.replace('---', '---\nminChapters: 3\nmaxChapters: 5'));
    await fs.writeFile(event, (await fs.readFile(event, 'utf8')).replace('---',
      '---\nturn: reveal\nconsequence: flight\npacingBeat: fast\nsuggestedChapters: 2'));
    const lint = await cli(root, 'lint');
    expect(lint.code).toBe(0);
    expect(lint.result.warnings[0].message).toContain('targetChapters');
    expect((await cli(root, ...build)).result.pack.outline.events).toEqual([
      expect.objectContaining({ id: 'ev-001', turn: 'reveal', consequence: 'flight',
        pacingBeat: 'fast', suggestedChapters: 2, preconditions: [], postconditions: [],
        scene: expect.any(Object), sequel: expect.any(Object) }),
    ]);
    await fs.writeFile(part, original.replace('---', '---\nminChapters: 6\nmaxChapters: 5'));
    expect((await cli(root, 'lint')).code).toBe(3);
    await fs.writeFile(part, original);
    await fs.writeFile(config, (await fs.readFile(config, 'utf8')).replace('targetChapters: 2', 'targetChapters: 0'));
    expect((await cli(root, 'lint')).code).toBe(3);
  });

  it('counts LF-normalized code points across cards and protects both pinned blocks', async () => {
    const root = await makeTempDir();
    await setupRichWorkspace(root, false);
    const guide = path.join(root, 'style_guide.md');
    const style = '# 🐋！\r\n' + ' '.repeat(1195);
    await fs.writeFile(guide, style);
    const first = path.join(root, WORKSPACE_PATHS.axiomsDir, 'no-teleport.md');
    await fs.writeFile(first, (await fs.readFile(first, 'utf8')).replace('Spatial teleportation is impossible and always fatal.', '# 🐋！\r\n'));
    const second = await writeMd(root, 'canon/axioms/b.md', { id: 'axiom:b', type: 'axiom', name: 'B' }, '鲸'.repeat(1493));
    await approveGate({ bookRoot: root, targetId: 'book' });
    expect((await cli(root, 'lint')).code).toBe(0);
    expect((await cli(root, ...build)).result.pack.styleGuide).toBe(style.replace('\r\n', '\n'));
    const tooSmall = await cli(root, ...build, '--budget', '100');
    expect(tooSmall.result.error.code).toBe('CONTEXT_BUDGET_EXCEEDED');
    const minimum = tooSmall.result.error.details.minimumRequiredTokens;
    const tight = await cli(root, ...build, '--budget', String(minimum));
    expect(tight.result.pack.styleGuide).toBe(style.replace('\r\n', '\n'));
    expect(tight.result.pack.pinnedAxioms).toHaveLength(2);
    expect((await cli(root, ...build, '--budget', String(minimum - 1))).code).toBe(EXIT_GATE_BLOCK);
    await fs.appendFile(guide, '🐋');
    const expected = [{ paths: ['style_guide.md'], measured: 1201, limit: 1200, overage: 1 }];
    const lint = await cli(root, 'lint');
    expect(lint.code).toBe(3);
    expect(lint.result.errors[0].details).toEqual(expected);
    const context = await cli(root, ...build);
    expect(context.code).toBe(EXIT_GATE_BLOCK);
    expect(context.result.error.details).toEqual(expected);
    await fs.writeFile(guide, style);
    await fs.appendFile(second, ' ');
    const over = await cli(root, 'lint');
    expect(over.code).toBe(3);
    expect(over.result.errors[0].details).toEqual([{
      paths: ['canon/axioms/b.md', 'canon/axioms/no-teleport.md'],
      measured: 1501, limit: 1500, overage: 1,
    }]);
  });
});
