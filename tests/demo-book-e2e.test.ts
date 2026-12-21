import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'dist', 'cli', 'index.js');
const DEMO_BOOK_SRC = path.join(REPO_ROOT, 'examples', 'demo-book');

interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  json: unknown;
}

async function runNovelCli(args: string[]): Promise<CliRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_ENTRY, ...args], {
      cwd: REPO_ROOT,
      env: process.env,
    });
    return {
      exitCode: 0,
      stdout,
      stderr,
      json: stdout.trim().length > 0 ? JSON.parse(stdout) : undefined,
    };
  } catch (err: unknown) {
    const execErr = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    const stdout = execErr.stdout ?? '';
    const stderr = execErr.stderr ?? '';
    let parsed: unknown;
    try {
      if (stdout.trim().length > 0) {
        parsed = JSON.parse(stdout);
      }
    } catch {
      parsed = undefined;
    }
    return {
      exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
      stdout,
      stderr,
      json: parsed,
    };
  }
}

const tempDirs: string[] = [];

async function copyDemoBookToTempDir(): Promise<{ workDir: string; bookDir: string; scratchDir: string }> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'novel-demo-e2e-'));
  tempDirs.push(workDir);
  const bookDir = path.join(workDir, 'demo-book');
  const scratchDir = path.join(workDir, 'artifacts');
  await fs.cp(DEMO_BOOK_SRC, bookDir, { recursive: true });
  await fs.mkdir(scratchDir, { recursive: true });
  return { workDir, bookDir, scratchDir };
}

async function writeJson(filePath: string, data: unknown): Promise<string> {
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return filePath;
}

function makePassingCriticReport(chapterId: string) {
  return {
    chapterId,
    passed: true,
    deltaAuditPassed: true,
    critics: [
      {
        critic: 'consistency-critic',
        passed: true,
        summary: `Verified Canon, Story Time, and Staging StateDelta for ${chapterId}.`,
        issues: [],
      },
      {
        critic: 'reader-critic',
        passed: true,
        summary: `Pacing, voice, and closing hook verified for ${chapterId}.`,
        issues: [],
      },
    ],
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

describe('Demo Book End-to-End CLI Verification (examples/demo-book)', () => {
  it(
    'executes the full 4-chapter CLI lifecycle, foreshadowing triage, dirty detection, and targeted Read-Set stale propagation',
    async () => {
      const { bookDir, scratchDir } = await copyDemoBookToTempDir();

      // 1. Verify initial workspace status & 4-level outline validation
      const initialStatus = await runNovelCli(['status', '--book', bookDir, '--json']);
      expect(initialStatus.exitCode).toBe(0);
      const statusData = initialStatus.json as {
        bookId: string;
        dirty: unknown[];
        stale: unknown[];
        gates: Record<string, { status: string }>;
      };
      expect(statusData.bookId).toBe('the-brass-bell-of-pier-nine');
      expect(statusData.dirty).toEqual([]);
      expect(statusData.stale).toEqual([]);
      expect(statusData.gates['book']?.status).toBe('draft');

      const outlineValidation = await runNovelCli([
        'outline',
        'validate',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(outlineValidation.exitCode).toBe(0);
      expect(outlineValidation.json).toMatchObject({
        ok: true,
        counts: {
          books: 1,
          parts: 1,
          events: 3,
          chapters: 4,
          scenes: 4,
        },
        errors: [],
      });

      // 2. Approve Book, Part, and Event outline Gates
      for (const target of ['book', 'part-01', 'ev-001', 'ev-002', 'ev-003']) {
        const res = await runNovelCli([
          'gate',
          'approve',
          '--target',
          target,
          '--note',
          `Approved ${target} outline`,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(res.exitCode).toBe(0);
        expect(res.json).toMatchObject({ target, status: 'approved' });
      }

      // Define Archivist State Deltas for all 4 chapters (verbatim evidenceQuotes from examples/demo-book/chapters/)
      const chapterDeltas: Record<string, unknown> = {
        'ch-001': {
          chapterId: 'ch-001',
          sceneDeltas: [
            {
              sceneId: 'sc-001',
              storyTime: { era: 'era2', day: 1, slot: 1, orderKey: 'era2:d01:s01' },
              pov: 'char:lin',
              eventId: 'ev-001',
              mutations: [
                {
                  type: 'character.location',
                  characterId: 'char:lin',
                  location: 'loc:pier-nine',
                  evidenceQuote:
                    'Lin Shen stepped beneath the rusted Harbor Guild chains onto Pier Nine.',
                },
                {
                  type: 'character.possession.add',
                  characterId: 'char:lin',
                  itemId: 'item:brass-bell',
                  evidenceQuote:
                    'Lin Shen pocketed the Cracked Brass Bell and braced himself against the wet wind.',
                },
              ],
              readSet: [],
            },
          ],
          foreshadowOps: [
            {
              foreshadowId: 'fs-001',
              op: 'plant',
              storyTime: { era: 'era2', day: 1, slot: 1, orderKey: 'era2:d01:s01' },
              origin: 'outline',
              revealMode: 'forward',
              targetAnchor: { eventId: 'ev-002' },
              description: 'Paper rustling inside the hollow clapper of the Cracked Brass Bell',
              evidenceQuote:
                'A folded scrap of paper rasped softly behind the brass tongue, far too deliberate to be harbor grit.',
            },
          ],
          callbackAdds: [],
          summary:
            'Lin Shen investigates condemned Pier Nine and recovers the Cracked Brass Bell from Old Mao.',
        },
        'ch-002': {
          chapterId: 'ch-002',
          sceneDeltas: [
            {
              sceneId: 'sc-002',
              storyTime: { era: 'era2', day: 1, slot: 2, orderKey: 'era2:d01:s02' },
              pov: 'char:lin',
              eventId: 'ev-002',
              mutations: [
                {
                  type: 'character.location',
                  characterId: 'char:lin',
                  location: 'loc:ledger-vault',
                  evidenceQuote:
                    'Lin Shen descended the damp granite steps to the Harbor Ledger Vault.',
                },
                {
                  type: 'character.possession.add',
                  characterId: 'char:lin',
                  itemId: 'item:silver-token',
                  evidenceQuote:
                    "Su Wan pressed the Guild Token into Lin Shen's palm so he could pass the inner watchmen after hours.",
                },
              ],
              readSet: [
                {
                  kind: 'item',
                  entityId: 'item:brass-bell',
                  field: 'holder',
                  expectedValue: 'char:lin',
                  evidenceQuote:
                    'Lin set the Cracked Brass Bell on the slate ledge so she could see the hairline fracture along its rim.',
                },
              ],
            },
          ],
          foreshadowOps: [
            {
              foreshadowId: 'fs-002',
              op: 'plant',
              storyTime: { era: 'era2', day: 1, slot: 2, orderKey: 'era2:d01:s02' },
              origin: 'prose',
              revealMode: 'forward',
              description: 'Salt-stained cipher ring worn by the departing vault clerk',
              evidenceQuote:
                "Lantern light glinted off a salt-stained cipher ring twisted around the clerk's left thumb",
            },
          ],
          callbackAdds: [],
          summary:
            'Lin Shen bargains with Su Wan outside the Harbor Ledger Vault, receives the Silver Dock Token, and spots a clerk wearing a salt-stained cipher ring.',
        },
        'ch-003': {
          chapterId: 'ch-003',
          sceneDeltas: [
            {
              sceneId: 'sc-003',
              storyTime: { era: 'era1', day: 12, slot: 3, orderKey: 'era1:d12:s03' },
              pov: 'char:lin',
              eventId: 'ev-003',
              mutations: [
                {
                  type: 'character.location',
                  characterId: 'char:lin',
                  location: 'loc:pier-nine',
                  evidenceQuote:
                    'Young tallyman Lin Shen walked the bustling wharf at Pier Nine with his clipboard tucked under one arm',
                },
                {
                  type: 'epistemic.belief',
                  holderId: 'char:lin',
                  propositionId: 'prop:manifest_burned',
                  stance: 'believes_true',
                  truthValue: false,
                  evidenceQuote:
                    'convinced the original cargo manifest had burned to ash with the silk barge.',
                },
              ],
              readSet: [],
            },
          ],
          foreshadowOps: [],
          callbackAdds: [],
          summary:
            'In an Era 1 flashback, young tallyman Lin Shen witnesses the Pier Nine fire and believes the cargo manifest burned.',
        },
        'ch-004': {
          chapterId: 'ch-004',
          sceneDeltas: [
            {
              sceneId: 'sc-004',
              storyTime: { era: 'era2', day: 1, slot: 3, orderKey: 'era2:d01:s03' },
              pov: 'char:lin',
              eventId: 'ev-002',
              mutations: [
                {
                  type: 'character.location',
                  characterId: 'char:lin',
                  location: 'loc:ledger-vault',
                  evidenceQuote:
                    'Lin Shen stepped through the inner watch post into the Harbor Ledger Vault.',
                },
                {
                  type: 'epistemic.reader_knows',
                  propositionId: 'prop:bell_hides_manifest',
                  knows: true,
                  evidenceQuote:
                    'The Cracked Brass Bell concealed the original Pier Nine cargo manifest, proving the silk had been unloaded hours before the fire began.',
                },
              ],
              readSet: [
                {
                  kind: 'item',
                  entityId: 'item:silver-token',
                  field: 'holder',
                  expectedValue: 'char:lin',
                  evidenceQuote:
                    'He held up the Silver Dock Token he carried from the outer counter, and the night guard waved him past the iron bars without a word.',
                },
              ],
            },
          ],
          foreshadowOps: [
            {
              foreshadowId: 'fs-001',
              op: 'pay_off',
              storyTime: { era: 'era2', day: 1, slot: 3, orderKey: 'era2:d01:s03' },
              origin: 'outline',
              revealMode: 'forward',
              targetAnchor: { eventId: 'ev-002' },
              description: 'Hollow clapper unscrewed to reveal the hidden Pier Nine cargo manifest',
              evidenceQuote:
                'The Cracked Brass Bell concealed the original Pier Nine cargo manifest, proving the silk had been unloaded hours before the fire began.',
            },
          ],
          callbackAdds: [],
          summary:
            'Using the Silver Dock Token, Lin and Su enter the Harbor Ledger Vault, unscrew the Cracked Brass Bell, and expose the forged fire manifest.',
        },
      };

      // 3. Execute full production loop across all 4 chapters
      for (const chapterId of ['ch-001', 'ch-002', 'ch-003', 'ch-004']) {
        // 3a. Stage 1 Context Pack
        const ctxBuild = await runNovelCli([
          'context',
          'build',
          '--chapter',
          chapterId,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(ctxBuild.exitCode).toBe(0);
        const ctxData = ctxBuild.json as {
          chapterId: string;
          tokenEstimate: number;
          tokenBudget: number;
          pack: {
            pinnedAxioms: Array<{ id: string }>;
            canonCards: Array<{ id: string; eraId: string; content: string }>;
          };
        };
        expect(ctxData.chapterId).toBe(chapterId);
        expect(ctxData.tokenEstimate).toBeLessThanOrEqual(ctxData.tokenBudget);
        expect(ctxData.pack.pinnedAxioms.some((a) => a.id === 'axiom:no-bloodless-oath')).toBe(
          true,
        );

        // Verify Era-versioned Canon in Era 1 flashback chapter ch-003
        if (chapterId === 'ch-003') {
          const pierCard = ctxData.pack.canonCards.find((c) => c.id === 'loc:pier-nine');
          expect(pierCard).toBeDefined();
          expect(pierCard?.eraId).toBe('era1');
          expect(pierCard?.content).toContain('Bustling timber-and-stone customs wharf');
        }

        // 3b. Archivist stage submit
        const deltaFile = await writeJson(
          path.join(scratchDir, `${chapterId}.delta.json`),
          chapterDeltas[chapterId],
        );
        const submitRes = await runNovelCli([
          'stage',
          'submit',
          '--chapter',
          chapterId,
          '--file',
          deltaFile,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(submitRes.exitCode).toBe(0);
        expect(submitRes.json).toMatchObject({ staged: true, chapterId });

        // 3c. L1 deterministic Lint Gate
        const lintRes = await runNovelCli([
          'lint',
          '--chapter',
          chapterId,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(lintRes.exitCode).toBe(0);
        expect(lintRes.json).toMatchObject({ ok: true, chapterId, errors: [] });

        // 3d. Stage 2 Prose Context Expansion
        const expandRes = await runNovelCli([
          'context',
          'expand-prose',
          '--chapter',
          chapterId,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(expandRes.exitCode).toBe(0);

        // Verify ch-002 prose alias "Guild Token" expands item:silver-token omitted from outline
        if (chapterId === 'ch-002') {
          const expandData = expandRes.json as {
            detectedEntities: Array<{
              id: string;
              inOutlineScope: boolean;
              matchedTerms: string[];
            }>;
          };
          const silverToken = expandData.detectedEntities.find(
            (e) => e.id === 'item:silver-token',
          );
          expect(silverToken).toBeDefined();
          expect(silverToken?.inOutlineScope).toBe(false);
          expect(silverToken?.matchedTerms).toContain('Guild Token');
        }

        // 3e. Atomic stage commit with L2 Critic report
        const reportFile = await writeJson(
          path.join(scratchDir, `${chapterId}.critic.json`),
          makePassingCriticReport(chapterId),
        );
        const commitRes = await runNovelCli([
          'stage',
          'commit',
          '--chapter',
          chapterId,
          '--critic-report',
          reportFile,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(commitRes.exitCode).toBe(0);
        expect(commitRes.json).toMatchObject({ committed: true, chapterId });

        // 3f. Human L3 Gate approval
        const approveRes = await runNovelCli([
          'gate',
          'approve',
          '--target',
          chapterId,
          '--note',
          `Approved ${chapterId}`,
          '--book',
          bookDir,
          '--json',
        ]);
        expect(approveRes.exitCode).toBe(0);
        expect(approveRes.json).toMatchObject({ target: chapterId, status: 'approved' });
      }

      // 4. Verify event-sourced Foreshadowing replay (--as-of) and triage (schedule + demote)
      const fsAsOfCh2 = await runNovelCli([
        'foreshadow',
        'list',
        '--as-of',
        'ch-002',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(fsAsOfCh2.exitCode).toBe(0);
      const fsAsOfCh2Data = fsAsOfCh2.json as {
        items: Array<{ foreshadowId: string; status: string }>;
      };
      expect(fsAsOfCh2Data.items.find((i) => i.foreshadowId === 'fs-001')?.status).toBe('planted');
      expect(fsAsOfCh2Data.items.find((i) => i.foreshadowId === 'fs-002')?.status).toBe(
        'unscheduled',
      );

      const fsAsOfCh4 = await runNovelCli([
        'foreshadow',
        'list',
        '--as-of',
        'ch-004',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(fsAsOfCh4.exitCode).toBe(0);
      const fsAsOfCh4Data = fsAsOfCh4.json as {
        items: Array<{ foreshadowId: string; status: string }>;
      };
      expect(fsAsOfCh4Data.items.find((i) => i.foreshadowId === 'fs-001')?.status).toBe('paid_off');
      expect(fsAsOfCh4Data.items.find((i) => i.foreshadowId === 'fs-002')?.status).toBe(
        'unscheduled',
      );

      // Schedule the prose-discovered unscheduled thread fs-002, then demote it to a Callback
      const scheduleRes = await runNovelCli([
        'foreshadow',
        'schedule',
        '--id',
        'fs-002',
        '--event',
        'ev-002',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(scheduleRes.exitCode).toBe(0);
      expect(scheduleRes.json).toMatchObject({
        updated: {
          foreshadowId: 'fs-002',
          status: 'planted',
          targetAnchor: { eventId: 'ev-002' },
        },
      });

      const demoteRes = await runNovelCli([
        'foreshadow',
        'demote',
        '--id',
        'fs-002',
        '--motif',
        'salt-stained cipher ring',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(demoteRes.exitCode).toBe(0);
      expect(demoteRes.json).toMatchObject({
        updated: {
          foreshadowId: 'fs-002',
          status: 'demoted',
        },
        callback: {
          motif: 'salt-stained cipher ring',
        },
      });

      // 5. Simulate direct human Markdown edit to chapters/ch-002.md
      const ch2Path = path.join(bookDir, 'chapters', 'ch-002.md');
      const originalCh2 = await fs.readFile(ch2Path, 'utf8');
      const editedCh2 = originalCh2.replace(
        "Su Wan pressed the Guild Token into Lin Shen's palm so he could pass the inner watchmen after hours.",
        'Su Wan kept the Guild Token tucked inside her own sleeve rather than handing it to Lin Shen.',
      );
      expect(editedCh2).not.toBe(originalCh2);
      await fs.writeFile(ch2Path, editedCh2, 'utf8');

      // 5a. novel status immediately flags ch-002 as dirty
      const dirtyStatus = await runNovelCli(['status', '--book', bookDir, '--json']);
      expect(dirtyStatus.exitCode).toBe(0);
      const dirtyStatusData = dirtyStatus.json as {
        dirty: Array<{ targetId: string; reason: string; file?: string }>;
        gates: Record<string, { status: string }>;
      };
      expect(
        dirtyStatusData.dirty.some(
          (d) =>
            d.targetId === 'ch-002' &&
            d.reason === 'hash_mismatch' &&
            d.file === 'chapters/ch-002.md',
        ),
      ).toBe(true);
      expect(dirtyStatusData.gates['ch-002']?.status).toBe('dirty');

      // 5b. Downstream context build is blocked with exit code 4
      const blockedBuild = await runNovelCli([
        'context',
        'build',
        '--chapter',
        'ch-004',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(blockedBuild.exitCode).toBe(4);

      // 5c. Re-stage & recommit ch-002 with the changed possession fact (Su Wan keeps item:silver-token)
      const revisedCh2Delta = {
        chapterId: 'ch-002',
        sceneDeltas: [
          {
            sceneId: 'sc-002',
            storyTime: { era: 'era2', day: 1, slot: 2, orderKey: 'era2:d01:s02' },
            pov: 'char:lin',
            eventId: 'ev-002',
            mutations: [
              {
                type: 'character.location',
                characterId: 'char:lin',
                location: 'loc:ledger-vault',
                evidenceQuote:
                  'Lin Shen descended the damp granite steps to the Harbor Ledger Vault.',
              },
              {
                type: 'character.possession.add',
                characterId: 'char:su',
                itemId: 'item:silver-token',
                evidenceQuote:
                  'Su Wan kept the Guild Token tucked inside her own sleeve rather than handing it to Lin Shen.',
              },
            ],
            readSet: [
              {
                kind: 'item',
                entityId: 'item:brass-bell',
                field: 'holder',
                expectedValue: 'char:lin',
                evidenceQuote:
                  'Lin set the Cracked Brass Bell on the slate ledge so she could see the hairline fracture along its rim.',
              },
            ],
          },
        ],
        foreshadowOps: [],
        callbackAdds: [],
        summary:
          'Lin Shen confronts Su Wan outside the Harbor Ledger Vault; Su Wan keeps the Silver Dock Token herself.',
      };

      const revisedDeltaFile = await writeJson(
        path.join(scratchDir, 'ch-002.revised.delta.json'),
        revisedCh2Delta,
      );
      const restageRes = await runNovelCli([
        'stage',
        'submit',
        '--chapter',
        'ch-002',
        '--file',
        revisedDeltaFile,
        '--book',
        bookDir,
        '--json',
      ]);
      expect(restageRes.exitCode).toBe(0);

      const relintRes = await runNovelCli([
        'lint',
        '--chapter',
        'ch-002',
        '--book',
        bookDir,
        '--json',
      ]);
      expect(relintRes.exitCode).toBe(0);

      const revisedReportFile = await writeJson(
        path.join(scratchDir, 'ch-002.revised.critic.json'),
        makePassingCriticReport('ch-002'),
      );
      const recommitRes = await runNovelCli([
        'stage',
        'commit',
        '--chapter',
        'ch-002',
        '--critic-report',
        revisedReportFile,
        '--book',
        bookDir,
        '--json',
      ]);
      expect(recommitRes.exitCode).toBe(0);

      const recommitData = recommitRes.json as {
        committed: boolean;
        staleImpacted: string[];
        staleConflicts: Array<{ chapterId: string }>;
      };
      expect(recommitData.committed).toBe(true);
      // ONLY ch-004 (which reads item:silver-token holder) is marked stale; unrelated ch-003 is untouched!
      expect(recommitData.staleImpacted).toEqual(['ch-004']);
      expect(recommitData.staleConflicts.map((c) => c.chapterId)).toEqual(['ch-004']);

      // Verify final workspace status reflects selective stale propagation
      const finalStatus = await runNovelCli(['status', '--book', bookDir, '--json']);
      expect(finalStatus.exitCode).toBe(0);
      const finalStatusData = finalStatus.json as {
        dirty: unknown[];
        stale: Array<{ targetId: string }>;
        gates: Record<string, { status: string }>;
      };
      expect(finalStatusData.dirty).toEqual([]);
      expect(finalStatusData.stale.map((s) => s.targetId)).toEqual(['ch-004']);
      expect(finalStatusData.gates['ch-004']?.status).toBe('stale');
      expect(finalStatusData.gates['ch-003']?.status).toBe('approved');
    },
    30000,
  );
});
