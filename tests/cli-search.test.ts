import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXIT_CLI_ARG_ERROR,
  EXIT_OK,
  EXIT_SYSTEM_ERROR,
  EXIT_VALIDATION_ERROR,
  runCli,
  type CliIo,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-search-'): Promise<string> {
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

async function writeFile(root: string, relPath: string, content: string): Promise<void> {
  const abs = path.join(root, relPath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

async function initBookWithCanonAndChapters(bookDir: string): Promise<void> {
  const initIo = createMemoryIo();
  const code = await runCli(
    ['node', 'novel', 'init', '--title', 'Harbor Mystery', '--book', bookDir, '--json'],
    initIo.io,
  );
  expect(code).toBe(EXIT_OK);

  await writeFile(
    bookDir,
    'canon/axioms/no-teleport.md',
    `---
id: axiom:no-teleport
type: axiom
pinned: true
name: No Teleportation
---
Spatial teleportation always kills the caster via backlash.
`,
  );

  await writeFile(
    bookDir,
    'canon/entities/loc-old-dock.md',
    `---
id: loc:old-dock
type: location
name: Old Dock
aliases:
  - Whispering Pier
  - 老码头
links: []
eras:
  - id: pre-fire
    validUntilStoryTime: "era1:d010:s99"
    content: "Before the Great Fire, timber barges docked here every morning."
  - id: post-fire
    validFromStoryTime: "era2:d001:s01"
    content: "Charred pilings jut from the tide."
---
`,
  );

  await writeFile(
    bookDir,
    'canon/entities/char-lin.md',
    `---
id: char:lin
type: character
name: Lin Shen
aliases:
  - The Bellkeeper
  - 林深
links:
  - loc:old-dock
---
Harbor investigator who carries a cracked bronze bell.
`,
  );

  await writeFile(
    bookDir,
    'chapters/ch-001.md',
    `---
id: ch-001
title: Fog Over the Pier
---
Fog rolled over Whispering Pier before dawn.
The Bellkeeper paused beside a cracked bronze bell hanging from a charred piling.
No one spoke of spatial teleportation after the harbor trials.
`,
  );

  await writeFile(
    bookDir,
    'chapters/ch-002.md',
    `---
id: ch-002
title: Cold Ledger
---
林深翻开账本，发现老码头的铁钥匙已经失踪。
`,
  );
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('CLI: novel search', () => {
  it('searches by --query across Canon Axioms, entities, aliases, and Chapter prose', async () => {
    const bookDir = await makeTempDir();
    await initBookWithCanonAndChapters(bookDir);

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'search', '--query', 'bronze bell', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_OK);

    const parsed = JSON.parse(io.stdout()) as {
      hits: Array<{ file: string; line: number; excerpt: string }>;
    };
    expect(parsed.hits).toHaveLength(2);
    expect(parsed.hits[0]).toEqual({
      file: 'canon/entities/char-lin.md',
      line: 11,
      excerpt: 'Harbor investigator who carries a cracked bronze bell.',
    });
    expect(parsed.hits[1]).toEqual({
      file: 'chapters/ch-001.md',
      line: 6,
      excerpt: 'The Bellkeeper paused beside a cracked bronze bell hanging from a charred piling.',
    });
  });

  it('searches by --entity across Canon definitions, links, and Chapter prose via name and aliases', async () => {
    const bookDir = await makeTempDir();
    await initBookWithCanonAndChapters(bookDir);

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'search', '--entity', 'loc:old-dock', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_OK);

    const parsed = JSON.parse(io.stdout()) as {
      hits: Array<{ file: string; line: number; excerpt: string }>;
    };
    const hitFiles = Array.from(new Set(parsed.hits.map((h) => h.file)));
    expect(hitFiles).toEqual([
      'canon/entities/char-lin.md',
      'canon/entities/loc-old-dock.md',
      'chapters/ch-001.md',
      'chapters/ch-002.md',
    ]);

    // Chapter 1 matched via English alias "Whispering Pier"
    const ch1Hit = parsed.hits.find((h) => h.file === 'chapters/ch-001.md');
    expect(ch1Hit?.line).toBe(5);
    expect(ch1Hit?.excerpt).toContain('Whispering Pier');

    // Chapter 2 matched via CJK alias "老码头"
    const ch2Hit = parsed.hits.find((h) => h.file === 'chapters/ch-002.md');
    expect(ch2Hit?.line).toBe(5);
    expect(ch2Hit?.excerpt).toContain('老码头');
  });

  it('combines --entity and --query to search within files mentioning that entity', async () => {
    const bookDir = await makeTempDir();
    await initBookWithCanonAndChapters(bookDir);

    const io = createMemoryIo();
    const code = await runCli(
      [
        'node',
        'novel',
        'search',
        '--entity',
        'char:lin',
        '--query',
        '铁钥匙',
        '--book',
        bookDir,
        '--json',
      ],
      io.io,
    );
    expect(code).toBe(EXIT_OK);

    const parsed = JSON.parse(io.stdout()) as {
      hits: Array<{ file: string; line: number; excerpt: string }>;
    };
    expect(parsed.hits).toEqual([
      {
        file: 'chapters/ch-002.md',
        line: 5,
        excerpt: '林深翻开账本，发现老码头的铁钥匙已经失踪。',
      },
    ]);
  });

  it('returns exit code 0 with an empty hits array when no matches exist', async () => {
    const bookDir = await makeTempDir();
    await initBookWithCanonAndChapters(bookDir);

    const queryIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'search', '--query', 'nonexistent-phrase-xyz', '--book', bookDir, '--json'],
        queryIo.io,
      ),
    ).toBe(EXIT_OK);
    expect(JSON.parse(queryIo.stdout())).toEqual({ hits: [] });

    const entityIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'search', '--entity', 'char:ghost', '--book', bookDir, '--json'],
        entityIo.io,
      ),
    ).toBe(EXIT_OK);
    expect(JSON.parse(entityIo.stdout())).toEqual({ hits: [] });
  });

  it('returns exit code 2 when neither --query nor --entity is provided', async () => {
    const bookDir = await makeTempDir();
    await initBookWithCanonAndChapters(bookDir);

    const io = createMemoryIo();
    const code = await runCli(['node', 'novel', 'search', '--book', bookDir, '--json'], io.io);
    expect(code).toBe(EXIT_CLI_ARG_ERROR);
    const parsed = JSON.parse(io.stdout()) as { ok: boolean; error: { code: string } };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('MISSING_SEARCH_CRITERIA');
  });

  it('fails with exit code 3 on invalid Canon frontmatter, overlapping Eras, or dangling links', async () => {
    // 1. Overlapping Era intervals
    const overlapDir = await makeTempDir();
    await initBookWithCanonAndChapters(overlapDir);
    await writeFile(
      overlapDir,
      'canon/entities/bad-era.md',
      `---
id: loc:bad-era
type: location
name: Bad Era
eras:
  - id: e1
    validFromStoryTime: "era1:d001:s01"
    validUntilStoryTime: "era1:d005:s01"
    content: "First"
  - id: e2
    validFromStoryTime: "era1:d005:s01"
    validUntilStoryTime: "era1:d010:s01"
    content: "Second"
---
`,
    );

    const overlapIo = createMemoryIo();
    expect(
      await runCli(['node', 'novel', 'search', '--query', 'First', '--book', overlapDir, '--json'], overlapIo.io),
    ).toBe(EXIT_VALIDATION_ERROR);
    expect(JSON.parse(overlapIo.stdout()).error.code).toBe('OVERLAPPING_ERA_INTERVALS');

    // 2. Dangling link
    const danglingDir = await makeTempDir();
    await initBookWithCanonAndChapters(danglingDir);
    await writeFile(
      danglingDir,
      'canon/entities/dangling.md',
      `---
id: char:dangling
type: character
name: Dangling
links:
  - loc:missing-place
---
Links to nowhere.
`,
    );

    const danglingIo = createMemoryIo();
    expect(
      await runCli(['node', 'novel', 'search', '--query', 'nowhere', '--book', danglingDir, '--json'], danglingIo.io),
    ).toBe(EXIT_VALIDATION_ERROR);
    expect(JSON.parse(danglingIo.stdout()).error.code).toBe('DANGLING_CANON_LINK');
  });

  it('returns exit code 1 when run outside a valid Book Workspace', async () => {
    const emptyDir = await makeTempDir();
    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'search', '--query', 'anything', '--book', emptyDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_SYSTEM_ERROR);
  });

  it('runs built CLI binary end-to-end with exit code 0 on empty search and exit code 3 on invalid Canon', async () => {
    const bookDir = await makeTempDir();
    await initBookWithCanonAndChapters(bookDir);
    const cliEntry = path.resolve(process.cwd(), 'dist/cli/index.js');

    const hitRes = await execFileAsync(process.execPath, [
      cliEntry,
      'search',
      '--entity',
      'char:lin',
      '--book',
      bookDir,
      '--json',
    ]);
    const parsedHits = JSON.parse(hitRes.stdout) as { hits: Array<{ file: string }> };
    expect(parsedHits.hits.some((h) => h.file === 'chapters/ch-001.md')).toBe(true);
    expect(parsedHits.hits.some((h) => h.file === 'chapters/ch-002.md')).toBe(true);

    const emptyRes = await execFileAsync(process.execPath, [
      cliEntry,
      'search',
      '--query',
      'definitely-no-hit',
      '--book',
      bookDir,
      '--json',
    ]);
    expect(JSON.parse(emptyRes.stdout)).toEqual({ hits: [] });

    // Introduce dangling link and verify subprocess exits with code 3
    await writeFile(
      bookDir,
      'canon/entities/broken-link.md',
      `---
id: item:broken
type: item
name: Broken Item
links:
  - char:nonexistent
---
Broken item.
`,
    );

    let failedCode: number | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        'search',
        '--query',
        'Broken',
        '--book',
        bookDir,
        '--json',
      ]);
    } catch (err) {
      failedCode = (err as { code?: number }).code;
    }
    expect(failedCode).toBe(EXIT_VALIDATION_ERROR);
  });
});
