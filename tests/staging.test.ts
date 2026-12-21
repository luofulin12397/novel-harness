import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuditEntrySchema,
  CallbacksLedgerSchema,
  CommittedSceneDeltaSchema,
  ContinuityStateSchema,
  EXIT_GATE_BLOCK,
  EXIT_OK,
  EXIT_VALIDATION_ERROR,
  GatesLedgerSchema,
  StateDeltaSchema,
  SummariesLedgerSchema,
  WORKSPACE_PATHS,
  escalateGate,
  initBookWorkspace,
  pathExists,
  readJsonFile,
  readJsonl,
  runCli,
  serializeMarkdownWithFrontmatter,
  sha256File,
  stageCommit,
  stageSubmit,
  type CliIo,
  type CriticReport,
  type StateDelta,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-stage-'): Promise<string> {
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

async function writeChapterProse(
  bookRoot: string,
  chapterId: string,
  body: string,
): Promise<string> {
  const relPath = path.posix.join(WORKSPACE_PATHS.chaptersDir, `${chapterId}.md`);
  const fullPath = path.join(bookRoot, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(
    fullPath,
    serializeMarkdownWithFrontmatter({ id: chapterId, title: `Chapter ${chapterId}`, secretInFrontmatter: 'FRONTMATTER_ONLY_PHRASE' }, body),
    'utf8',
  );
  return fullPath;
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function sampleValidDelta(chapterId = 'ch-001'): StateDelta {
  return {
    chapterId,
    sceneDeltas: [
      {
        sceneId: 'sc-001',
        storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
        pov: 'char:lin',
        eventId: 'ev-001',
        mutations: [
          {
            type: 'character.location',
            characterId: 'char:lin',
            location: 'loc:pier-nine',
            evidenceQuote: 'Lin stepped onto Pier Nine in the mist.',
          },
          {
            type: 'character.possession.add',
            characterId: 'char:lin',
            itemId: 'item:bronze_bell',
            evidenceQuote: 'He lifted the cracked bronze bell from the crate.',
          },
          {
            type: 'epistemic.belief',
            holderId: 'char:lin',
            propositionId: 'prop:fake_alibi',
            stance: 'believes_true',
            truthValue: false,
            evidenceQuote: 'Lin trusted the watchman’s quiet alibi.',
          },
          {
            type: 'epistemic.reader_knows',
            propositionId: 'prop:bloody_glove',
            knows: true,
            evidenceQuote: 'Behind the crate lay a bloodstained harbor glove.',
          },
        ],
        readSet: [
          {
            kind: 'character',
            entityId: 'char:lin',
            field: 'status',
            expectedValue: 'active',
            evidenceQuote: 'Lin stepped onto Pier Nine in the mist.',
          },
        ],
      },
    ],
    foreshadowOps: [
      {
        foreshadowId: 'fs-001',
        op: 'plant',
        storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
        origin: 'prose',
        revealMode: 'forward',
        description: 'Cracked bronze bell',
        evidenceQuote: 'He lifted the cracked bronze bell from the crate.',
      },
    ],
    callbackAdds: [
      {
        id: 'cb-001',
        description: 'Harbor fog horn',
        motif: 'foghorn',
        evidenceQuote: 'A distant foghorn echoed over the water.',
      },
    ],
    summary: 'Lin investigates Pier Nine and recovers a cracked bronze bell.',
    sourceHashes: {},
  };
}

const SAMPLE_PROSE = [
  'Lin stepped onto Pier Nine in the mist.',
  'A distant foghorn echoed over the water.',
  'He lifted the cracked bronze bell from the crate.',
  'Lin trusted the watchman’s quiet alibi.',
  'Behind the crate lay a bloodstained harbor glove.',
  '',
].join('\n');

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Transactional Staging (novel stage submit | discard | commit)', () => {
  it('stages a valid StateDelta with verbatim evidenceQuotes without mutating committed ledgers', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Staging Test' });
    const chapterPath = await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const deltaPath = path.join(bookRoot, 'tmp-delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));

    const mem = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'submit', '--chapter', 'ch-001', '--file', deltaPath],
      mem.io,
    );

    expect(code).toBe(EXIT_OK);
    const out = JSON.parse(mem.stdout()) as { staged: boolean; chapterId: string; sourceHashes: Record<string, string> };
    expect(out.staged).toBe(true);
    expect(out.chapterId).toBe('ch-001');
    expect(out.sourceHashes['chapters/ch-001.md']).toBe(await sha256File(chapterPath));

    // Staging file exists and parses cleanly.
    const stagedPath = path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json');
    const staged = await readJsonFile(stagedPath, StateDeltaSchema);
    expect(staged.sceneDeltas).toHaveLength(1);
    expect(staged.sourceHashes['chapters/ch-001.md']).toBe(await sha256File(chapterPath));

    // Gate updated to staged, but committed ledgers remain untouched.
    const gates = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.gates), GatesLedgerSchema);
    expect(gates.gates['ch-001']?.status).toBe('staged');

    const scenesDir = path.join(bookRoot, WORKSPACE_PATHS.scenesStateDir);
    const committedFiles = (await fs.readdir(scenesDir)).filter((f) => f.endsWith('.json'));
    expect(committedFiles).toEqual([]);

    const summaries = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.summaries), SummariesLedgerSchema);
    expect(summaries.chapters['ch-001']).toBeUndefined();

    const audit = await readJsonl(path.join(bookRoot, WORKSPACE_PATHS.audit), AuditEntrySchema);
    expect(audit.some((e) => e.action === 'stage.submit' && e.target === 'ch-001')).toBe(true);
  });

  it('rejects fabricated or non-existent evidenceQuote with exit code 3 and zero ledger mutation', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Fabricated Quote Test' });
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);

    const gatesBefore = await fs.readFile(path.join(bookRoot, WORKSPACE_PATHS.gates), 'utf8');
    const foreshadowBefore = await fs.readFile(path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents), 'utf8');

    // Case 1: fabricated mutation quote + frontmatter-only quote in readSet + fabricated foreshadowOp quote.
    const badDelta = sampleValidDelta('ch-001');
    badDelta.sceneDeltas[0]!.mutations[0]!.evidenceQuote = 'Lin flew across the harbor on a dragon.';
    badDelta.sceneDeltas[0]!.readSet[0]!.evidenceQuote = 'FRONTMATTER_ONLY_PHRASE';
    badDelta.foreshadowOps[0]!.evidenceQuote = 'A golden sword gleamed in the shadows.';

    const deltaPath = path.join(bookRoot, 'bad-delta.json');
    await writeJson(deltaPath, badDelta);

    const mem = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'submit', '--chapter', 'ch-001', '--file', deltaPath],
      mem.io,
    );

    expect(code).toBe(EXIT_VALIDATION_ERROR);
    const out = JSON.parse(mem.stdout()) as { ok: boolean; error: { code: string; details: { errors: Array<{ path: string }> } } };
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('EVIDENCE_QUOTE_NOT_FOUND');
    expect(out.error.details.errors).toHaveLength(3);
    expect(out.error.details.errors.map((e) => e.path)).toEqual([
      'sceneDeltas[0].mutations[0].evidenceQuote',
      'sceneDeltas[0].readSet[0].evidenceQuote',
      'foreshadowOps[0].evidenceQuote',
    ]);

    // Verify ZERO mutation to staging or committed ledgers.
    expect(await pathExists(path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json'))).toBe(false);
    expect(await fs.readFile(path.join(bookRoot, WORKSPACE_PATHS.gates), 'utf8')).toBe(gatesBefore);
    expect(await fs.readFile(path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents), 'utf8')).toBe(foreshadowBefore);
  });

  it('discards a Staging Delta cleanly with zero side effects on committed snapshots or Foreshadowing logs', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Discard Test' });
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);

    // Seed an existing foreshadow event line to ensure discard never touches it.
    const foreshadowPath = path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    const seedForeshadow = '{"seq":1,"foreshadowId":"fs-seed","op":"plan","chapterId":"ch-000","storyTime":{"era":"era1","day":1,"slot":0,"orderKey":"era1:d001:s00"},"origin":"outline","revealMode":"forward","description":"Seed"}\n';
    await fs.writeFile(foreshadowPath, seedForeshadow, 'utf8');

    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    const stagingPath = path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json');
    expect(await pathExists(stagingPath)).toBe(true);

    const mem = createMemoryIo();
    const code = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'discard', '--chapter', 'ch-001'],
      mem.io,
    );
    expect(code).toBe(EXIT_OK);
    const out = JSON.parse(mem.stdout()) as { discarded: boolean; existed: boolean };
    expect(out.discarded).toBe(true);
    expect(out.existed).toBe(true);

    expect(await pathExists(stagingPath)).toBe(false);
    expect(await fs.readFile(foreshadowPath, 'utf8')).toBe(seedForeshadow);

    const gates = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.gates), GatesLedgerSchema);
    expect(gates.gates['ch-001']).toBeUndefined();

    // Idempotent second discard returns exit code 0 with existed: false.
    const mem2 = createMemoryIo();
    const code2 = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'discard', '--chapter', 'ch-001'],
      mem2.io,
    );
    expect(code2).toBe(EXIT_OK);
    expect((JSON.parse(mem2.stdout()) as { existed: boolean }).existed).toBe(false);
  });

  it('atomically commits Scene deltas, Read-Set, summaries, callbacks, and materialized state when prerequisites pass', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Commit Test' });
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);

    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    const criticReportPath = path.join(bookRoot, 'critic-pass.json');
    const passingReport: CriticReport = {
      chapterId: 'ch-001',
      passed: true,
      deltaAuditPassed: true,
      critics: [
        { critic: 'consistency', passed: true, issues: [] },
        { critic: 'reader', passed: true, issues: [] },
      ],
    };
    await writeJson(criticReportPath, passingReport);

    const onCommitForeshadowOps = vi.fn(async () => {});
    const onComputeStaleImpact = vi.fn(async () => ['ch-002']);

    const result = await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath,
      hooks: { onCommitForeshadowOps, onComputeStaleImpact },
    });

    expect(result.committed).toBe(true);
    expect(result.committedScenes).toEqual(['sc-001']);
    expect(result.status).toBe('critic_passed');
    expect(result.staleImpacted).toEqual(['ch-002']);
    expect(onCommitForeshadowOps).toHaveBeenCalledTimes(1);
    expect(onComputeStaleImpact).toHaveBeenCalledTimes(1);

    // Staging file removed.
    expect(await pathExists(path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json'))).toBe(false);

    // Committed scene delta written with Read-Set.
    const committedScene = await readJsonFile(
      path.join(bookRoot, WORKSPACE_PATHS.scenesStateDir, 'sc-001.json'),
      CommittedSceneDeltaSchema,
    );
    expect(committedScene.chapterId).toBe('ch-001');
    expect(committedScene.readSet).toHaveLength(1);

    // Materialized latest snapshot updated.
    const materialized = await readJsonFile(
      path.join(bookRoot, WORKSPACE_PATHS.materializedStateDir, 'latest.json'),
      ContinuityStateSchema,
    );
    expect(materialized.characters['char:lin']?.location).toBe('loc:pier-nine');
    expect(materialized.characters['char:lin']?.possessions).toEqual(['item:bronze_bell']);
    expect(materialized.epistemic.readerKnows).toEqual(['prop:bloody_glove']);

    // Summaries & callbacks updated.
    const summaries = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.summaries), SummariesLedgerSchema);
    expect(summaries.chapters['ch-001']).toBe('Lin investigates Pier Nine and recovers a cracked bronze bell.');

    const callbacks = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.callbacks), CallbacksLedgerSchema);
    expect(callbacks.items).toHaveLength(1);
    expect(callbacks.items[0]?.id).toBe('cb-001');

    // Gate updated and ready for human approval.
    const gates = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.gates), GatesLedgerSchema);
    expect(gates.gates['ch-001']?.status).toBe('critic_passed');
    expect(gates.gates['ch-001']?.committedDeltaHash).toBe(result.committedDeltaHash);
  });

  it('rejects commit with exit code 4 on source hash drift, failing critic report, or escalated gate', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Commit Guards Test' });
    const chapterPath = await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));

    // 1. No staging delta -> exit code 4
    const memMissing = createMemoryIo();
    const missingCode = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'commit', '--chapter', 'ch-001'],
      memMissing.io,
    );
    expect(missingCode).toBe(EXIT_GATE_BLOCK);
    expect((JSON.parse(memMissing.stdout()) as { error: { code: string } }).error.code).toBe(
      'STAGING_DELTA_NOT_FOUND',
    );

    // 2. Stage, then fail critic report -> exit code 4
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });
    const failReportPath = path.join(bookRoot, 'critic-fail.json');
    await writeJson(failReportPath, {
      chapterId: 'ch-001',
      passed: false,
      deltaAuditPassed: true,
      critics: [
        {
          critic: 'consistency',
          passed: false,
          issues: [{ code: 'TIMELINE', severity: 'error', message: 'Contradiction' }],
        },
      ],
    });
    const memFailCritic = createMemoryIo();
    const failCriticCode = await runCli(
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
        failReportPath,
      ],
      memFailCritic.io,
    );
    expect(failCriticCode).toBe(EXIT_GATE_BLOCK);
    expect((JSON.parse(memFailCritic.stdout()) as { error: { code: string } }).error.code).toBe(
      'CRITIC_CHECK_FAILED',
    );

    // 3. Edit chapter markdown after staging -> SOURCE_HASH_DRIFT (exit code 4)
    await fs.appendFile(chapterPath, '\nAn unverified manual edit.\n', 'utf8');
    const memDrift = createMemoryIo();
    const driftCode = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'commit', '--chapter', 'ch-001'],
      memDrift.io,
    );
    expect(driftCode).toBe(EXIT_GATE_BLOCK);
    expect((JSON.parse(memDrift.stdout()) as { error: { code: string } }).error.code).toBe(
      'SOURCE_HASH_DRIFT',
    );

    // 4. Re-stage with fresh hash, then escalate gate -> GATE_ESCALATED (exit code 4)
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });
    await escalateGate({ bookRoot, targetId: 'ch-001', note: 'Critic deadlock' });

    const memEsc = createMemoryIo();
    const escCode = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'commit', '--chapter', 'ch-001'],
      memEsc.io,
    );
    expect(escCode).toBe(EXIT_GATE_BLOCK);
    expect((JSON.parse(memEsc.stdout()) as { error: { code: string } }).error.code).toBe(
      'GATE_ESCALATED',
    );
  });

  it('returns proper process exit codes (0, 3, 4) when invoked via built CLI binary', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'CLI Binary Stage Test' });
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);

    const cliBin = path.resolve(process.cwd(), 'dist/cli/index.js');

    // Fabricated quote -> exit 3
    const badDelta = sampleValidDelta('ch-001');
    badDelta.sceneDeltas[0]!.mutations[0]!.evidenceQuote = 'Non-existent quote';
    const badPath = path.join(bookRoot, 'bad.json');
    await writeJson(badPath, badDelta);

    let err3: { code?: number; stdout?: string } | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliBin,
        '--book',
        bookRoot,
        '--json',
        'stage',
        'submit',
        '--chapter',
        'ch-001',
        '--file',
        badPath,
      ]);
    } catch (err) {
      err3 = err as { code?: number; stdout?: string };
    }
    expect(err3?.code).toBe(EXIT_VALIDATION_ERROR);

    // Valid submit -> exit 0
    const goodPath = path.join(bookRoot, 'good.json');
    await writeJson(goodPath, sampleValidDelta('ch-001'));
    const submitRes = await execFileAsync(process.execPath, [
      cliBin,
      '--book',
      bookRoot,
      '--json',
      'stage',
      'submit',
      '--chapter',
      'ch-001',
      '--file',
      goodPath,
    ]);
    expect((JSON.parse(submitRes.stdout) as { staged: boolean }).staged).toBe(true);

    // Valid commit -> exit 0
    const commitRes = await execFileAsync(process.execPath, [
      cliBin,
      '--book',
      bookRoot,
      '--json',
      'stage',
      'commit',
      '--chapter',
      'ch-001',
    ]);
    expect((JSON.parse(commitRes.stdout) as { committed: boolean }).committed).toBe(true);

    // Second commit (staging already removed) -> exit 4
    let err4: { code?: number } | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliBin,
        '--book',
        bookRoot,
        '--json',
        'stage',
        'commit',
        '--chapter',
        'ch-001',
      ]);
    } catch (err) {
      err4 = err as { code?: number };
    }
    expect(err4?.code).toBe(EXIT_GATE_BLOCK);
  });
});
