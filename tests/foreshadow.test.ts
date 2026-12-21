import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuditEntrySchema,
  CallbacksLedgerSchema,
  EXIT_CLI_ARG_ERROR,
  EXIT_GATE_BLOCK,
  EXIT_OK,
  EXIT_VALIDATION_ERROR,
  ForeshadowEventSchema,
  WORKSPACE_PATHS,
  initBookWorkspace,
  listForeshadowing,
  pathExists,
  readJsonFile,
  readJsonl,
  replayForeshadowing,
  runCli,
  serializeMarkdownWithFrontmatter,
  stageCommit,
  stageSubmit,
  type CliIo,
  type CriticReport,
  type ForeshadowEvent,
  type StateDelta,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-foreshadow-'): Promise<string> {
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

async function writeChapter(bookRoot: string, chapterId: string, body: string): Promise<string> {
  const relPath = path.posix.join(WORKSPACE_PATHS.chaptersDir, `${chapterId}.md`);
  const fullPath = path.join(bookRoot, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(
    fullPath,
    serializeMarkdownWithFrontmatter({ id: chapterId, title: `Chapter ${chapterId}` }, body),
    'utf8',
  );
  return fullPath;
}

async function ensureTestWordBounds(bookRoot: string): Promise<void> {
  const profilePath = path.join(bookRoot, WORKSPACE_PATHS.defaultProfile);
  const raw = await fs.readFile(profilePath, 'utf8');
  const updated = raw.replace(
    /targetWords:\s*\n\s*-\s*\d+\s*\n\s*-\s*\d+/,
    'targetWords:\n    - 1\n    - 5000',
  );
  if (updated !== raw) {
    await fs.writeFile(profilePath, updated, 'utf8');
  }
}

async function writePassingCriticReport(bookRoot: string, chapterId: string): Promise<string> {
  const reportPath = path.join(bookRoot, `${chapterId}.critic-pass.json`);
  const report: CriticReport = {
    chapterId,
    passed: true,
    deltaAuditPassed: true,
    critics: [
      { critic: 'consistency', passed: true, issues: [] },
      { critic: 'reader', passed: true, issues: [] },
    ],
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return reportPath;
}

async function commitChapterDelta(
  bookRoot: string,
  chapterId: string,
  prose: string,
  delta: StateDelta,
): Promise<void> {
  await ensureTestWordBounds(bookRoot);
  await writeChapter(bookRoot, chapterId, prose);
  const deltaPath = path.join(bookRoot, `${chapterId}.delta.input.json`);
  await fs.writeFile(deltaPath, `${JSON.stringify(delta, null, 2)}\n`, 'utf8');
  await stageSubmit({ bookRoot, chapterId, deltaFilePath: deltaPath });
  const criticReportPath = await writePassingCriticReport(bookRoot, chapterId);
  await stageCommit({ bookRoot, chapterId, criticReportPath });
}

function st(day: number, slot = 1, era = 'era1') {
  const d = String(day).padStart(3, '0');
  const s = String(slot).padStart(2, '0');
  return { era, day, slot, orderKey: `${era}:d${d}:s${s}` };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Event-sourced Foreshadowing & Callback ledger', () => {
  it('replays historical asOf(chapterId) views without future leaks or vanished paid-off setups', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Temporal Replay Book' });

    // ch-001 plants fs-001 (anchored to ev-004)
    await commitChapterDelta(bookRoot, 'ch-001', 'A cracked bronze bell hung over the pier.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-001',
          op: 'plant',
          storyTime: st(1),
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { partId: 'part-01', eventId: 'ev-004' },
          description: 'Cracked bronze bell over the pier',
          evidenceQuote: 'A cracked bronze bell hung over the pier.',
        },
      ],
      callbackAdds: [],
      summary: 'Bell setup',
      sourceHashes: {},
    });

    // ch-002 plants fs-002 (prose-discovered -> unscheduled)
    await commitChapterDelta(bookRoot, 'ch-002', 'A stray black key rested on the ledger.', {
      chapterId: 'ch-002',
      sceneDeltas: [{ sceneId: 'sc-002', storyTime: st(2), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-002',
          op: 'plant',
          storyTime: st(2),
          origin: 'prose',
          revealMode: 'forward',
          description: 'Stray black key on the ledger',
          evidenceQuote: 'A stray black key rested on the ledger.',
        },
      ],
      callbackAdds: [],
      summary: 'Key discovery',
      sourceHashes: {},
    });

    // ch-003 advances fs-001
    await commitChapterDelta(bookRoot, 'ch-003', 'The bronze bell chimed once in the fog.', {
      chapterId: 'ch-003',
      sceneDeltas: [{ sceneId: 'sc-003', storyTime: st(3), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-001',
          op: 'advance',
          storyTime: st(3),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Bell chimes in the fog',
          evidenceQuote: 'The bronze bell chimed once in the fog.',
        },
      ],
      callbackAdds: [],
      summary: 'Bell chime',
      sourceHashes: {},
    });

    // ch-004 pays off fs-001
    await commitChapterDelta(bookRoot, 'ch-004', 'Inside the bronze bell was the hidden seal.', {
      chapterId: 'ch-004',
      sceneDeltas: [{ sceneId: 'sc-004', storyTime: st(4), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-001',
          op: 'pay_off',
          storyTime: st(4),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Hidden seal found inside the bronze bell',
          evidenceQuote: 'Inside the bronze bell was the hidden seal.',
        },
      ],
      callbackAdds: [],
      summary: 'Bell payoff',
      sourceHashes: {},
    });

    // ch-005 plants future fs-003
    await commitChapterDelta(bookRoot, 'ch-005', 'A silver compass pointed north-west.', {
      chapterId: 'ch-005',
      sceneDeltas: [{ sceneId: 'sc-005', storyTime: st(5), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-003',
          op: 'plant',
          storyTime: st(5),
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-009' },
          description: 'Silver compass pointing north-west',
          evidenceQuote: 'A silver compass pointed north-west.',
        },
      ],
      callbackAdds: [],
      summary: 'Compass setup',
      sourceHashes: {},
    });

    // Query via CLI: `novel foreshadow list --as-of ch-003 --json`
    const asOf3Io = createMemoryIo();
    const asOf3Code = await runCli(
      ['node', 'novel', '--book', bookRoot, '--json', 'foreshadow', 'list', '--as-of', 'ch-003'],
      asOf3Io.io,
    );
    expect(asOf3Code).toBe(EXIT_OK);

    const asOf3 = JSON.parse(asOf3Io.stdout()) as {
      asOf: string;
      items: Array<{ foreshadowId: string; status: string; isActive: boolean }>;
      counts: { total: number; active: number; unscheduled: number; paidOff: number };
    };
    expect(asOf3.asOf).toBe('ch-003');
    // fs-001 must still be active ('advanced'), NOT omitted or 'paid_off' (paid off in ch-004)
    // fs-002 is 'unscheduled'
    // fs-003 (planted in ch-005) MUST NOT leak!
    expect(asOf3.items.map((i) => ({ id: i.foreshadowId, status: i.status, active: i.isActive }))).toEqual([
      { id: 'fs-001', status: 'advanced', active: true },
      { id: 'fs-002', status: 'unscheduled', active: true },
    ]);
    expect(asOf3.counts.paidOff).toBe(0);
    expect(asOf3.counts.active).toBe(2);

    // Now rewrite ch-002 AFTER ch-005 was committed (replacing fs-002 with fs-002b)
    await commitChapterDelta(bookRoot, 'ch-002', 'A red wax stamp lay beside the inkwell.', {
      chapterId: 'ch-002',
      sceneDeltas: [{ sceneId: 'sc-002', storyTime: st(2), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-002b',
          op: 'plant',
          storyTime: st(2),
          origin: 'prose',
          revealMode: 'forward',
          description: 'Red wax stamp beside the inkwell',
          evidenceQuote: 'A red wax stamp lay beside the inkwell.',
        },
      ],
      callbackAdds: [],
      summary: 'Rewritten ch-002',
      sourceHashes: {},
    });

    // Re-query asOf('ch-003'): reflects rewritten ch-002, still no fs-003 leak, still fs-001 active!
    const asOf3AfterRewrite = await listForeshadowing({ bookRoot, asOfChapterId: 'ch-003' });
    expect(
      asOf3AfterRewrite.items.map((i) => ({ id: i.foreshadowId, status: i.status })),
    ).toEqual([
      { id: 'fs-001', status: 'advanced' },
      { id: 'fs-002b', status: 'unscheduled' },
    ]);

    // Full current view includes ch-004 payoff and ch-005 setup
    const current = await listForeshadowing({ bookRoot });
    expect(current.items.map((i) => ({ id: i.foreshadowId, status: i.status }))).toEqual([
      { id: 'fs-001', status: 'paid_off' },
      { id: 'fs-002b', status: 'unscheduled' },
      { id: 'fs-003', status: 'planted' },
    ]);
  });

  it('handles prose-discovered unscheduled setups, scheduling to Part/Event, demotion to Callback, and status sync', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Unscheduled Workflow Book' });

    await commitChapterDelta(
      bookRoot,
      'ch-001',
      'Lin pocketed the silver locket. The harbor foghorn groaned twice.',
      {
        chapterId: 'ch-001',
        sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
        foreshadowOps: [
          {
            foreshadowId: 'fs-locket',
            op: 'plant',
            storyTime: st(1),
            origin: 'prose',
            revealMode: 'forward',
            description: 'Silver locket pocketed on the dock',
            evidenceQuote: 'Lin pocketed the silver locket.',
          },
          {
            foreshadowId: 'fs-foghorn',
            op: 'plant',
            storyTime: st(1),
            origin: 'prose',
            revealMode: 'forward',
            description: 'Harbor foghorn double groan',
            evidenceQuote: 'The harbor foghorn groaned twice.',
          },
        ],
        callbackAdds: [],
        summary: 'Two prose discoveries',
        sourceHashes: {},
      },
    );

    // Both appear as unscheduled in `novel status`
    const status1Io = createMemoryIo();
    expect(
      await runCli(['node', 'novel', '--book', bookRoot, '--json', 'status'], status1Io.io),
    ).toBe(EXIT_OK);
    const status1 = JSON.parse(status1Io.stdout()) as {
      unscheduledForeshadow: Array<{ foreshadowId: string; chapterId: string }>;
    };
    expect(status1.unscheduledForeshadow.map((u) => u.foreshadowId).sort()).toEqual([
      'fs-foghorn',
      'fs-locket',
    ]);

    // Schedule fs-locket to part-02 / ev-008
    const schedIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'foreshadow',
          'schedule',
          '--id',
          'fs-locket',
          '--part',
          'part-02',
          '--event',
          'ev-008',
        ],
        schedIo.io,
      ),
    ).toBe(EXIT_OK);
    const schedJson = JSON.parse(schedIo.stdout()) as {
      updated: {
        foreshadowId: string;
        status: string;
        targetAnchor: { partId?: string; eventId?: string };
      };
    };
    expect(schedJson.updated.status).toBe('planted');
    expect(schedJson.updated.targetAnchor).toEqual({ partId: 'part-02', eventId: 'ev-008' });

    // Demote fs-foghorn to a lightweight Callback
    const demoteIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'foreshadow',
          'demote',
          '--id',
          'fs-foghorn',
          '--motif',
          'harbor-sound',
        ],
        demoteIo.io,
      ),
    ).toBe(EXIT_OK);
    const demoteJson = JSON.parse(demoteIo.stdout()) as {
      updated: { foreshadowId: string; status: string };
      callback: { id: string; chapterId: string; motif?: string; description: string };
    };
    expect(demoteJson.updated.status).toBe('demoted');
    expect(demoteJson.callback.id).toBe('cb:fs-foghorn');
    expect(demoteJson.callback.motif).toBe('harbor-sound');

    // Verify `.novel/callbacks.json` contains the demoted Callback
    const callbacks = await readJsonFile(
      path.join(bookRoot, WORKSPACE_PATHS.callbacks),
      CallbacksLedgerSchema,
    );
    expect(callbacks.items).toHaveLength(1);
    expect(callbacks.items[0]?.id).toBe('cb:fs-foghorn');
    expect(callbacks.items[0]?.chapterId).toBe('ch-001');

    // Verify `novel status` now reports zero unscheduledForeshadow
    const status2Io = createMemoryIo();
    expect(
      await runCli(['node', 'novel', '--book', bookRoot, '--json', 'status'], status2Io.io),
    ).toBe(EXIT_OK);
    const status2 = JSON.parse(status2Io.stdout()) as { unscheduledForeshadow: unknown[] };
    expect(status2.unscheduledForeshadow).toEqual([]);

    // Verify audit log entries exist
    const audit = await readJsonl(path.join(bookRoot, WORKSPACE_PATHS.audit), AuditEntrySchema);
    expect(audit.some((a) => a.action === 'foreshadow.schedule' && a.target === 'fs-locket')).toBe(
      true,
    );
    expect(audit.some((a) => a.action === 'foreshadow.demote' && a.target === 'fs-foghorn')).toBe(
      true,
    );
  });

  it('supports reverse_reveal (payoff presented before retroactive setup explanation)', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Reverse Reveal Book' });

    // ch-001 presents the mystery/payoff first with revealMode: 'reverse_reveal'
    await commitChapterDelta(bookRoot, 'ch-001', 'The watchman wept before the empty vault.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(10), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-rev-1',
          op: 'pay_off',
          storyTime: st(10),
          origin: 'outline',
          revealMode: 'reverse_reveal',
          targetAnchor: { eventId: 'ev-005' },
          description: 'Watchman weeping before the empty vault',
          evidenceQuote: 'The watchman wept before the empty vault.',
        },
      ],
      callbackAdds: [],
      summary: 'Reverse reveal opening',
      sourceHashes: {},
    });

    const afterCh1 = await listForeshadowing({ bookRoot });
    expect(afterCh1.items).toHaveLength(1);
    expect(afterCh1.items[0]?.status).toBe('reverse_revealed');
    expect(afterCh1.items[0]?.isActive).toBe(true);
    expect(afterCh1.items[0]?.paidOffInChapter).toBe('ch-001');

    // ch-004 flashback reveals the setup explanation via `plant`
    await commitChapterDelta(
      bookRoot,
      'ch-004',
      'Three nights earlier, the watchman swapped the ledger himself.',
      {
        chapterId: 'ch-004',
        sceneDeltas: [{ sceneId: 'sc-004', storyTime: st(7), mutations: [], readSet: [] }],
        foreshadowOps: [
          {
            foreshadowId: 'fs-rev-1',
            op: 'plant',
            storyTime: st(7),
            origin: 'outline',
            revealMode: 'reverse_reveal',
            description: 'Flashback reveals watchman swapped the ledger',
            evidenceQuote: 'Three nights earlier, the watchman swapped the ledger himself.',
          },
        ],
        callbackAdds: [],
        summary: 'Flashback explanation',
        sourceHashes: {},
      },
    );

    // asOf('ch-002') still shows reverse_revealed; full view shows paid_off
    const asOf2 = await listForeshadowing({ bookRoot, asOfChapterId: 'ch-002' });
    expect(asOf2.items[0]?.status).toBe('reverse_revealed');

    const finalView = await listForeshadowing({ bookRoot });
    expect(finalView.items[0]?.status).toBe('paid_off');
    expect(finalView.items[0]?.plantedInChapter).toBe('ch-004');
    expect(finalView.items[0]?.paidOffInChapter).toBe('ch-001');
  });

  it('marks downstream pay_off as orphaned when upstream planting Chapter is rewritten without that setup', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Orphan Detection Book' });

    // ch-001 plants fs-bell
    await commitChapterDelta(bookRoot, 'ch-001', 'A cracked bronze bell swung in the wind.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-bell',
          op: 'plant',
          storyTime: st(1),
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-003' },
          description: 'Cracked bronze bell',
          evidenceQuote: 'A cracked bronze bell swung in the wind.',
        },
      ],
      callbackAdds: [],
      summary: 'Plant bell',
      sourceHashes: {},
    });

    // ch-003 pays off fs-bell
    await commitChapterDelta(bookRoot, 'ch-003', 'Lin shattered the cracked bronze bell.', {
      chapterId: 'ch-003',
      sceneDeltas: [{ sceneId: 'sc-003', storyTime: st(3), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-bell',
          op: 'pay_off',
          storyTime: st(3),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Bell shattered to reveal cipher',
          evidenceQuote: 'Lin shattered the cracked bronze bell.',
        },
      ],
      callbackAdds: [],
      summary: 'Payoff bell',
      sourceHashes: {},
    });

    expect((await listForeshadowing({ bookRoot })).items[0]?.status).toBe('paid_off');

    // Rewrite ch-001 WITHOUT planting fs-bell
    await commitChapterDelta(bookRoot, 'ch-001', 'Rain fell steadily over the quiet harbor.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [],
      callbackAdds: [],
      summary: 'Rewritten ch-001 without bell',
      sourceHashes: {},
    });

    // Verify append-only log preserved earlier events and appended `retract`
    const rawEvents = await readJsonl(
      path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents),
      ForeshadowEventSchema,
    );
    expect(rawEvents.map((e) => e.op)).toEqual(['plant', 'pay_off', 'retract']);
    expect(rawEvents[2]?.retractedOp).toBe('plant');

    // Replaying log marks fs-bell as orphaned
    const orphanedView = await listForeshadowing({ bookRoot });
    expect(orphanedView.counts.orphaned).toBe(1);
    expect(orphanedView.items[0]?.status).toBe('orphaned');
    expect(orphanedView.items[0]?.orphanedReason).toContain('ch-001');
    expect(orphanedView.items[0]?.orphanedReason).toContain('ch-003');

    // Re-planting fs-bell in ch-001 heals the orphan back to paid_off
    await commitChapterDelta(bookRoot, 'ch-001', 'A cracked bronze bell swung in the storm.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-bell',
          op: 'plant',
          storyTime: st(1),
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-003' },
          description: 'Cracked bronze bell restored',
          evidenceQuote: 'A cracked bronze bell swung in the storm.',
        },
      ],
      callbackAdds: [],
      summary: 'Restored bell',
      sourceHashes: {},
    });

    const healedView = await listForeshadowing({ bookRoot });
    expect(healedView.counts.orphaned).toBe(0);
    expect(healedView.items[0]?.status).toBe('paid_off');
  });

  it('rejects illegal Foreshadowing state transitions with exit code 3 and zero ledger side effects', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Illegal Transitions Book' });

    // 1. Forward pay_off without prior plant -> exit code 3, no scene committed!
    await writeChapter(bookRoot, 'ch-001', 'The secret key unlocked the door.');
    const badDeltaPath = path.join(bookRoot, 'bad-payoff.json');
    const badDelta: StateDelta = {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-ghost',
          op: 'pay_off',
          storyTime: st(1),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Unplanted payoff',
          evidenceQuote: 'The secret key unlocked the door.',
        },
      ],
      callbackAdds: [],
      summary: 'Bad payoff',
      sourceHashes: {},
    };
    await ensureTestWordBounds(bookRoot);
    await fs.writeFile(badDeltaPath, `${JSON.stringify(badDelta, null, 2)}\n`, 'utf8');
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: badDeltaPath });
    const badCriticPath = await writePassingCriticReport(bookRoot, 'ch-001');

    // L1 lint rejects illegal transition with exit code 3; stage commit blocks with exit code 4 (L1_LINT_FAILED)
    const badLintIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'lint', '--chapter', 'ch-001'],
        badLintIo.io,
      ),
    ).toBe(EXIT_VALIDATION_ERROR);
    const badLintJson = JSON.parse(badLintIo.stdout()) as {
      ok: boolean;
      errors: Array<{ code: string }>;
    };
    expect(badLintJson.ok).toBe(false);
    expect(badLintJson.errors.some((e) => e.code === 'ILLEGAL_FORESHADOW_TRANSITION')).toBe(true);

    const badCommitIo = createMemoryIo();
    const badCommitCode = await runCli(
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
        badCriticPath,
      ],
      badCommitIo.io,
    );
    expect(badCommitCode).toBe(EXIT_GATE_BLOCK);
    const badCommitJson = JSON.parse(badCommitIo.stdout()) as {
      ok: boolean;
      error: { code: string; exitCode: number; details: { errors: Array<{ code: string }> } };
    };
    expect(badCommitJson.ok).toBe(false);
    expect(badCommitJson.error.code).toBe('L1_LINT_FAILED');
    expect(badCommitJson.error.exitCode).toBe(EXIT_GATE_BLOCK);
    expect(
      badCommitJson.error.details.errors.some((e) => e.code === 'ILLEGAL_FORESHADOW_TRANSITION'),
    ).toBe(true);

    // Zero side effects: scene file was NOT written and events.jsonl is still empty
    expect(
      await pathExists(path.join(bookRoot, WORKSPACE_PATHS.scenesStateDir, 'sc-001.json')),
    ).toBe(false);
    expect(
      await readJsonl(path.join(bookRoot, WORKSPACE_PATHS.foreshadowEvents), ForeshadowEventSchema),
    ).toEqual([]);

    // 2. Plant and pay off legitimately, then try illegal schedule & demote on paid_off -> exit code 3
    await commitChapterDelta(bookRoot, 'ch-001', 'The bell rang.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-1',
          op: 'plant',
          storyTime: st(1),
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-002' },
          description: 'Bell',
          evidenceQuote: 'The bell rang.',
        },
      ],
      callbackAdds: [],
      summary: 'Plant',
      sourceHashes: {},
    });

    await commitChapterDelta(bookRoot, 'ch-002', 'The bell broke.', {
      chapterId: 'ch-002',
      sceneDeltas: [{ sceneId: 'sc-002', storyTime: st(2), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-1',
          op: 'pay_off',
          storyTime: st(2),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Bell resolved',
          evidenceQuote: 'The bell broke.',
        },
      ],
      callbackAdds: [],
      summary: 'Payoff',
      sourceHashes: {},
    });

    const illegalSchedIo = createMemoryIo();
    expect(
      await runCli(
        [
          'node',
          'novel',
          '--book',
          bookRoot,
          '--json',
          'foreshadow',
          'schedule',
          '--id',
          'fs-1',
          '--event',
          'ev-009',
        ],
        illegalSchedIo.io,
      ),
    ).toBe(EXIT_VALIDATION_ERROR);

    const illegalDemoteIo = createMemoryIo();
    expect(
      await runCli(
        ['node', 'novel', '--book', bookRoot, '--json', 'foreshadow', 'demote', '--id', 'fs-1'],
        illegalDemoteIo.io,
      ),
    ).toBe(EXIT_VALIDATION_ERROR);

    // 3. Direct pure state machine check for double-plant from a different chapter
    const doublePlantEvents: ForeshadowEvent[] = [
      {
        seq: 1,
        foreshadowId: 'fs-dup',
        op: 'plant',
        chapterId: 'ch-001',
        storyTime: st(1),
        origin: 'outline',
        revealMode: 'forward',
        targetAnchor: { eventId: 'ev-005' },
        description: 'First plant',
      },
      {
        seq: 2,
        foreshadowId: 'fs-dup',
        op: 'plant',
        chapterId: 'ch-002',
        storyTime: st(2),
        origin: 'outline',
        revealMode: 'forward',
        targetAnchor: { eventId: 'ev-005' },
        description: 'Duplicate plant in another chapter',
      },
    ];
    expect(() => replayForeshadowing(doublePlantEvents, { strict: true })).toThrow(
      /Illegal Foreshadowing transition/,
    );
  });

  it('maintains anchor stability and accurate asOf replay under M:N Chapter splits', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'Chapter Split Stability Book' });

    // Plant anchored to Part/Event IDs (never integer chapter numbers)
    await commitChapterDelta(bookRoot, 'ch-001', 'A wax-sealed map was hidden in the hull.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-map',
          op: 'plant',
          storyTime: st(1),
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { partId: 'part-01', eventId: 'ev-003' },
          description: 'Wax-sealed map hidden in the hull',
          evidenceQuote: 'A wax-sealed map was hidden in the hull.',
        },
      ],
      callbackAdds: [],
      summary: 'Map planted',
      sourceHashes: {},
    });

    // Event ev-003 is split across ch-003a (advance) and ch-003b (pay_off)
    await commitChapterDelta(bookRoot, 'ch-003a', 'Lin pried open the floorboards to glimpse the map.', {
      chapterId: 'ch-003a',
      sceneDeltas: [{ sceneId: 'sc-003a', storyTime: st(3, 1), eventId: 'ev-003', mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-map',
          op: 'advance',
          storyTime: st(3, 1),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Lin glimpses the map under floorboards',
          evidenceQuote: 'Lin pried open the floorboards to glimpse the map.',
        },
      ],
      callbackAdds: [],
      summary: 'Split chapter part A',
      sourceHashes: {},
    });

    await commitChapterDelta(bookRoot, 'ch-003b', 'Unrolling the map revealed the smuggler route.', {
      chapterId: 'ch-003b',
      sceneDeltas: [{ sceneId: 'sc-003b', storyTime: st(3, 2), eventId: 'ev-003', mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-map',
          op: 'pay_off',
          storyTime: st(3, 2),
          origin: 'outline',
          revealMode: 'forward',
          description: 'Map reveals smuggler route',
          evidenceQuote: 'Unrolling the map revealed the smuggler route.',
        },
      ],
      callbackAdds: [],
      summary: 'Split chapter part B',
      sourceHashes: {},
    });

    const asOf3a = await listForeshadowing({ bookRoot, asOfChapterId: 'ch-003a' });
    expect(asOf3a.items[0]?.status).toBe('advanced');
    expect(asOf3a.items[0]?.targetAnchor).toEqual({ partId: 'part-01', eventId: 'ev-003' });

    const asOf3b = await listForeshadowing({ bookRoot, asOfChapterId: 'ch-003b' });
    expect(asOf3b.items[0]?.status).toBe('paid_off');
    expect(asOf3b.items[0]?.targetAnchor).toEqual({ partId: 'part-01', eventId: 'ev-003' });
    expect(asOf3b.items[0]?.paidOffInChapter).toBe('ch-003b');
  });

  it('returns proper process exit codes (0, 2, 3) when invoked via built CLI binary', async () => {
    const bookRoot = await makeTempDir();
    await initBookWorkspace({ bookRoot, title: 'CLI Binary Foreshadow Test' });

    await commitChapterDelta(bookRoot, 'ch-001', 'A silver coin rolled under the table.', {
      chapterId: 'ch-001',
      sceneDeltas: [{ sceneId: 'sc-001', storyTime: st(1), mutations: [], readSet: [] }],
      foreshadowOps: [
        {
          foreshadowId: 'fs-coin',
          op: 'plant',
          storyTime: st(1),
          origin: 'prose',
          revealMode: 'forward',
          description: 'Silver coin under the table',
          evidenceQuote: 'A silver coin rolled under the table.',
        },
      ],
      callbackAdds: [],
      summary: 'Coin setup',
      sourceHashes: {},
    });

    const cliBin = path.resolve(process.cwd(), 'dist/cli/index.js');

    // 1. Missing --part / --event on schedule -> exit code 2
    let err2: { code?: number } | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliBin,
        '--book',
        bookRoot,
        '--json',
        'foreshadow',
        'schedule',
        '--id',
        'fs-coin',
      ]);
    } catch (err) {
      err2 = err as { code?: number };
    }
    expect(err2?.code).toBe(EXIT_CLI_ARG_ERROR);

    // 2. Valid schedule -> exit code 0
    const schedRes = await execFileAsync(process.execPath, [
      cliBin,
      '--book',
      bookRoot,
      '--json',
      'foreshadow',
      'schedule',
      '--id',
      'fs-coin',
      '--event',
      'ev-005',
    ]);
    expect(
      (JSON.parse(schedRes.stdout) as { updated: { status: string } }).updated.status,
    ).toBe('planted');

    // 3. Valid demote -> exit code 0
    const demoteRes = await execFileAsync(process.execPath, [
      cliBin,
      '--book',
      bookRoot,
      '--json',
      'foreshadow',
      'demote',
      '--id',
      'fs-coin',
    ]);
    expect(
      (JSON.parse(demoteRes.stdout) as { updated: { status: string } }).updated.status,
    ).toBe('demoted');

    // 4. Second demote on already demoted thread -> exit code 3
    let err3: { code?: number } | undefined;
    try {
      await execFileAsync(process.execPath, [
        cliBin,
        '--book',
        bookRoot,
        '--json',
        'foreshadow',
        'demote',
        '--id',
        'fs-coin',
      ]);
    } catch (err) {
      err3 = err as { code?: number };
    }
    expect(err3?.code).toBe(EXIT_VALIDATION_ERROR);
  });
});
