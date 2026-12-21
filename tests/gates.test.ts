import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuditEntrySchema,
  EXIT_GATE_BLOCK,
  EXIT_OK,
  EXIT_VALIDATION_ERROR,
  GatesLedgerSchema,
  WORKSPACE_PATHS,
  atomicWriteJson,
  initBookWorkspace,
  readJsonFile,
  readJsonl,
  runCli,
  serializeMarkdownWithFrontmatter,
  sha256File,
  type CliIo,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-gate-'): Promise<string> {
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
  body = '# Content\n',
): Promise<void> {
  const fullPath = path.join(bookRoot, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, serializeMarkdownWithFrontmatter(frontmatter, body), 'utf8');
}

async function seedValidBookPartEventChapter(bookRoot: string): Promise<void> {
  await writeMd(bookRoot, WORKSPACE_PATHS.bookOutline, {
    id: 'book',
    type: 'book',
    title: 'Gate Test Book',
    parts: ['part-01'],
  });

  await writeMd(bookRoot, 'outline/parts/part-01.md', {
    id: 'part-01',
    type: 'part',
    bookId: 'book',
    title: 'Part I',
    arcGoal: 'Find the truth',
    climax: 'The confrontation',
    events: ['ev-001'],
  });

  await writeMd(bookRoot, 'outline/events/ev-001.md', {
    id: 'ev-001',
    type: 'event',
    partId: 'part-01',
    title: 'Opening Incident',
    preconditions: ['start'],
    postconditions: ['clue_found'],
    scene: {
      goal: 'Search the pier',
      conflict: 'Ambushed in the fog',
      outcome: 'Escapes with a bronze bell',
    },
    sequel: {
      reaction: 'Alert and suspicious',
      dilemma: 'Report or investigate alone',
      decision: 'Investigate alone',
    },
  });

  await writeMd(bookRoot, 'outline/chapters/ch-001.md', {
    id: 'ch-001',
    type: 'chapter',
    title: 'Chapter 1',
    eventIds: ['ev-001'],
    pov: 'char:lin',
    hook: 'A lantern flickers behind the warehouse.',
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

  await writeMd(
    bookRoot,
    'chapters/ch-001.md',
    { id: 'ch-001', title: 'Chapter 1' },
    'Fog rolled across Pier Nine as Lin lifted the cracked bronze bell.\n',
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

describe('Gate workflow (novel gate approve | escalate)', () => {
  it('approves valid Book, Part, and Event outlines, records SHA-256 hashes, and appends audit records', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Gate Test Book' });
    await seedValidBookPartEventChapter(bookDir);

    // Approve book
    const bookIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          'gate',
          'approve',
          '--target',
          'book',
          '--note',
          'Book premise approved',
          '--book',
          bookDir,
          '--json',
        ],
        bookIo.io,
      ),
    ).toBe(EXIT_OK);

    const bookRes = JSON.parse(bookIo.stdout()) as {
      target: string;
      targetType: string;
      previousStatus: string;
      status: string;
      sourceHashes: Record<string, string>;
      note: string;
    };
    const expectedBookHash = await sha256File(path.join(bookDir, WORKSPACE_PATHS.bookOutline));
    expect(bookRes.target).toBe('book');
    expect(bookRes.targetType).toBe('book');
    expect(bookRes.previousStatus).toBe('draft');
    expect(bookRes.status).toBe('approved');
    expect(bookRes.note).toBe('Book premise approved');
    expect(bookRes.sourceHashes[WORKSPACE_PATHS.bookOutline]).toBe(expectedBookHash);

    // Approve part-01
    const partIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'gate', 'approve', '--target', 'part-01', '--book', bookDir, '--json'],
        partIo.io,
      ),
    ).toBe(EXIT_OK);

    // Approve ev-001
    const eventIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'gate', 'approve', '--target', 'ev-001', '--book', bookDir, '--json'],
        eventIo.io,
      ),
    ).toBe(EXIT_OK);

    // Verify gates.json persisted all three with exact SHA-256 hashes
    const ledger = await readJsonFile(path.join(bookDir, WORKSPACE_PATHS.gates), GatesLedgerSchema);
    expect(ledger.gates['book']?.status).toBe('approved');
    expect(ledger.gates['part-01']?.status).toBe('approved');
    expect(ledger.gates['part-01']?.sourceHashes['outline/parts/part-01.md']).toBe(
      await sha256File(path.join(bookDir, 'outline/parts/part-01.md')),
    );
    expect(ledger.gates['ev-001']?.status).toBe('approved');
    expect(ledger.gates['ev-001']?.sourceHashes['outline/events/ev-001.md']).toBe(
      await sha256File(path.join(bookDir, 'outline/events/ev-001.md')),
    );

    // Verify audit.jsonl recorded all approve actions in order
    const auditEntries = await readJsonl(
      path.join(bookDir, WORKSPACE_PATHS.audit),
      AuditEntrySchema,
    );
    const gateActions = auditEntries.filter((e) => e.action === 'gate.approve');
    expect(gateActions.map((e) => e.target)).toEqual(['book', 'part-01', 'ev-001']);
    expect(gateActions[0]?.details?.['fromStatus']).toBe('draft');
    expect(gateActions[0]?.details?.['toStatus']).toBe('approved');
    expect(gateActions[0]?.details?.['note']).toBe('Book premise approved');
  });

  it('rejects approving an unvalidated/invalid outline target with exit code 4 without mutating Gate state', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Invalid Event Gate' });
    await seedValidBookPartEventChapter(bookDir);

    // Break ev-001 by removing required sequel field
    await writeMd(bookDir, 'outline/events/ev-001.md', {
      id: 'ev-001',
      type: 'event',
      partId: 'part-01',
      title: 'Broken Event',
      preconditions: ['start'],
      postconditions: ['end'],
      scene: { goal: 'g', conflict: 'c', outcome: 'o' },
    });

    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const auditPath = path.join(bookDir, WORKSPACE_PATHS.audit);
    const gatesBefore = await fs.readFile(gatesPath, 'utf8');
    const auditBefore = await fs.readFile(auditPath, 'utf8');

    const io = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'gate', 'approve', '--target', 'ev-001', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_GATE_BLOCK);

    const parsed = JSON.parse(io.stdout()) as {
      ok: boolean;
      error: { code: string; exitCode: number };
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('GATE_TARGET_UNVALIDATED');
    expect(parsed.error.exitCode).toBe(EXIT_GATE_BLOCK);

    // Zero mutation on failure
    expect(await fs.readFile(gatesPath, 'utf8')).toBe(gatesBefore);
    expect(await fs.readFile(auditPath, 'utf8')).toBe(auditBefore);
  });

  it('rejects approving an unvalidated chapter (draft/staged) and allows approving critic_passed chapter with SHA-256 hashes', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Chapter Gate Book' });
    await seedValidBookPartEventChapter(bookDir);

    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const gatesBefore = await fs.readFile(gatesPath, 'utf8');

    // Attempt to approve ch-001 while unvalidated (implicit draft) -> exit code 4
    const draftIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'gate', 'approve', '--target', 'ch-001', '--book', bookDir, '--json'],
        draftIo.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    expect(await fs.readFile(gatesPath, 'utf8')).toBe(gatesBefore);

    // Set ch-001 to critic_passed with current hashes
    const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const chOutlineHash = await sha256File(path.join(bookDir, 'outline/chapters/ch-001.md'));
    const chProseHash = await sha256File(path.join(bookDir, 'chapters/ch-001.md'));
    ledger.gates['ch-001'] = {
      targetId: 'ch-001',
      targetType: 'chapter',
      status: 'critic_passed',
      retryCount: 0,
      sourceHashes: {
        'outline/chapters/ch-001.md': chOutlineHash,
        'chapters/ch-001.md': chProseHash,
      },
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(gatesPath, ledger);

    // Now approve ch-001 -> succeeds
    const approveIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          'gate',
          'approve',
          '--target',
          'ch-001',
          '--note',
          'L3 sign-off',
          '--book',
          bookDir,
          '--json',
        ],
        approveIo.io,
      ),
    ).toBe(EXIT_OK);

    const res = JSON.parse(approveIo.stdout()) as {
      target: string;
      status: string;
      sourceHashes: Record<string, string>;
    };
    expect(res.target).toBe('ch-001');
    expect(res.status).toBe('approved');
    expect(res.sourceHashes['outline/chapters/ch-001.md']).toBe(chOutlineHash);
    expect(res.sourceHashes['chapters/ch-001.md']).toBe(chProseHash);
  });

  it('rejects approving a dirty target (explicitly dirty or drifted hash) with exit code 4 without mutating Gate state', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Dirty Gate Book' });
    await seedValidBookPartEventChapter(bookDir);

    // First approve part-01
    const approveIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'gate', 'approve', '--target', 'part-01', '--book', bookDir, '--json'],
        approveIo.io,
      ),
    ).toBe(EXIT_OK);

    // Direct human edit to approved part-01.md causes hash drift -> effective status is dirty
    await fs.appendFile(
      path.join(bookDir, 'outline/parts/part-01.md'),
      '\nDirect unapproved edit.\n',
      'utf8',
    );

    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const gatesBefore = await fs.readFile(gatesPath, 'utf8');

    const dirtyApproveIo = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'gate', 'approve', '--target', 'part-01', '--book', bookDir, '--json'],
      dirtyApproveIo.io,
    );
    expect(code).toBe(EXIT_GATE_BLOCK);

    const parsed = JSON.parse(dirtyApproveIo.stdout()) as {
      ok: boolean;
      error: { code: string; details: { currentStatus: string } };
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('ILLEGAL_GATE_TRANSITION');
    expect(parsed.error.details.currentStatus).toBe('dirty');

    // gates.json must not have been mutated
    expect(await fs.readFile(gatesPath, 'utf8')).toBe(gatesBefore);
  });

  it('supports escalate -> approve human resolution workflow and rejects illegal escalations with exit code 4', async () => {
    const bookDir = await makeTempDir();
    await initBookWorkspace({ bookRoot: bookDir, title: 'Escalation Book' });
    await seedValidBookPartEventChapter(bookDir);

    // Escalate ch-001 (e.g. critic oscillation)
    const escalateIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          'gate',
          'escalate',
          '--target',
          'ch-001',
          '--note',
          'Consistency and Reader critics deadlocked after 2 retries',
          '--book',
          bookDir,
          '--json',
        ],
        escalateIo.io,
      ),
    ).toBe(EXIT_OK);

    const escalateRes = JSON.parse(escalateIo.stdout()) as {
      target: string;
      previousStatus: string;
      status: string;
      note: string;
    };
    expect(escalateRes.target).toBe('ch-001');
    expect(escalateRes.previousStatus).toBe('draft');
    expect(escalateRes.status).toBe('escalated');
    expect(escalateRes.note).toBe('Consistency and Reader critics deadlocked after 2 retries');

    // Escalating an already escalated target fails with exit code 4 without mutating state
    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const gatesSnapshot = await fs.readFile(gatesPath, 'utf8');
    const doubleEscalateIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'gate', 'escalate', '--target', 'ch-001', '--book', bookDir, '--json'],
        doubleEscalateIo.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    expect(await fs.readFile(gatesPath, 'utf8')).toBe(gatesSnapshot);

    // Human resolves escalation by approving ch-001
    const resolveIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          'gate',
          'approve',
          '--target',
          'ch-001',
          '--note',
          'Human accepted prose pacing',
          '--book',
          bookDir,
          '--json',
        ],
        resolveIo.io,
      ),
    ).toBe(EXIT_OK);

    const resolveRes = JSON.parse(resolveIo.stdout()) as {
      previousStatus: string;
      status: string;
    };
    expect(resolveRes.previousStatus).toBe('escalated');
    expect(resolveRes.status).toBe('approved');

    // Escalating an already approved intact target fails with exit code 4
    const approvedSnapshot = await fs.readFile(gatesPath, 'utf8');
    const badEscalateIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'gate', 'escalate', '--target', 'ch-001', '--book', bookDir, '--json'],
        badEscalateIo.io,
      ),
    ).toBe(EXIT_GATE_BLOCK);
    expect(await fs.readFile(gatesPath, 'utf8')).toBe(approvedSnapshot);

    // Verify audit trail contains both escalate and approve entries
    const auditEntries = await readJsonl(
      path.join(bookDir, WORKSPACE_PATHS.audit),
      AuditEntrySchema,
    );
    const chAudit = auditEntries.filter((e) => e.target === 'ch-001');
    expect(chAudit.map((e) => e.action)).toEqual(['gate.escalate', 'gate.approve']);
  });

  it('returns proper process exit codes (0, 3, 4) when invoked via built CLI binary', async () => {
    const bookDir = await makeTempDir();
    const cliEntry = path.resolve(process.cwd(), 'dist/cli/index.js');

    await initBookWorkspace({ bookRoot: bookDir, title: 'Subprocess Gate Book' });
    await seedValidBookPartEventChapter(bookDir);

    // Exit code 0: outline validate passes
    const valRes = await execFileAsync(process.execPath, [
      cliEntry,
      'outline',
      'validate',
      '--book',
      bookDir,
      '--json',
    ]);
    expect(JSON.parse(valRes.stdout).ok).toBe(true);

    // Exit code 0: gate approve book passes
    const appRes = await execFileAsync(process.execPath, [
      cliEntry,
      'gate',
      'approve',
      '--target',
      'book',
      '--book',
      bookDir,
      '--json',
    ]);
    expect(JSON.parse(appRes.stdout).status).toBe('approved');

    // Exit code 4: re-approving already approved book fails
    let gateCode: number | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        'gate',
        'approve',
        '--target',
        'book',
        '--book',
        bookDir,
        '--json',
      ]);
    } catch (err) {
      gateCode = (err as { code?: number }).code;
    }
    expect(gateCode).toBe(EXIT_GATE_BLOCK);

    // Exit code 3: invalid outline fails with exit code 3
    await writeMd(bookDir, 'outline/events/ev-001.md', {
      id: 'ev-001',
      type: 'event',
      partId: 'part-missing',
      title: 'Broken',
      preconditions: [],
      postconditions: [],
    });
    let valFailCode: number | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        'outline',
        'validate',
        '--book',
        bookDir,
        '--json',
      ]);
    } catch (err) {
      valFailCode = (err as { code?: number }).code;
    }
    expect(valFailCode).toBe(EXIT_VALIDATION_ERROR);
  });
});
