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
  ForeshadowEventSchema,
  GatesLedgerSchema,
  WORKSPACE_PATHS,
  appendJsonl,
  atomicWriteJson,
  readJsonFile,
  runCli,
  type CliIo,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-cli-'): Promise<string> {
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

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('CLI: novel init & novel status', () => {
  it('initializes an empty Book Workspace and reports clean status via --json', async () => {
    const bookDir = await makeTempDir();
    const initIo = createMemoryIo();

    const initCode = await runCli(
      ['node', 'novel', 'init', '--title', 'The Iron Bell', '--book', bookDir, '--json'],
      initIo.io,
    );
    expect(initCode).toBe(EXIT_OK);

    const initJson = JSON.parse(initIo.stdout()) as {
      bookPath: string;
      bookId: string;
      title: string;
      profile: string;
      createdFiles: string[];
    };
    expect(initJson.bookPath).toBe(bookDir);
    expect(initJson.bookId).toBe('the-iron-bell');
    expect(initJson.title).toBe('The Iron Bell');
    expect(initJson.profile).toBe('mystery-mid');
    expect(initJson.createdFiles).toContain(WORKSPACE_PATHS.bookConfig);
    expect(initJson.createdFiles).toContain(WORKSPACE_PATHS.defaultProfile);
    expect(initJson.createdFiles).toContain(WORKSPACE_PATHS.bookOutline);
    expect(initJson.createdFiles).toContain(WORKSPACE_PATHS.gates);

    const statusIo = createMemoryIo();
    const statusCode = await runCli(
      ['node', 'novel', '--book', bookDir, '--json', 'status'],
      statusIo.io,
    );
    expect(statusCode).toBe(EXIT_OK);

    const statusJson = JSON.parse(statusIo.stdout()) as {
      dirty: unknown[];
      stale: unknown[];
      unscheduledForeshadow: unknown[];
      gates: Record<string, { status: string; targetType: string }>;
    };
    expect(statusJson.dirty).toEqual([]);
    expect(statusJson.stale).toEqual([]);
    expect(statusJson.unscheduledForeshadow).toEqual([]);
    expect(statusJson.gates['book']?.status).toBe('draft');
    expect(statusJson.gates['book']?.targetType).toBe('book');
  });

  it('rejects non-empty directory with exit code 2 unless --force is passed', async () => {
    const bookDir = await makeTempDir();
    await fs.writeFile(path.join(bookDir, 'existing.txt'), 'hello', 'utf8');

    const failIo = createMemoryIo();
    const failCode = await runCli(
      ['node', 'novel', 'init', '--title', 'Conflict Book', '--book', bookDir, '--json'],
      failIo.io,
    );
    expect(failCode).toBe(EXIT_CLI_ARG_ERROR);
    const failJson = JSON.parse(failIo.stdout()) as {
      ok: boolean;
      error: { code: string; exitCode: number };
    };
    expect(failJson.ok).toBe(false);
    expect(failJson.error.code).toBe('DIR_NOT_EMPTY');
    expect(failJson.error.exitCode).toBe(EXIT_CLI_ARG_ERROR);

    const forceIo = createMemoryIo();
    const forceCode = await runCli(
      ['node', 'novel', 'init', '--title', 'Conflict Book', '--force', '--book', bookDir, '--json'],
      forceIo.io,
    );
    expect(forceCode).toBe(EXIT_OK);
  });

  it('returns exit code 2 on missing required CLI arguments', async () => {
    const bookDir = await makeTempDir();
    const io = createMemoryIo();

    const code = await runCli(
      ['node', 'novel', 'init', '--book', bookDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_CLI_ARG_ERROR);
    const parsed = JSON.parse(io.stdout()) as { ok: boolean; error: { code: string } };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('CLI_ARG_ERROR');
  });

  it('returns exit code 1 when running status on an uninitialized directory', async () => {
    const emptyDir = await makeTempDir();
    const io = createMemoryIo();

    const code = await runCli(
      ['node', 'novel', 'status', '--book', emptyDir, '--json'],
      io.io,
    );
    expect(code).toBe(EXIT_SYSTEM_ERROR);
    const parsed = JSON.parse(io.stdout()) as { ok: boolean; error: { code: string } };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('INVALID_WORKSPACE');
  });

  it('detects direct Markdown edits via SHA-256 hash mismatch and revokes approved status', async () => {
    const bookDir = await makeTempDir();
    const initIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', 'init', '--title', 'Hash Check', '--book', bookDir, '--json'],
        initIo.io,
      ),
    ).toBe(EXIT_OK);

    // Simulate the book gate being approved
    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const bookGate = ledger.gates['book'];
    expect(bookGate).toBeDefined();
    if (bookGate) {
      bookGate.status = 'approved';
    }
    await atomicWriteJson(gatesPath, ledger);

    // Directly edit outline/book.md as a human author
    const outlinePath = path.join(bookDir, WORKSPACE_PATHS.bookOutline);
    await fs.appendFile(outlinePath, '\nDirect human edit to outline.\n', 'utf8');

    const statusIo = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'status', '--book', bookDir, '--json'],
      statusIo.io,
    );
    expect(code).toBe(EXIT_OK);

    const status = JSON.parse(statusIo.stdout()) as {
      dirty: Array<{ targetId: string; file: string; reason: string; expectedHash: string; actualHash: string }>;
      gates: Record<string, { status: string }>;
    };
    expect(status.dirty).toHaveLength(1);
    expect(status.dirty[0]?.targetId).toBe('book');
    expect(status.dirty[0]?.file).toBe('outline/book.md');
    expect(status.dirty[0]?.reason).toBe('hash_mismatch');
    expect(status.dirty[0]?.actualHash).not.toBe(status.dirty[0]?.expectedHash);
    expect(status.gates['book']?.status).toBe('dirty');
  });

  it('reports stale gates and unscheduled prose foreshadowing', async () => {
    const bookDir = await makeTempDir();
    const initIo = createMemoryIo();
    await runCli(['node', 'novel', 'init', '--title', 'Foreshadow Book', '--book', bookDir], initIo.io);

    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
    ledger.gates['ch-002'] = {
      targetId: 'ch-002',
      targetType: 'chapter',
      status: 'stale',
      retryCount: 0,
      sourceHashes: {},
      note: 'Upstream Read-Set changed',
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(gatesPath, ledger);

    const foreshadowPath = path.join(bookDir, WORKSPACE_PATHS.foreshadowEvents);
    await appendJsonl(
      foreshadowPath,
      {
        seq: 1,
        foreshadowId: 'fs-001',
        op: 'plant',
        chapterId: 'ch-001',
        storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
        origin: 'prose',
        revealMode: 'forward',
        description: 'Cracked bronze bell on the dock',
        evidenceQuote: 'A cracked bronze bell swung silently.',
      },
      ForeshadowEventSchema,
    );

    const statusIo = createMemoryIo();
    expect(
      await runCli(['node', 'novel', 'status', '--book', bookDir, '--json'], statusIo.io),
    ).toBe(EXIT_OK);

    const status = JSON.parse(statusIo.stdout()) as {
      stale: Array<{ targetId: string; note?: string }>;
      unscheduledForeshadow: Array<{ foreshadowId: string; chapterId: string }>;
    };
    expect(status.stale).toEqual([
      { targetId: 'ch-002', targetType: 'chapter', note: 'Upstream Read-Set changed' },
    ]);
    expect(status.unscheduledForeshadow).toEqual([
      {
        foreshadowId: 'fs-001',
        chapterId: 'ch-001',
        description: 'Cracked bronze bell on the dock',
      },
    ]);
  });

  it('rejects tampered ledger paths escaping book root with exit code 2', async () => {
    const bookDir = await makeTempDir();
    const initIo = createMemoryIo();
    await runCli(['node', 'novel', 'init', '--title', 'Boundary Test', '--book', bookDir], initIo.io);

    const gatesPath = path.join(bookDir, WORKSPACE_PATHS.gates);
    const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const bookGate = ledger.gates['book'];
    if (bookGate) {
      bookGate.sourceHashes['../../etc/passwd'] = 'deadbeef';
    }
    await atomicWriteJson(gatesPath, ledger);

    const statusIo = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', 'status', '--book', bookDir, '--json'],
      statusIo.io,
    );
    expect(code).toBe(EXIT_CLI_ARG_ERROR);
    const parsed = JSON.parse(statusIo.stdout()) as { ok: boolean; error: { code: string } };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('PATH_ESCAPE');
  });

  it('executes built CLI binary end-to-end with proper process exit codes', async () => {
    const bookDir = await makeTempDir();
    const cliEntry = path.resolve(process.cwd(), 'dist/cli/index.js');

    const { stdout } = await execFileAsync(process.execPath, [
      cliEntry,
      'init',
      '--title',
      'Subprocess Book',
      '--book',
      bookDir,
      '--json',
    ]);
    const parsedInit = JSON.parse(stdout) as { title: string };
    expect(parsedInit.title).toBe('Subprocess Book');

    const statusRes = await execFileAsync(process.execPath, [
      cliEntry,
      'status',
      '--book',
      bookDir,
      '--json',
    ]);
    const parsedStatus = JSON.parse(statusRes.stdout) as { dirty: unknown[] };
    expect(parsedStatus.dirty).toEqual([]);

    // Verify non-zero exit code 2 on non-empty re-init
    let failedCode: number | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        'init',
        '--title',
        'Subprocess Book',
        '--book',
        bookDir,
        '--json',
      ]);
    } catch (err) {
      failedCode = (err as { code?: number }).code;
    }
    expect(failedCode).toBe(EXIT_CLI_ARG_ERROR);
  });
});
