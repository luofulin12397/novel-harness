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
  EXIT_CLI_ARG_ERROR,
  EXIT_GATE_BLOCK,
  EXIT_OK,
  EXIT_VALIDATION_ERROR,
  ForeshadowEventSchema,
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

async function setProfileWordBounds(
  bookRoot: string,
  minWords: number,
  maxWords: number,
): Promise<void> {
  const profilePath = path.join(bookRoot, WORKSPACE_PATHS.defaultProfile);
  const raw = await fs.readFile(profilePath, 'utf8');
  const updated = raw.replace(/targetWords:\s*\n\s*-\s*\d+\s*\n\s*-\s*\d+/, `targetWords:\n    - ${minWords}\n    - ${maxWords}`);
  await fs.writeFile(profilePath, updated, 'utf8');
}

async function writePassingCriticReport(
  bookRoot: string,
  chapterId: string,
  fileName = `critic-pass-${chapterId}.json`,
): Promise<string> {
  const reportPath = path.join(bookRoot, fileName);
  const passingReport: CriticReport = {
    chapterId,
    passed: true,
    deltaAuditPassed: true,
    critics: [
      { critic: 'consistency', passed: true, issues: [] },
      { critic: 'reader', passed: true, issues: [] },
    ],
  };
  await writeJson(reportPath, passingReport);
  return reportPath;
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

  it('rechecks custom pinned limits at commit and preserves the staged delta for retry', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Pinned limits' });
    await setProfileWordBounds(bookRoot, 10, 5000);
    const config = path.join(bookRoot, 'book.yaml');
    const yaml = await fs.readFile(config, 'utf8');
    expect(yaml).toContain('maxPinnedAxiomsChars: 1500');
    expect(yaml).toContain('maxStyleGuideChars: 1200');
    await fs.writeFile(config, yaml.replace('maxStyleGuideChars: 1200', 'maxStyleGuideChars: 1'));
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const deltaFilePath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaFilePath, sampleValidDelta());
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath });
    const staged = path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json');
    const hash = await sha256File(staged);
    const guide = path.join(bookRoot, 'style_guide.md');
    const args = ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'commit',
      '--chapter', 'ch-001', '--critic-report', await writePassingCriticReport(bookRoot, 'ch-001')];
    await fs.writeFile(guide, '🐋 ');
    const blocked = createMemoryIo();
    expect(await runCli(args, blocked.io)).toBe(EXIT_GATE_BLOCK);
    expect(JSON.parse(blocked.stdout()).error.details).toEqual([
      { paths: ['style_guide.md'], measured: 2, limit: 1, overage: 1 },
    ]);
    expect(await sha256File(staged)).toBe(hash);
    await fs.writeFile(guide, '🐋');
    expect(await runCli(args, createMemoryIo().io)).toBe(EXIT_OK);
    expect(await pathExists(staged)).toBe(false);
  });

  it('atomically commits Scene deltas, Read-Set, summaries, callbacks, foreshadowing, and materialized state when L1+L2 pass', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Commit Test' });
    await setProfileWordBounds(bookRoot, 10, 5000);
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);

    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    const criticReportPath = await writePassingCriticReport(bookRoot, 'ch-001');

    const result = await stageCommit({
      bookRoot,
      chapterId: 'ch-001',
      criticReportPath,
    });

    expect(result.committed).toBe(true);
    expect(result.committedScenes).toEqual(['sc-001']);
    expect(result.status).toBe('critic_passed');
    expect(result.staleImpacted).toEqual([]);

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

    // Summaries, callbacks & foreshadowing updated.
    const summaries = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.summaries), SummariesLedgerSchema);
    expect(summaries.chapters['ch-001']).toBe('Lin investigates Pier Nine and recovers a cracked bronze bell.');

    const callbacks = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.callbacks), CallbacksLedgerSchema);
    expect(callbacks.items).toHaveLength(1);
    expect(callbacks.items[0]?.id).toBe('cb-001');

    const fsEvents = await readJsonl(
      path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents),
      ForeshadowEventSchema,
    );
    expect(fsEvents.some((ev) => ev.foreshadowId === 'fs-001' && ev.op === 'plant')).toBe(true);

    // Gate updated and ready for human approval.
    const gates = await readJsonFile(path.join(bookRoot, WORKSPACE_PATHS.gates), GatesLedgerSchema);
    expect(gates.gates['ch-001']?.status).toBe('critic_passed');
    expect(gates.gates['ch-001']?.committedDeltaHash).toBe(result.committedDeltaHash);
  });

  it('rejects commit with exit code 4 when L1 lint fails or critic report is missing, leaving ledgers untouched', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'L1 + L2 Enforcement Test' });
    // Keep default mystery-mid targetWords [2500, 3500] so SAMPLE_PROSE fails L1 WORD_COUNT_TOO_LOW.
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    const passReportPath = await writePassingCriticReport(bookRoot, 'ch-001');

    // 1. Missing --critic-report on CLI -> exit code 2
    const memNoReport = createMemoryIo();
    const noReportCode = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'stage', 'commit', '--chapter', 'ch-001'],
      memNoReport.io,
    );
    expect(noReportCode).toBe(EXIT_CLI_ARG_ERROR);

    // 2. Empty criticReportPath in domain stageCommit -> exit code 4 (CRITIC_REPORT_REQUIRED)
    await expect(
      stageCommit({ bookRoot, chapterId: 'ch-001', criticReportPath: '' }),
    ).rejects.toMatchObject({
      code: 'CRITIC_REPORT_REQUIRED',
      exitCode: EXIT_GATE_BLOCK,
    });

    // 3. Valid critic report but L1 lint fails (WORD_COUNT_TOO_LOW) -> exit code 4 (L1_LINT_FAILED)
    const memLintFail = createMemoryIo();
    const lintFailCode = await runCli(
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
      memLintFail.io,
    );
    expect(lintFailCode).toBe(EXIT_GATE_BLOCK);
    const lintFailOut = JSON.parse(memLintFail.stdout()) as {
      ok: boolean;
      error: { code: string; details: { errors: Array<{ code: string }> } };
    };
    expect(lintFailOut.ok).toBe(false);
    expect(lintFailOut.error.code).toBe('L1_LINT_FAILED');
    expect(lintFailOut.error.details.errors.some((e) => e.code === 'WORD_COUNT_TOO_LOW')).toBe(true);

    // Ledgers remain untouched and staging file is still present.
    expect(await pathExists(path.join(bookRoot, WORKSPACE_PATHS.scenesStateDir, 'sc-001.json'))).toBe(false);
    expect(await pathExists(path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json'))).toBe(true);
  });

  it('rolls back all touched ledgers if a mid-commit I/O error occurs', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Rollback Test' });
    await setProfileWordBounds(bookRoot, 10, 5000);
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });
    const passReportPath = await writePassingCriticReport(bookRoot, 'ch-001');

    const summariesPath = path.join(bookRoot, WORKSPACE_PATHS.summaries);
    const callbacksPath = path.join(bookRoot, WORKSPACE_PATHS.callbacks);
    const foreshadowPath = path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    const gatesPath = path.join(bookRoot, WORKSPACE_PATHS.gates);
    const auditPath = path.join(bookRoot, WORKSPACE_PATHS.audit);
    const stagingPath = path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json');

    const beforeSummaries = await fs.readFile(summariesPath, 'utf8');
    const beforeCallbacks = await fs.readFile(callbacksPath, 'utf8');
    const beforeForeshadow = await fs.readFile(foreshadowPath, 'utf8');
    const beforeGates = await fs.readFile(gatesPath, 'utf8');
    const beforeAudit = await fs.readFile(auditPath, 'utf8');
    const beforeStaging = await fs.readFile(stagingPath, 'utf8');

    // Simulate a disk failure on the final staging unlink after all ledgers were written.
    const originalUnlink = fs.unlink.bind(fs);
    const unlinkSpy = vi.spyOn(fs, 'unlink').mockImplementationOnce(async () => {
      throw new Error('Simulated mid-commit I/O error');
    });
    unlinkSpy.mockImplementation(originalUnlink);

    try {
      await expect(
        stageCommit({ bookRoot, chapterId: 'ch-001', criticReportPath: passReportPath }),
      ).rejects.toThrow('Simulated mid-commit I/O error');
    } finally {
      unlinkSpy.mockRestore();
    }

    // All newly created scene/materialized files must be removed and all pre-existing ledgers restored verbatim.
    expect(await pathExists(path.join(bookRoot, WORKSPACE_PATHS.scenesStateDir, 'sc-001.json'))).toBe(false);
    expect(await pathExists(path.join(bookRoot, WORKSPACE_PATHS.materializedStateDir, 'latest.json'))).toBe(false);
    expect(await fs.readFile(summariesPath, 'utf8')).toBe(beforeSummaries);
    expect(await fs.readFile(callbacksPath, 'utf8')).toBe(beforeCallbacks);
    expect(await fs.readFile(foreshadowPath, 'utf8')).toBe(beforeForeshadow);
    expect(await fs.readFile(gatesPath, 'utf8')).toBe(beforeGates);
    expect(await fs.readFile(auditPath, 'utf8')).toBe(beforeAudit);
    expect(await fs.readFile(stagingPath, 'utf8')).toBe(beforeStaging);
  });

  it('rejects commit with exit code 4 on source hash drift, failing critic report, or escalated gate', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Commit Guards Test' });
    await setProfileWordBounds(bookRoot, 10, 5000);
    const chapterPath = await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const deltaPath = path.join(bookRoot, 'delta.json');
    await writeJson(deltaPath, sampleValidDelta('ch-001'));
    const passReportPath = await writePassingCriticReport(bookRoot, 'ch-001');

    // 1. No staging delta -> exit code 4
    const memMissing = createMemoryIo();
    const missingCode = await runCli(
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
      memEsc.io,
    );
    expect(escCode).toBe(EXIT_GATE_BLOCK);
    expect((JSON.parse(memEsc.stdout()) as { error: { code: string } }).error.code).toBe(
      'GATE_ESCALATED',
    );
  });

  it('returns proper process exit codes (0, 2, 3, 4) when invoked via built CLI binary', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'CLI Binary Stage Test' });
    await setProfileWordBounds(bookRoot, 10, 5000);
    await writeChapterProse(bookRoot, 'ch-001', SAMPLE_PROSE);
    const passReportPath = await writePassingCriticReport(bookRoot, 'ch-001');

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

    // Missing --critic-report -> exit 2
    let err2: { code?: number } | undefined;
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
      err2 = err as { code?: number };
    }
    expect(err2?.code).toBe(EXIT_CLI_ARG_ERROR);

    // Valid commit with --critic-report -> exit 0
    const commitRes = await execFileAsync(process.execPath, [
      cliBin,
      '--book',
      bookRoot,
      '--json',
      'stage',
      'commit',
      '--chapter',
      'ch-001',
      '--critic-report',
      passReportPath,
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
        '--critic-report',
        passReportPath,
      ]);
    } catch (err) {
      err4 = err as { code?: number };
    }
    expect(err4?.code).toBe(EXIT_GATE_BLOCK);
  });
});
