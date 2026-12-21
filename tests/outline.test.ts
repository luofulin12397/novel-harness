import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  EXIT_CLI_ARG_ERROR,
  EXIT_OK,
  EXIT_VALIDATION_ERROR,
  WORKSPACE_PATHS,
  initBookWorkspace,
  runCli,
  serializeMarkdownWithFrontmatter,
  type CliIo,
  type OutlineValidationResult,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-outline-'): Promise<string> {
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

async function writeOutlineFile(
  bookRoot: string,
  relPath: string,
  frontmatter: Record<string, unknown>,
  body = '# Outline\n',
): Promise<void> {
  const fullPath = path.join(bookRoot, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, serializeMarkdownWithFrontmatter(frontmatter, body), 'utf8');
}

/**
 * Seeds a valid 4-level outline featuring M:N Event-to-Chapter mappings:
 * - ev-001 is split across ch-001 and ch-002 (1 Event -> 2 Chapters)
 * - ch-003 contains both ev-002 and ev-003 (1 Chapter -> 2 Events)
 * - ch-002 includes a flashback Scene with an earlier StoryTime orderKey
 */
async function seedValidFourLevelOutline(bookRoot: string): Promise<void> {
  await writeOutlineFile(bookRoot, WORKSPACE_PATHS.bookOutline, {
    id: 'book',
    type: 'book',
    title: 'The Bronze Bell',
    parts: ['part-01'],
    premise: 'A harbour inspector uncovers a decades-old smuggling conspiracy.',
  });

  await writeOutlineFile(bookRoot, 'outline/parts/part-01.md', {
    id: 'part-01',
    type: 'part',
    bookId: 'book',
    title: 'Part I: Fog Over Pier Nine',
    arcGoal: 'Identify who planted the cracked bronze bell at the docks.',
    climax: 'Lin confronts the harbourmaster during the midnight tide.',
    events: ['ev-001', 'ev-002', 'ev-003'],
  });

  await writeOutlineFile(bookRoot, 'outline/events/ev-001.md', {
    id: 'ev-001',
    type: 'event',
    partId: 'part-01',
    title: 'The Dockside Discovery',
    preconditions: ['char:lin is stationed at Pier Nine'],
    postconditions: ['char:lin holds item:bronze_bell', 'prop:bell_found is true'],
    scene: {
      goal: 'Inspect the abandoned cargo barge before the harbour watch arrives.',
      conflict: 'Armed dockhands cut the mooring ropes to sink the evidence.',
      outcome: 'Lin escapes with the cracked bronze bell but loses the manifest.',
    },
    sequel: {
      reaction: 'Shaken by the ambush, Lin suspects an inside leak.',
      dilemma: 'Report the bell to superiors or investigate quietly.',
      decision: 'Keep the bell hidden and question Su Wan in secret.',
    },
  });

  await writeOutlineFile(bookRoot, 'outline/events/ev-002.md', {
    id: 'ev-002',
    type: 'event',
    partId: 'part-01',
    title: 'Tea House Interrogation',
    preconditions: ['char:lin holds item:bronze_bell'],
    postconditions: ['char:lin suspects char:harbourmaster'],
    scene: {
      goal: 'Learn the bell maker from Su Wan.',
      conflict: 'Su Wan denies knowing the foundry mark to protect her brother.',
      outcome: 'She slips a pawn ticket into Lin’s coat instead of answering aloud.',
    },
    sequel: {
      reaction: 'Lin realizes someone is watching the tea house.',
      dilemma: 'Follow the watcher or trace the pawn ticket immediately.',
      decision: 'Slip out the back alley to the pawnshop before closing.',
    },
  });

  await writeOutlineFile(bookRoot, 'outline/events/ev-003.md', {
    id: 'ev-003',
    type: 'event',
    partId: 'part-01',
    title: 'The Pawnshop Ledger',
    preconditions: ['char:lin holds item:pawn_ticket'],
    postconditions: ['char:lin learns foundry ledger entry'],
    scene: {
      goal: 'Recover the pledged ledger page before it is burned.',
      conflict: 'The pawnbroker locks the iron grate and signals the watch.',
      outcome: 'Lin memorizes the harbourmaster’s seal before fleeing.',
    },
    sequel: {
      reaction: 'Anger replaces doubt.',
      dilemma: 'Confront the harbourmaster alone or gather witnesses.',
      decision: 'Prepare a trap at the midnight tide.',
    },
  });

  // Chapter 1: First half of ev-001 (1 Event split across 2 Chapters)
  await writeOutlineFile(bookRoot, 'outline/chapters/ch-001.md', {
    id: 'ch-001',
    type: 'chapter',
    title: 'Chapter 1: Low Tide',
    event_ids: ['ev-001'],
    pov: 'char:lin',
    hook: 'The mooring rope snaps as footsteps close in from the fog.',
    scenes: [
      {
        id: 'sc-001',
        storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
        location: 'loc:pier-nine',
        pov: 'char:lin',
        eventId: 'ev-001',
      },
    ],
  });

  // Chapter 2: Second half of ev-001 + flashback scene with earlier StoryTime
  await writeOutlineFile(bookRoot, 'outline/chapters/ch-002.md', {
    id: 'ch-002',
    type: 'chapter',
    title: 'Chapter 2: The Cracked Bell',
    eventIds: ['ev-001'],
    pov: 'char:lin',
    hook: 'Inside the bell’s hollow clapper rests a wax-sealed note.',
    scenes: [
      {
        id: 'sc-002',
        storyTime: { era: 'era0', day: 12, slot: 3, orderKey: 'era0:d012:s03' },
        location: 'loc:old-foundry',
        pov: 'char:lin',
        eventId: 'ev-001',
      },
      {
        id: 'sc-003',
        storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d001:s02' },
        location: 'loc:pier-nine-alley',
        pov: 'char:lin',
        eventId: 'ev-001',
      },
    ],
  });

  // Chapter 3: Multiple Events in 1 Chapter (ev-002 + ev-003)
  await writeOutlineFile(bookRoot, 'outline/chapters/ch-003.md', {
    id: 'ch-003',
    type: 'chapter',
    title: 'Chapter 3: Tea and Ash',
    eventIds: ['ev-002', 'ev-003'],
    pov: 'char:lin',
    hook: 'The seal on the ledger belongs to the man who signed Lin’s badge.',
    scenes: [
      {
        id: 'sc-004',
        storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d002:s01' },
        location: 'loc:tea-house',
        pov: 'char:lin',
        eventId: 'ev-002',
      },
      {
        id: 'sc-005',
        storyTime: { era: 'era1', day: 2, slot: 2, orderKey: 'era1:d002:s02' },
        location: 'loc:pawnshop',
        pov: 'char:lin',
        eventId: 'ev-003',
      },
    ],
  });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Four-level outline validation (novel outline validate)', () => {
  it('validates a complete 4-level outline with M:N Event-to-Chapter mappings and flashback StoryTime', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'The Bronze Bell' });
    await seedValidFourLevelOutline(bookDir);

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'outline', 'validate', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_OK);

    const result = JSON.parse(io.stdout()) as OutlineValidationResult;
    expect(result.ok).toBe(true);
    expect(result.scope).toBe('all');
    expect(result.errors).toEqual([]);
    expect(result.counts).toEqual({
      books: 1,
      parts: 1,
      events: 3,
      chapters: 3,
      scenes: 5,
    });
  });

  it('supports incremental --scope book|part|event|chapter validation', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Scoped Outline' });

    // Book references part-01 before part-01.md exists
    await writeOutlineFile(bookDir, WORKSPACE_PATHS.bookOutline, {
      id: 'book',
      type: 'book',
      title: 'Scoped Outline',
      parts: ['part-01'],
    });

    // --scope book validates only book.md schema and passes
    const bookScopeIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'outline', 'validate', '--scope', 'book', '--book', bookDir, '--json'],
        bookScopeIo.io,
      ),
    ).toBe(EXIT_OK);

    // --scope part catches the missing part-01 reference with exit code 3
    const partScopeIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'outline', 'validate', '--scope', 'part', '--book', bookDir, '--json'],
        partScopeIo.io,
      ),
    ).toBe(EXIT_VALIDATION_ERROR);
    const partRes = JSON.parse(partScopeIo.stdout()) as OutlineValidationResult;
    expect(partRes.ok).toBe(false);
    expect(partRes.errors).toContainEqual(
      expect.objectContaining({
        code: 'BROKEN_PART_REF',
        level: 'book',
        file: 'outline/book.md',
        path: 'parts[0]',
      }),
    );

    // Invalid --scope returns exit code 2
    const badScopeIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'outline', 'validate', '--scope', 'invalid', '--book', bookDir, '--json'],
        badScopeIo.io,
      ),
    ).toBe(EXIT_CLI_ARG_ERROR);
  });

  it('fails with exit code 3 and structured error paths when required Scene & Sequel fields are missing', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Missing Sequel' });
    await seedValidFourLevelOutline(bookDir);

    // Remove sequel.dilemma and scene.conflict from ev-001
    await writeOutlineFile(bookDir, 'outline/events/ev-001.md', {
      id: 'ev-001',
      type: 'event',
      partId: 'part-01',
      title: 'Incomplete Event',
      preconditions: ['ready'],
      postconditions: ['done'],
      scene: {
        goal: 'Find the bell',
        outcome: 'Escaped',
      },
      sequel: {
        reaction: 'Shocked',
        decision: 'Hide it',
      },
    });

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'outline', 'validate', '--scope', 'event', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_VALIDATION_ERROR);

    const res = JSON.parse(io.stdout()) as OutlineValidationResult;
    expect(res.ok).toBe(false);
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'SCHEMA_VALIDATION_ERROR',
        level: 'event',
        file: 'outline/events/ev-001.md',
        path: 'scene.conflict',
      }),
    );
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'SCHEMA_VALIDATION_ERROR',
        level: 'event',
        file: 'outline/events/ev-001.md',
        path: 'sequel.dilemma',
      }),
    );
  });

  it('allows omitting Scene & Sequel when Genre Profile sets sceneSequelRequired to false', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Relaxed Profile' });
    await seedValidFourLevelOutline(bookDir);

    const profilePath = path.join(bookDir, WORKSPACE_PATHS.defaultProfile);
    const profileRaw = parseYaml(await fs.readFile(profilePath, 'utf8')) as {
      pacing: { sceneSequelRequired: boolean };
    };
    profileRaw.pacing.sceneSequelRequired = false;
    await fs.writeFile(profilePath, stringifyYaml(profileRaw), 'utf8');

    await writeOutlineFile(bookDir, 'outline/events/ev-001.md', {
      id: 'ev-001',
      type: 'event',
      partId: 'part-01',
      title: 'Minimal Event',
      preconditions: [],
      postconditions: ['bell_found'],
    });

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'outline', 'validate', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_OK);
  });

  it('fails with exit code 3 on broken Event/Part references and orphan Parts', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Broken Refs' });
    await seedValidFourLevelOutline(bookDir);

    // Add an orphan Part not listed in outline/book.md
    await writeOutlineFile(bookDir, 'outline/parts/part-99.md', {
      id: 'part-99',
      type: 'part',
      title: 'Orphan Part',
      arcGoal: 'Unlinked goal',
      climax: 'Unlinked climax',
    });

    // Event referencing nonexistent Part
    await writeOutlineFile(bookDir, 'outline/events/ev-bad.md', {
      id: 'ev-bad',
      type: 'event',
      partId: 'part-missing',
      title: 'Broken Event',
      preconditions: [],
      postconditions: ['x'],
      scene: { goal: 'g', conflict: 'c', outcome: 'o' },
      sequel: { reaction: 'r', dilemma: 'd', decision: 'dec' },
    });

    // Chapter referencing nonexistent Event and scene.eventId not in chapter.eventIds
    await writeOutlineFile(bookDir, 'outline/chapters/ch-003.md', {
      id: 'ch-003',
      type: 'chapter',
      title: 'Broken Chapter',
      eventIds: ['ev-002', 'ev-missing'],
      pov: 'char:lin',
      hook: 'Hook line',
      scenes: [
        {
          id: 'sc-004',
          storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d002:s01' },
          location: 'loc:tea-house',
          pov: 'char:lin',
          eventId: 'ev-003',
        },
      ],
    });

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'outline', 'validate', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_VALIDATION_ERROR);

    const res = JSON.parse(io.stdout()) as OutlineValidationResult;
    expect(res.ok).toBe(false);
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'ORPHAN_PART',
        file: 'outline/parts/part-99.md',
        path: 'id',
      }),
    );
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'BROKEN_PART_REF',
        file: 'outline/events/ev-bad.md',
        path: 'partId',
      }),
    );
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'BROKEN_EVENT_REF',
        file: 'outline/chapters/ch-003.md',
        path: 'eventIds[1]',
      }),
    );
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'SCENE_EVENT_NOT_IN_CHAPTER',
        file: 'outline/chapters/ch-003.md',
        path: 'scenes[0].eventId',
      }),
    );
  });

  it('fails with exit code 3 and structured error path when Scene StoryTime or orderKey is missing', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Missing StoryTime' });
    await seedValidFourLevelOutline(bookDir);

    await writeOutlineFile(bookDir, 'outline/chapters/ch-001.md', {
      id: 'ch-001',
      type: 'chapter',
      title: 'Chapter Without StoryTime',
      eventIds: ['ev-001'],
      pov: 'char:lin',
      hook: 'Cliffhanger',
      scenes: [
        {
          id: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1 }, // missing orderKey
          location: 'loc:pier-nine',
          pov: 'char:lin',
        },
        {
          id: 'sc-001b',
          // missing entire storyTime
          location: 'loc:pier-nine',
          pov: 'char:lin',
        },
      ],
    });

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'outline', 'validate', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_VALIDATION_ERROR);

    const res = JSON.parse(io.stdout()) as OutlineValidationResult;
    expect(res.ok).toBe(false);
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'SCHEMA_VALIDATION_ERROR',
        level: 'chapter',
        file: 'outline/chapters/ch-001.md',
        path: 'scenes[0].storyTime.orderKey',
      }),
    );
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'SCHEMA_VALIDATION_ERROR',
        level: 'chapter',
        file: 'outline/chapters/ch-001.md',
        path: 'scenes[1].storyTime',
      }),
    );
  });

  it('fails with exit code 3 on duplicate Scene IDs across chapters and malformed frontmatter', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Duplicate Scenes' });
    await seedValidFourLevelOutline(bookDir);

    // Duplicate sc-001 in ch-002
    await writeOutlineFile(bookDir, 'outline/chapters/ch-002.md', {
      id: 'ch-002',
      type: 'chapter',
      title: 'Chapter 2',
      eventIds: ['ev-001'],
      pov: 'char:lin',
      hook: 'Hook',
      scenes: [
        {
          id: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d001:s02' },
          location: 'loc:pier-nine',
          pov: 'char:lin',
        },
      ],
    });

    // Missing frontmatter in an extra part file
    await fs.writeFile(
      path.join(bookDir, 'outline/parts/part-no-fm.md'),
      '# No frontmatter here\n',
      'utf8',
    );

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'outline', 'validate', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_VALIDATION_ERROR);

    const res = JSON.parse(io.stdout()) as OutlineValidationResult;
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'DUPLICATE_SCENE_ID',
        file: 'outline/chapters/ch-002.md',
        path: 'scenes[0].id',
      }),
    );
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        code: 'MISSING_FRONTMATTER',
        file: 'outline/parts/part-no-fm.md',
      }),
    );
  });
});
