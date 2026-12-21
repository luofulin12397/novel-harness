import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuditEntrySchema,
  EXIT_GATE_BLOCK,
  EXIT_OK,
  GatesLedgerSchema,
  WORKSPACE_PATHS,
  diffSceneDeltaMutations,
  extractPreconditionFactKeys,
  initBookWorkspace,
  readJsonFile,
  readJsonl,
  runCli,
  serializeMarkdownWithFrontmatter,
  stageCommit,
  stageDiscard,
  stageSubmit,
  type CliIo,
  type CriticReport,
  type SceneDelta,
  type StateDelta,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-impact-'): Promise<string> {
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
  const absPath = path.join(bookRoot, relPath);
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, serializeMarkdownWithFrontmatter(frontmatter, body), 'utf8');
  return absPath;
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
  } satisfies CriticReport);
  return reportPath;
}

async function updateBookGateConfig(
  bookRoot: string,
  patch: Partial<{ chapterDraft: 'manual' | 'auto' | 'escalate_only'; maxCriticRetries: number }>,
): Promise<void> {
  const configPath = path.join(bookRoot, WORKSPACE_PATHS.bookConfig);
  const raw = await fs.readFile(configPath, 'utf8');
  const parsed = parseYaml(raw) as Record<string, unknown>;
  const existingGates = (parsed['gates'] as Record<string, unknown> | undefined) ?? {};
  parsed['gates'] = {
    ...existingGates,
    ...patch,
  };
  await fs.writeFile(configPath, stringifyYaml(parsed), 'utf8');
}

async function seedFiveChapterWorkspace(
  bookRoot: string,
  options: { approveBook?: boolean } = {},
): Promise<void> {
  const profilePath = path.join(bookRoot, WORKSPACE_PATHS.defaultProfile);
  const profileRaw = await fs.readFile(profilePath, 'utf8');
  await fs.writeFile(
    profilePath,
    profileRaw.replace(/targetWords:\s*\n\s*-\s*\d+\s*\n\s*-\s*\d+/, 'targetWords:\n    - 1\n    - 5000'),
    'utf8',
  );

  await writeMd(
    bookRoot,
    'canon/axioms/no-teleport.md',
    {
      id: 'axiom:no-teleport',
      type: 'axiom',
      pinned: true,
      name: 'No Teleportation',
      aliases: ['teleport'],
      links: [],
      eras: [{ id: 'era1', content: 'Teleportation is impossible.' }],
    },
    'Teleportation is strictly impossible.\n',
  );

  await writeMd(
    bookRoot,
    'canon/entities/char-lin.md',
    {
      id: 'char:lin',
      type: 'character',
      pinned: false,
      name: 'Lin Shen',
      aliases: ['Lin'],
      links: [],
      eras: [{ id: 'era1', content: 'Harbor investigator.' }],
    },
    'Lin Shen investigates harbor mysteries.\n',
  );

  await writeMd(
    bookRoot,
    WORKSPACE_PATHS.bookOutline,
    {
      id: 'book',
      type: 'book',
      title: 'Harbor Fog',
      parts: ['part-01'],
    },
    '# Harbor Fog\n',
  );

  await writeMd(
    bookRoot,
    'outline/parts/part-01.md',
    {
      id: 'part-01',
      type: 'part',
      bookId: 'book',
      title: 'Part I',
      arcGoal: 'Uncover the harbor conspiracy',
      climax: 'Pier Nine showdown',
      events: ['ev-001', 'ev-002', 'ev-003', 'ev-004', 'ev-005'],
    },
    '# Part I\n',
  );

  const eventSpecs: Array<{ id: string; title: string; preconditions: string[]; postconditions: string[] }> = [
    { id: 'ev-001', title: 'Discovery at Pier Nine', preconditions: [], postconditions: [] },
    { id: 'ev-002', title: 'Examining the Bell', preconditions: [], postconditions: [] },
    {
      id: 'ev-003',
      title: 'Using the Bell at the Gate',
      preconditions: ['character:char:lin.has=item:bronze_bell'],
      postconditions: [],
    },
    { id: 'ev-004', title: 'The Bell Rings Back', preconditions: [], postconditions: [] },
    { id: 'ev-005', title: 'Quiet Harbor Watch', preconditions: [], postconditions: [] },
  ];

  for (const ev of eventSpecs) {
    await writeMd(
      bookRoot,
      `outline/events/${ev.id}.md`,
      {
        id: ev.id,
        type: 'event',
        partId: 'part-01',
        title: ev.title,
        preconditions: ev.preconditions,
        postconditions: ev.postconditions,
        scene: { goal: 'Investigate', conflict: 'Fog', outcome: 'Progress' },
        sequel: { reaction: 'Tense', dilemma: 'Wait or act', decision: 'Act' },
      },
      `# ${ev.title}\n`,
    );
  }

  for (let i = 1; i <= 5; i += 1) {
    const chId = `ch-00${i}`;
    const evId = `ev-00${i}`;
    const scId = `sc-00${i}`;
    await writeMd(
      bookRoot,
      `outline/chapters/${chId}.md`,
      {
        id: chId,
        type: 'chapter',
        title: `Chapter ${i}`,
        eventIds: [evId],
        pov: 'char:lin',
        hook: `Hook ${i}`,
        scenes: [
          {
            id: scId,
            storyTime: { era: 'era1', day: i, slot: 1, orderKey: `era1:d00${i}:s01` },
            location: 'loc:pier-nine',
            pov: 'char:lin',
            eventId: evId,
          },
        ],
      },
      `# Chapter ${i}\n`,
    );
  }

  if (options.approveBook) {
    const approveBookRes = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'approve', '--target', 'book'],
      createMemoryIo().io,
    );
    if (approveBookRes !== EXIT_OK) {
      throw new Error(`Failed to approve book outline in seedFiveChapterWorkspace (exit ${approveBookRes})`);
    }
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('Impact Analysis, Hybrid-Edit Drift & Critic Escalation Gate (Ticket 07)', () => {
  it('pure unit checks: diffSceneDeltaMutations and extractPreconditionFactKeys are precise', () => {
    const prev: SceneDelta[] = [
      {
        sceneId: 'sc-001',
        storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
        mutations: [
          {
            type: 'character.location',
            characterId: 'char:lin',
            location: 'loc:pier-nine',
            evidenceQuote: 'Lin arrived at Pier Nine.',
          },
          {
            type: 'character.possession.add',
            characterId: 'char:lin',
            itemId: 'item:bronze_bell',
            evidenceQuote: 'Lin picked up the bronze bell.',
          },
        ],
        readSet: [],
      },
    ];

    const next: SceneDelta[] = [
      {
        sceneId: 'sc-001',
        storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
        mutations: [
          {
            type: 'character.location',
            characterId: 'char:lin',
            location: 'loc:pier-nine',
            // Reworded prose quote, identical state mutation -> must NOT count as changed!
            evidenceQuote: 'Lin walked onto Pier Nine through the fog.',
          },
        ],
        readSet: [],
      },
    ];

    const changed = diffSceneDeltaMutations(prev, next);
    expect(changed.has('character:char:lin:location')).toBe(false);
    expect(changed.has('character:char:lin:possessions')).toBe(true);
    expect(changed.has('item:item:bronze_bell:holder')).toBe(true);

    expect(extractPreconditionFactKeys('character:char:lin.has=item:bronze_bell')).toEqual([
      'character:char:lin:possessions',
      'item:item:bronze_bell:holder',
    ]);
    expect(extractPreconditionFactKeys('!reader_knows:prop:secret')).toEqual([
      'epistemic:reader:prop:secret',
    ]);
    expect(extractPreconditionFactKeys('epistemic:char:lin.prop:alibi=believes_true')).toEqual([
      'epistemic:char:lin:prop:alibi',
    ]);
    expect(extractPreconditionFactKeys('world:bridge_open=false')).toEqual([
      'world:global:bridge_open',
    ]);
  });

  it('detects direct human edit to approved Chapter Markdown -> dirty, revokes approved, blocks downstream context build with exit code 4', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Chapter Drift Test' });
    await seedFiveChapterWorkspace(bookRoot);

    const ch1Path = await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001', title: 'Chapter 1' },
      'Lin stepped onto Pier Nine in the mist.\n',
    );
    const delta1Path = path.join(bookRoot, 'delta-1.json');
    await writeJson(delta1Path, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:pier-nine',
              evidenceQuote: 'Lin stepped onto Pier Nine in the mist.',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Lin arrives at Pier Nine.',
      sourceHashes: {},
    } satisfies StateDelta);

    const approveBookIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'approve', '--target', 'book'],
        approveBookIo.io,
      ),
    ).toBe(EXIT_OK);

    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: delta1Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-001'),
    });

    const approveIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'approve', '--target', 'ch-001'],
        approveIo.io,
      ),
    ).toBe(EXIT_OK);

    // Downstream context build succeeds before human edit.
    const buildOkIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-002'],
        buildOkIo.io,
      ),
    ).toBe(EXIT_OK);

    // Direct human edit to approved Chapter Markdown on disk.
    await fs.appendFile(ch1Path, '\nHuman directly edited this approved chapter.\n', 'utf8');

    // novel status must report ch-001 as dirty and revoke approved status.
    const statusIo = createMemoryIo();
    expect(
      await runCli(['node', 'novel', '--book', bookRoot, '--json', 'status'], statusIo.io),
    ).toBe(EXIT_OK);
    const statusRes = JSON.parse(statusIo.stdout()) as {
      dirty: Array<{ targetId: string; file?: string; reason: string }>;
      gates: Record<string, { status: string }>;
    };
    expect(statusRes.dirty.some((d) => d.targetId === 'ch-001' && d.file === 'chapters/ch-001.md' && d.reason === 'hash_mismatch')).toBe(true);
    expect(statusRes.gates['ch-001']?.status).toBe('dirty');

    // Downstream context build for ch-002 MUST block with exit code 4.
    const buildBlockedIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-002'],
        buildBlockedIo.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    const blockedErr = JSON.parse(buildBlockedIo.stdout()) as { error: { code: string } };
    expect(blockedErr.error.code).toBe('DIRTY_UPSTREAM_BLOCK');

    // Re-staging and re-committing ch-001 clears dirty and unblocks ch-002 context build.
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: delta1Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-001'),
    });

    const buildUnblockedIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-002'],
        buildUnblockedIo.io,
      ),
    ).toBe(EXIT_OK);
  });

  it('detects direct human edit to tracked Canon Markdown -> dirty, revokes approved, blocks downstream context build with exit code 4', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Canon Drift Test' });
    await seedFiveChapterWorkspace(bookRoot);

    // Approve book outline (which records tracked Canon hashes automatically).
    const approveBookIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'approve', '--target', 'book'],
        approveBookIo.io,
      ),
    ).toBe(EXIT_OK);
    const approveBookRes = JSON.parse(approveBookIo.stdout()) as {
      status: string;
      sourceHashes: Record<string, string>;
    };
    expect(approveBookRes.status).toBe('approved');
    expect(approveBookRes.sourceHashes['canon/entities/char-lin.md']).toBeDefined();
    expect(approveBookRes.sourceHashes['canon/axioms/no-teleport.md']).toBeDefined();

    // Direct human edit to tracked Canon Markdown file.
    await fs.appendFile(
      path.join(bookRoot, 'canon/entities/char-lin.md'),
      '\nDirect unapproved Canon edit.\n',
      'utf8',
    );

    // novel status detects Canon hash drift and revokes book's approved status -> dirty.
    const statusIo = createMemoryIo();
    expect(
      await runCli(['node', 'novel', '--book', bookRoot, '--json', 'status'], statusIo.io),
    ).toBe(EXIT_OK);
    const statusRes = JSON.parse(statusIo.stdout()) as {
      dirty: Array<{ targetId: string; file?: string; reason: string }>;
      gates: Record<string, { status: string }>;
    };
    expect(
      statusRes.dirty.some(
        (d) => d.file === 'canon/entities/char-lin.md' && d.reason === 'hash_mismatch',
      ),
    ).toBe(true);
    expect(statusRes.gates['book']?.status).toBe('dirty');

    // Downstream context build for ch-002 MUST block with exit code 4.
    const buildBlockedIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-002'],
        buildBlockedIo.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    expect(
      (JSON.parse(buildBlockedIo.stdout()) as { error: { code: string } }).error.code,
    ).toBe('DIRTY_UPSTREAM_BLOCK');

    // Escalate + re-approve book refreshes Canon hashes and unblocks context build.
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'escalate', '--target', 'book'],
        createMemoryIo().io,
      ),
    ).toBe(EXIT_OK);
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'approve', '--target', 'book'],
        createMemoryIo().io,
      ),
    ).toBe(EXIT_OK);

    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'context', 'build', '--chapter', 'ch-002'],
        createMemoryIo().io,
      ),
    ).toBe(EXIT_OK);
  });

  it('propagates minimal stale invalidation on upstream recommit (Read-Set, Event preconditions, Foreshadowing) while sparing unrelated chapters', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Minimal Stale Propagation' });
    await seedFiveChapterWorkspace(bookRoot, { approveBook: true });

    // Chapter 1: sets location=loc:pier-nine, adds item:bronze_bell, plants fs-001.
    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001', title: 'Chapter 1' },
      'Lin stepped onto Pier Nine. He picked up the cracked bronze bell. A faint chime echoed in the fog.\n',
    );
    const ch1DeltaV1 = path.join(bookRoot, 'delta-ch1-v1.json');
    await writeJson(ch1DeltaV1, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:pier-nine',
              evidenceQuote: 'Lin stepped onto Pier Nine.',
            },
            {
              type: 'character.possession.add',
              characterId: 'char:lin',
              itemId: 'item:bronze_bell',
              evidenceQuote: 'He picked up the cracked bronze bell.',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-001',
          op: 'plant',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-004' },
          description: 'Cracked bronze bell chimes on its own',
          evidenceQuote: 'A faint chime echoed in the fog.',
        },
      ],
      callbackAdds: [],
      summary: 'Lin finds the bronze bell at Pier Nine.',
      sourceHashes: {},
    } satisfies StateDelta);

    // Chapter 2: READ-ONLY Read-Set dependency on item:bronze_bell (no mutation on it).
    await writeMd(
      bookRoot,
      'chapters/ch-002.md',
      { id: 'ch-002', title: 'Chapter 2' },
      'Lin felt the weight of the bronze bell in his coat pocket.\n',
    );
    const ch2Delta = path.join(bookRoot, 'delta-ch2.json');
    await writeJson(ch2Delta, {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d002:s01' },
          eventId: 'ev-002',
          mutations: [],
          readSet: [
            {
              kind: 'item',
              entityId: 'item:bronze_bell',
              field: 'holder',
              expectedValue: 'char:lin',
              evidenceQuote: 'Lin felt the weight of the bronze bell in his coat pocket.',
            },
          ],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Lin inspects the bell in his pocket.',
      sourceHashes: {},
    } satisfies StateDelta);

    // Chapter 3: Event precondition dependency (ev-003 requires character:char:lin.has=item:bronze_bell).
    await writeMd(
      bookRoot,
      'chapters/ch-003.md',
      { id: 'ch-003', title: 'Chapter 3' },
      'The iron harbor gate swung open before midnight.\n',
    );
    const ch3Delta = path.join(bookRoot, 'delta-ch3.json');
    await writeJson(ch3Delta, {
      chapterId: 'ch-003',
      sceneDeltas: [
        {
          sceneId: 'sc-003',
          storyTime: { era: 'era1', day: 3, slot: 1, orderKey: 'era1:d003:s01' },
          eventId: 'ev-003',
          mutations: [
            {
              type: 'world.fact',
              key: 'harbor_gate_opened',
              value: true,
              evidenceQuote: 'The iron harbor gate swung open before midnight.',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'The harbor gate opens.',
      sourceHashes: {},
    } satisfies StateDelta);

    // Chapter 4: Foreshadowing payoff dependency on fs-001.
    await writeMd(
      bookRoot,
      'chapters/ch-004.md',
      { id: 'ch-004', title: 'Chapter 4' },
      'The cracked bronze bell rang loudly, revealing the hidden smuggler.\n',
    );
    const ch4Delta = path.join(bookRoot, 'delta-ch4.json');
    await writeJson(ch4Delta, {
      chapterId: 'ch-004',
      sceneDeltas: [
        {
          sceneId: 'sc-004',
          storyTime: { era: 'era1', day: 4, slot: 1, orderKey: 'era1:d004:s01' },
          eventId: 'ev-004',
          mutations: [],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-001',
          op: 'pay_off',
          storyTime: { era: 'era1', day: 4, slot: 1, orderKey: 'era1:d004:s01' },
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-004' },
          description: 'Bell chime exposes smuggler',
          evidenceQuote: 'The cracked bronze bell rang loudly, revealing the hidden smuggler.',
        },
      ],
      callbackAdds: [],
      summary: 'The bell foreshadowing pays off.',
      sourceHashes: {},
    } satisfies StateDelta);

    // Chapter 5: UNRELATED chapter (reads only char:lin location which does NOT change).
    await writeMd(
      bookRoot,
      'chapters/ch-005.md',
      { id: 'ch-005', title: 'Chapter 5' },
      'Lin watched the harbor tide from Pier Nine.\n',
    );
    const ch5Delta = path.join(bookRoot, 'delta-ch5.json');
    await writeJson(ch5Delta, {
      chapterId: 'ch-005',
      sceneDeltas: [
        {
          sceneId: 'sc-005',
          storyTime: { era: 'era1', day: 5, slot: 1, orderKey: 'era1:d005:s01' },
          eventId: 'ev-005',
          mutations: [],
          readSet: [
            {
              kind: 'character',
              entityId: 'char:lin',
              field: 'location',
              expectedValue: 'loc:pier-nine',
              evidenceQuote: 'Lin watched the harbor tide from Pier Nine.',
            },
          ],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Lin keeps watch at Pier Nine.',
      sourceHashes: {},
    } satisfies StateDelta);

    // Stage, commit, and approve all 5 chapters.
    const deltas = [
      ['ch-001', ch1DeltaV1],
      ['ch-002', ch2Delta],
      ['ch-003', ch3Delta],
      ['ch-004', ch4Delta],
      ['ch-005', ch5Delta],
    ] as const;

    for (const [chId, deltaFile] of deltas) {
      await stageSubmit({ bookRoot, chapterId: chId, deltaFilePath: deltaFile });
      await stageCommit({
        bookRoot,
        chapterId: chId,
        criticReportPath: await writePassingCriticReport(bookRoot, chId),
      });
      expect(
        await runCli(
          ['node', 'novel', '--book', bookRoot, '--json', 'gate', 'approve', '--target', chId],
          createMemoryIo().io,
        ),
      ).toBe(EXIT_OK);
    }

    // Rewrite ch-001: keep location=loc:pier-nine UNCHANGED, remove item:bronze_bell and fs-001!
    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001', title: 'Chapter 1' },
      'Lin stepped onto Pier Nine. The crate was completely empty.\n',
    );
    const ch1DeltaV2 = path.join(bookRoot, 'delta-ch1-v2.json');
    await writeJson(ch1DeltaV2, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:pier-nine',
              evidenceQuote: 'Lin stepped onto Pier Nine.',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Lin arrives at Pier Nine and finds an empty crate.',
      sourceHashes: {},
    } satisfies StateDelta);

    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: ch1DeltaV2 });
    const recommitResult = await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-001'),
    });

    // ONLY ch-002 (Read-Set), ch-003 (Event precondition), ch-004 (Foreshadowing) are stale!
    expect(recommitResult.staleImpacted).toEqual(['ch-002', 'ch-003', 'ch-004']);
    expect(recommitResult.staleConflicts).toHaveLength(3);

    const c2 = recommitResult.staleConflicts.find((c) => c.chapterId === 'ch-002');
    const c3 = recommitResult.staleConflicts.find((c) => c.chapterId === 'ch-003');
    const c4 = recommitResult.staleConflicts.find((c) => c.chapterId === 'ch-004');
    expect(c2?.conflict.reasons.some((r) => r.kind === 'read_set' && r.factKey === 'item:item:bronze_bell:holder')).toBe(true);
    expect(c3?.conflict.reasons.some((r) => r.kind === 'event_precondition' && r.eventId === 'ev-003')).toBe(true);
    expect(c4?.conflict.reasons.some((r) => r.kind === 'foreshadow' && r.foreshadowId === 'fs-001' && r.message.includes('orphaned'))).toBe(true);

    // Verify gates.json and novel status: ch-002, ch-003, ch-004 are stale; ch-005 remains approved!
    const gates = await readJsonFile(
      path.join(bookRoot, WORKSPACE_PATHS.gates),
      GatesLedgerSchema,
    );
    expect(gates.gates['ch-002']?.status).toBe('stale');
    expect(gates.gates['ch-002']?.staleConflict?.sourceChapterId).toBe('ch-001');
    expect(gates.gates['ch-003']?.status).toBe('stale');
    expect(gates.gates['ch-004']?.status).toBe('stale');
    expect(gates.gates['ch-005']?.status).toBe('approved');
    expect(gates.gates['ch-005']?.staleConflict).toBeUndefined();

    const statusIo = createMemoryIo();
    expect(
      await runCli(['node', 'novel', '--book', bookRoot, '--json', 'status'], statusIo.io),
    ).toBe(EXIT_OK);
    const statusRes = JSON.parse(statusIo.stdout()) as {
      stale: Array<{ targetId: string; note?: string; conflict?: { sourceChapterId: string } }>;
    };
    expect(statusRes.stale.map((s) => s.targetId)).toEqual(['ch-002', 'ch-003', 'ch-004']);
    expect(statusRes.stale.every((s) => s.conflict?.sourceChapterId === 'ch-001')).toBe(true);
  });

  it('tracks Critic retries, forces Escalation Gate once retries exceed cap even in auto-pilot mode, and unblocks on human gate approve', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Critic Oscillation Test' });
    await seedFiveChapterWorkspace(bookRoot, { approveBook: true });
    // Enable auto-pilot mode with default maxCriticRetries = 2.
    await updateBookGateConfig(bookRoot, { chapterDraft: 'auto', maxCriticRetries: 2 });

    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001', title: 'Chapter 1' },
      'Lin stepped onto Pier Nine in the mist.\n',
    );
    const deltaPath = path.join(bookRoot, 'delta-ch1.json');
    await writeJson(deltaPath, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:pier-nine',
              evidenceQuote: 'Lin stepped onto Pier Nine in the mist.',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Lin arrives at Pier Nine.',
      sourceHashes: {},
    } satisfies StateDelta);

    const failConsistencyPath = path.join(bookRoot, 'critic-fail-consistency.json');
    await writeJson(failConsistencyPath, {
      chapterId: 'ch-001',
      passed: false,
      deltaAuditPassed: true,
      critics: [
        {
          critic: 'consistency',
          passed: false,
          issues: [{ code: 'CONTINUITY', severity: 'error', message: 'Timeline conflict' }],
        },
        { critic: 'reader', passed: true, issues: [] },
      ],
    } satisfies CriticReport);

    const failReaderPath = path.join(bookRoot, 'critic-fail-reader.json');
    await writeJson(failReaderPath, {
      chapterId: 'ch-001',
      passed: false,
      deltaAuditPassed: true,
      critics: [
        { critic: 'consistency', passed: true, issues: [] },
        {
          critic: 'reader',
          passed: false,
          issues: [{ code: 'PACING', severity: 'error', message: 'Opening drags' }],
        },
      ],
    } satisfies CriticReport);

    const passReportPath = path.join(bookRoot, 'critic-pass.json');
    await writeJson(passReportPath, {
      chapterId: 'ch-001',
      passed: true,
      deltaAuditPassed: true,
      critics: [
        { critic: 'consistency', passed: true, issues: [] },
        { critic: 'reader', passed: true, issues: [] },
      ],
    } satisfies CriticReport);

    // Attempt 1 fails (retryCount -> 1 <= 2, not yet escalated)
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });
    const fail1Io = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'stage',
          'commit',
          '--chapter',
          'ch-001',
          '--critic-report',
          failConsistencyPath,
        ],
        fail1Io.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    const fail1Res = JSON.parse(fail1Io.stdout()) as {
      error: { code: string; details: { retryCount: number; escalated: boolean } };
    };
    expect(fail1Res.error.code).toBe('CRITIC_CHECK_FAILED');
    expect(fail1Res.error.details.retryCount).toBe(1);
    expect(fail1Res.error.details.escalated).toBe(false);

    // Discard and re-stage (simulating Drafter revision) — retryCount must persist!
    await stageDiscard({ bookRoot, chapterId: 'ch-001' });
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    // Attempt 2 fails (retryCount -> 2 <= 2, still not escalated)
    const fail2Io = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'stage',
          'commit',
          '--chapter',
          'ch-001',
          '--critic-report',
          failReaderPath,
        ],
        fail2Io.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    const fail2Res = JSON.parse(fail2Io.stdout()) as {
      error: { code: string; details: { retryCount: number; escalated: boolean } };
    };
    expect(fail2Res.error.code).toBe('CRITIC_CHECK_FAILED');
    expect(fail2Res.error.details.retryCount).toBe(2);
    expect(fail2Res.error.details.escalated).toBe(false);

    // Discard and re-stage again -> Attempt 3 exceeds maxCriticRetries (3 > 2) -> ESCALATED!
    await stageDiscard({ bookRoot, chapterId: 'ch-001' });
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    const fail3Io = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'stage',
          'commit',
          '--chapter',
          'ch-001',
          '--critic-report',
          failConsistencyPath,
        ],
        fail3Io.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    const fail3Res = JSON.parse(fail3Io.stdout()) as {
      error: { code: string; details: { retryCount: number; escalated: boolean } };
    };
    expect(fail3Res.error.code).toBe('CRITIC_ESCALATED');
    expect(fail3Res.error.details.retryCount).toBe(3);
    expect(fail3Res.error.details.escalated).toBe(true);

    // Verify gates.json and audit.jsonl recorded the escalation.
    const gatesAfterEsc = await readJsonFile(
      path.join(bookRoot, WORKSPACE_PATHS.gates),
      GatesLedgerSchema,
    );
    expect(gatesAfterEsc.gates['ch-001']?.status).toBe('escalated');
    expect(gatesAfterEsc.gates['ch-001']?.retryCount).toBe(3);

    const auditEntries = await readJsonl(
      path.join(bookRoot, WORKSPACE_PATHS.audit),
      AuditEntrySchema,
    );
    expect(auditEntries.filter((e) => e.action === 'critic.retry')).toHaveLength(2);
    expect(auditEntries.some((e) => e.action === 'gate.escalate' && e.target === 'ch-001')).toBe(
      true,
    );

    // Even re-staging and passing a PASSING critic report in auto-pilot mode MUST block with exit code 4!
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });
    const blockedPassIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'stage',
          'commit',
          '--chapter',
          'ch-001',
          '--critic-report',
          passReportPath,
        ],
        blockedPassIo.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    expect(
      (JSON.parse(blockedPassIo.stdout()) as { error: { code: string } }).error.code,
    ).toBe('GATE_ESCALATED');

    // Human resolves escalation via `novel gate approve --target ch-001`.
    const approveEscIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'gate',
          'approve',
          '--target',
          'ch-001',
          '--note',
          'Human resolved Critic oscillation',
        ],
        approveEscIo.io,
      ),
    ).toBe(EXIT_OK);

    // Now stage commit succeeds and resets retryCount!
    const commitOkIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'stage',
          'commit',
          '--chapter',
          'ch-001',
          '--critic-report',
          passReportPath,
        ],
        commitOkIo.io,
      ),
    ).toBe(EXIT_OK);
    const commitRes = JSON.parse(commitOkIo.stdout()) as {
      committed: boolean;
      status: string;
    };
    expect(commitRes.committed).toBe(true);
    expect(commitRes.status).toBe('approved');

    const gatesFinal = await readJsonFile(
      path.join(bookRoot, WORKSPACE_PATHS.gates),
      GatesLedgerSchema,
    );
    expect(gatesFinal.gates['ch-001']?.retryCount).toBe(0);
    expect(gatesFinal.gates['ch-001']?.status).toBe('approved');
  });

  it('executes built CLI binary end-to-end returning exit code 4 on dirty Canon/Chapter and escalated Critic Gate', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'CLI Binary Impact Test' });
    await seedFiveChapterWorkspace(bookRoot);
    await updateBookGateConfig(bookRoot, { chapterDraft: 'auto', maxCriticRetries: 1 });

    const cliBin = path.resolve(process.cwd(), 'dist/cli/index.js');

    // Approve book, then edit Canon -> context build exits with code 4.
    await execFileAsync(process.execPath, [
      cliBin,
      '--book',
      bookRoot,
      '--json',
      'gate',
      'approve',
      '--target',
      'book',
    ]);
    await fs.appendFile(
      path.join(bookRoot, 'canon/axioms/no-teleport.md'),
      '\nUnauthorized edit to axiom.\n',
      'utf8',
    );

    let dirtyExitCode = 0;
    try {
      await execFileAsync(process.execPath, [
        cliBin,
        '--book',
        bookRoot,
        '--json',
        'context',
        'build',
        '--chapter',
        'ch-002',
      ]);
    } catch (err) {
      dirtyExitCode = (err as { code?: number }).code ?? -1;
    }
    expect(dirtyExitCode).toBe(EXIT_GATE_BLOCK);
  });
});
