import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import {
  EXIT_OK,
  EXIT_VALIDATION_ERROR,
  WORKSPACE_PATHS,
  approveGate,
  countProseWords,
  initBookWorkspace,
  lintChapter,
  runCli,
  serializeMarkdownWithFrontmatter,
  stageCommit,
  stageSubmit,
  type CliIo,
  type StateDelta,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-lint-'): Promise<string> {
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

async function setupLintWorkspace(
  bookRoot: string,
  profileOverrides?: {
    targetWords?: [number, number];
    forbiddenWords?: string[];
    aiClicheMaxDensity?: number;
    aiCliches?: string[];
  },
): Promise<void> {
  await initBookWorkspace({ bookRoot, title: 'Lint Test Book' });

  // Customize profile for deterministic small word-count tests
  const profilePath = path.join(bookRoot, WORKSPACE_PATHS.defaultProfile);
  await fs.writeFile(
    profilePath,
    stringifyYaml({
      schemaVersion: 1,
      name: 'mystery-mid',
      displayName: 'Test Mystery Profile',
      description: 'Test profile',
      pacing: {
        targetWords: profileOverrides?.targetWords ?? [10, 80],
        hookRule: 'end_on_tension_or_reveal',
        sceneSequelRequired: true,
      },
      style: {
        forbiddenWords: profileOverrides?.forbiddenWords ?? ['禁忌词', 'forbiddenword'],
        aiClicheMaxDensity: profileOverrides?.aiClicheMaxDensity ?? 0,
        aiCliches: profileOverrides?.aiCliches ?? ['嘴角勾起一抹弧度', '空气仿佛凝固了'],
      },
      canonExtensions: {},
    }),
    'utf8',
  );

  await writeMd(
    bookRoot,
    WORKSPACE_PATHS.bookOutline,
    { id: 'book-01', type: 'book', title: 'Lint Test Book', parts: ['part-01'] },
    'Book outline.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.partsDir, 'part-01.md'),
    {
      id: 'part-01',
      type: 'part',
      bookId: 'book-01',
      title: 'Part 1',
      arcGoal: 'Find the truth.',
      climax: 'The dock showdown.',
      events: ['ev-001', 'ev-002'],
    },
    'Part 1.',
  );

  // ev-001 is split across ch-001 and ch-002 (M:N span!)
  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.eventsDir, 'ev-001.md'),
    {
      id: 'ev-001',
      type: 'event',
      partId: 'part-01',
      title: 'Two-Chapter Investigation',
      preconditions: ['character:char:lin.alive=true'],
      postconditions: ['character:char:lin.has=item:iron_key'],
      scene: { goal: 'Search dock', conflict: 'Rain', outcome: 'Finds key' },
      sequel: { reaction: 'Tense', dilemma: 'Leave?', decision: 'Stay' },
    },
    'Event 1.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.eventsDir, 'ev-002.md'),
    {
      id: 'ev-002',
      type: 'event',
      partId: 'part-01',
      title: 'The Payoff',
      preconditions: ['character:char:lin.has=item:iron_key'],
      postconditions: [],
      scene: { goal: 'Open vault', conflict: 'Ambush', outcome: 'Reveals truth' },
      sequel: { reaction: 'Shock', dilemma: 'Expose?', decision: 'Expose' },
    },
    'Event 2.',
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
      hook: 'Footsteps in the fog.',
      scenes: [
        {
          id: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          location: 'loc:dock',
          pov: 'char:lin',
          eventId: 'ev-001',
          entities: ['char:lin'],
        },
      ],
    },
    'Ch 1.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-002.md'),
    {
      id: 'ch-002',
      type: 'chapter',
      title: 'Chapter 2',
      eventIds: ['ev-001'],
      pov: 'char:lin',
      hook: 'The iron key gleams.',
      scenes: [
        {
          id: 'sc-002',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
          location: 'loc:dock',
          pov: 'char:lin',
          eventId: 'ev-001',
          entities: ['char:lin'],
        },
      ],
    },
    'Ch 2.',
  );

  await writeMd(
    bookRoot,
    path.posix.join(WORKSPACE_PATHS.chaptersOutlineDir, 'ch-003.md'),
    {
      id: 'ch-003',
      type: 'chapter',
      title: 'Chapter 3',
      eventIds: ['ev-002'],
      pov: 'char:lin',
      hook: 'The vault opens.',
      scenes: [
        {
          id: 'sc-003',
          storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d02:s01' },
          location: 'loc:dock',
          pov: 'char:lin',
          eventId: 'ev-002',
          entities: ['char:lin'],
        },
      ],
    },
    'Ch 3.',
  );

  await approveGate({ bookRoot, targetId: 'book' });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('L1 Lint Gate (novel lint --chapter <id>)', () => {
  it('counts mixed CJK characters and Latin words accurately', () => {
    expect(countProseWords('林深站在码头。')).toBe(6);
    expect(countProseWords('Hello world from 2026!')).toBe(4);
    expect(countProseWords('林深拿着 Iron Key 走进了码头。')).toBe(11);
  });

  it('passes L1 lint on valid prose, Staging Delta, M:N Event conditions, and fresh hashes (and warns on unscheduled foreshadowing)', async () => {
    const bookRoot = await makeTempDir();
    await setupLintWorkspace(bookRoot);

    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深踏上旧码头，海风吹过昏暗的木板，他在角落瞥见一枚裂纹铜铃，决定先继续搜查。',
    );

    const delta1Path = path.join(bookRoot, 'delta1.json');
    const delta1: StateDelta = {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:dock',
              evidenceQuote: '林深踏上旧码头',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-improv',
          op: 'plant',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          origin: 'prose',
          revealMode: 'forward',
          description: 'Improvised cracked bell',
          evidenceQuote: '瞥见一枚裂纹铜铃',
        },
      ],
      callbackAdds: [],
      summary: 'Ch1',
      sourceHashes: {},
    };
    await writeJson(delta1Path, delta1);
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: delta1Path });

    // ch-001 is the first half of ev-001: postcondition (has iron_key) is NOT required until ch-002!
    const res = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings.map((w) => w.code)).toContain('FORESHADOW_UNSCHEDULED');
  });

  it('catches word-count bounds, forbidden words, and AI cliché density violations', async () => {
    const bookRoot = await makeTempDir();
    await setupLintWorkspace(bookRoot, {
      targetWords: [20, 35],
      forbiddenWords: ['禁忌词', 'forbiddenword'],
      aiClicheMaxDensity: 0,
      aiCliches: ['嘴角勾起一抹弧度'],
    });

    // Too short + forbidden word + AI cliché
    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深嘴角勾起一抹弧度说出禁忌词。',
    );

    const resLow = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(resLow.ok).toBe(false);
    const lowCodes = resLow.errors.map((e) => e.code);
    expect(lowCodes).toContain('WORD_COUNT_TOO_LOW');
    expect(lowCodes).toContain('FORBIDDEN_WORD_FOUND');
    expect(lowCodes).toContain('AI_CLICHE_DENSITY');
    expect(lowCodes).toContain('STAGING_DELTA_NOT_FOUND');

    // Too long
    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深在旧码头仔细搜查每一个角落寻找真相和失踪的账本记录。'.repeat(3),
    );
    const resHigh = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(resHigh.errors.map((e) => e.code)).toContain('WORD_COUNT_TOO_HIGH');
  });

  it('catches invalid Staging Delta schema, fabricated evidenceQuote, and SHA-256 hash drift', async () => {
    const bookRoot = await makeTempDir();
    await setupLintWorkspace(bookRoot);

    const ch1Path = await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深在雾气弥漫的旧码头停下脚步，仔细检查每一块湿滑的木板。',
    );

    // 1. Invalid Staging Delta schema written directly to staging
    const stagingPath = path.join(bookRoot, WORKSPACE_PATHS.stagingDir, 'ch-001.delta.json');
    await writeJson(stagingPath, { chapterId: 'ch-001', sceneDeltas: [] });

    const schemaRes = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(schemaRes.ok).toBe(false);
    expect(schemaRes.errors.map((e) => e.code)).toContain('STAGING_DELTA_INVALID_SCHEMA');

    // 2. Valid schema, but fabricated evidenceQuote (written to staging to test lint independently)
    await writeJson(stagingPath, {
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
              evidenceQuote: '这段话根本不存在于正文中',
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
    const quoteRes = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(quoteRes.errors.map((e) => e.code)).toContain('EVIDENCE_QUOTE_NOT_FOUND');
    expect(quoteRes.errors.map((e) => e.code)).toContain('SOURCE_HASH_MISSING');

    // 3. Valid stageSubmit, then prose edited afterwards -> SOURCE_HASH_STALE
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
              characterId: 'char:lin',
              location: 'loc:dock',
              evidenceQuote: '旧码头停下脚步',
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

    // Edit prose after staging!
    await fs.appendFile(ch1Path, '\n后续补写的一句正文。\n', 'utf8');
    const staleHashRes = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(staleHashRes.ok).toBe(false);
    expect(staleHashRes.errors.map((e) => e.code)).toContain('SOURCE_HASH_STALE');
  });

  it('validates M:N Event postconditions on final chapter and upstream dirty hash detection', async () => {
    const bookRoot = await makeTempDir();
    await setupLintWorkspace(bookRoot);

    // Commit ch-001 (part 1 of ev-001)
    const ch1Path = await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深踏上旧码头，海风吹过昏暗的木板，他在浓雾中继续搜查线索。',
    );
    const delta1Path = path.join(bookRoot, 'delta1.json');
    await writeJson(delta1Path, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          eventId: 'ev-001',
          mutations: [],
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

    // Stage ch-002 (final chapter of ev-001) WITHOUT granting item:iron_key -> EVENT_POSTCONDITION_FAILED
    await writeMd(
      bookRoot,
      'chapters/ch-002.md',
      { id: 'ch-002' },
      '林深搜遍了旧码头，却什么也没拿到，只能冒着大雨暂时撤离现场。',
    );
    const delta2Path = path.join(bookRoot, 'delta2.json');
    await writeJson(delta2Path, {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
          eventId: 'ev-001',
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

    const postFail = await lintChapter(bookRoot, { chapterId: 'ch-002' });
    expect(postFail.ok).toBe(false);
    expect(postFail.errors.map((e) => e.code)).toContain('EVENT_POSTCONDITION_FAILED');

    // Now edit ch-001 directly -> UPSTREAM_HASH_DIRTY on ch-002 lint
    await fs.appendFile(ch1Path, '\n直接编辑上游章节。\n', 'utf8');
    const upstreamDirty = await lintChapter(bookRoot, { chapterId: 'ch-002' });
    expect(upstreamDirty.errors.map((e) => e.code)).toContain('UPSTREAM_HASH_DIRTY');
  });

  it('catches Foreshadowing Event-anchor deadline misses and orphaned payoffs', async () => {
    const bookRoot = await makeTempDir();
    await setupLintWorkspace(bookRoot);

    // Commit ch-001 planting fs-bell anchored to ev-001 (whose final chapter is ch-002) and fs-orphan
    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深在旧码头发现裂纹铜铃与黑色手套，立刻记下了这些关键线索。',
    );
    const delta1Path = path.join(bookRoot, 'delta1.json');
    await writeJson(delta1Path, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.possession.add',
              characterId: 'char:lin',
              itemId: 'item:iron_key',
              evidenceQuote: '林深在旧码头',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-bell',
          op: 'plant',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-001' },
          description: 'Cracked bell must pay off by end of ev-001 (ch-002)',
          evidenceQuote: '裂纹铜铃',
        },
        {
          foreshadowId: 'fs-orphan',
          op: 'plant',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-002' },
          description: 'Black glove',
          evidenceQuote: '黑色手套',
        },
      ],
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

    // Stage ch-002 (final chapter of ev-001) WITHOUT paying off fs-bell -> FORESHADOW_DEADLINE_MISSED
    await writeMd(
      bookRoot,
      'chapters/ch-002.md',
      { id: 'ch-002' },
      '林深拿着钥匙离开旧码头，完全没有提及裂纹铜铃的真正来历与含义。',
    );
    const delta2Path = path.join(bookRoot, 'delta2.json');
    await writeJson(delta2Path, {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
          eventId: 'ev-001',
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

    const missedRes = await lintChapter(bookRoot, { chapterId: 'ch-002' });
    expect(missedRes.ok).toBe(false);
    expect(missedRes.errors.map((e) => e.code)).toContain('FORESHADOW_DEADLINE_MISSED');

    // Now pay off fs-bell in ch-002 -> lint passes!
    await writeJson(delta2Path, {
      chapterId: 'ch-002',
      sceneDeltas: [
        {
          sceneId: 'sc-002',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
          eventId: 'ev-001',
          mutations: [],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-bell',
          op: 'pay_off',
          storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d01:s02' },
          origin: 'outline',
          revealMode: 'forward',
          description: 'Bell revealed as dockmaster signal',
          evidenceQuote: '裂纹铜铃的真正来历',
        },
      ],
      callbackAdds: [],
      summary: 'Ch2',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-002', deltaFilePath: delta2Path });
    const paidRes = await lintChapter(bookRoot, { chapterId: 'ch-002' });
    expect(paidRes.ok).toBe(true);
    await stageCommit({
      bookRoot,
      chapterId: 'ch-002',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-002'),
    });

    // Commit ch-003 paying off fs-orphan
    await writeMd(
      bookRoot,
      'chapters/ch-003.md',
      { id: 'ch-003' },
      '林深在金库前亮出黑色手套，当众揭穿了真凶隐藏多年的阴谋计划。',
    );
    const delta3Path = path.join(bookRoot, 'delta3.json');
    await writeJson(delta3Path, {
      chapterId: 'ch-003',
      sceneDeltas: [
        {
          sceneId: 'sc-003',
          storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d02:s01' },
          eventId: 'ev-002',
          mutations: [],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-orphan',
          op: 'pay_off',
          storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d02:s01' },
          origin: 'outline',
          revealMode: 'forward',
          description: 'Glove payoff',
          evidenceQuote: '亮出黑色手套',
        },
      ],
      callbackAdds: [],
      summary: 'Ch3',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-003', deltaFilePath: delta3Path });
    await stageCommit({
      bookRoot,
      chapterId: 'ch-003',
      criticReportPath: await writePassingCriticReport(bookRoot, 'ch-003'),
    });

    // Now rewrite ch-001 WITHOUT planting fs-orphan -> linting ch-001 previews retraction & flags FORESHADOW_ORPHANED!
    const delta1RewritePath = path.join(bookRoot, 'delta1-rewrite.json');
    await writeJson(delta1RewritePath, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.possession.add',
              characterId: 'char:lin',
              itemId: 'item:iron_key',
              evidenceQuote: '林深在旧码头',
            },
          ],
          readSet: [],
        },
      ],
      foreshadowOps: [
        {
          foreshadowId: 'fs-bell',
          op: 'plant',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          origin: 'outline',
          revealMode: 'forward',
          targetAnchor: { eventId: 'ev-001' },
          description: 'Cracked bell',
          evidenceQuote: '裂纹铜铃',
        },
      ],
      callbackAdds: [],
      summary: 'Ch1 rewrite without glove',
      sourceHashes: {},
    });
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: delta1RewritePath });

    const orphanRes = await lintChapter(bookRoot, { chapterId: 'ch-001' });
    expect(orphanRes.ok).toBe(false);
    expect(orphanRes.errors.map((e) => e.code)).toContain('FORESHADOW_ORPHANED');
  });

  it('returns exit code 0 on pass and exit code 3 on failure via built CLI binary', async () => {
    const bookRoot = await makeTempDir('novel-lint-bin-');
    await setupLintWorkspace(bookRoot);

    const cliEntry = path.resolve(process.cwd(), 'dist/cli/index.js');

    // 1. Failing lint (no prose, no staging) -> exit code 3 with structured JSON
    let failCode: number | undefined;
    let failStdout = '';
    try {
      await execFileAsync(process.execPath, [
        cliEntry,
        '--book',
        bookRoot,
        '--json',
        'lint',
        '--chapter',
        'ch-001',
      ]);
    } catch (err) {
      const e = err as { code?: number; stdout?: string };
      failCode = e.code;
      failStdout = e.stdout ?? '';
    }
    expect(failCode).toBe(EXIT_VALIDATION_ERROR);
    const failJson = JSON.parse(failStdout) as { ok: boolean; errors: Array<{ code: string }> };
    expect(failJson.ok).toBe(false);
    expect(failJson.errors.map((e) => e.code)).toContain('CHAPTER_PROSE_NOT_FOUND');

    // 2. Passing lint via CLI -> exit code 0
    await writeMd(
      bookRoot,
      'chapters/ch-001.md',
      { id: 'ch-001' },
      '林深踏上旧码头，海风吹过昏暗的木板，他在浓雾中仔细搜查每一处线索。',
    );
    const deltaPath = path.join(bookRoot, 'delta1.json');
    await writeJson(deltaPath, {
      chapterId: 'ch-001',
      sceneDeltas: [
        {
          sceneId: 'sc-001',
          storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d01:s01' },
          eventId: 'ev-001',
          mutations: [
            {
              type: 'character.location',
              characterId: 'char:lin',
              location: 'loc:dock',
              evidenceQuote: '林深踏上旧码头',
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
    await stageSubmit({ bookRoot, chapterId: 'ch-001', deltaFilePath: deltaPath });

    const passOut = await execFileAsync(process.execPath, [
      cliEntry,
      '--book',
      bookRoot,
      '--json',
      'lint',
      '--chapter',
      'ch-001',
    ]);
    const passJson = JSON.parse(passOut.stdout) as { ok: boolean; chapterId: string };
    expect(passJson.ok).toBe(true);
    expect(passJson.chapterId).toBe('ch-001');

    // Also verify runCli in-process returns EXIT_VALIDATION_ERROR on failure and EXIT_OK on pass
    const mem = createMemoryIo();
    const okExit = await runCli(
      ['node', 'novel', '--book', bookRoot, 'lint', '--chapter', 'ch-001'],
      mem.io,
    );
    expect(okExit).toBe(EXIT_OK);
    expect(mem.stdout()).toContain('L1 Lint passed');
  });
});
