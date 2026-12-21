import fs from 'node:fs/promises';
import path from 'node:path';
import { EXIT_GATE_BLOCK, NovelError } from '../errors.js';
import {
  AuditEntrySchema,
  GatesLedgerSchema,
  type GateRecord,
  type GateStatus,
  type GateTargetType,
} from '../schemas/index.js';
import {
  appendJsonl,
  assertValidWorkspace,
  atomicWriteJson,
  parseMarkdownWithFrontmatter,
  pathExists,
  readJsonFile,
  resolveWithinBookRoot,
  sha256File,
  toBookRelativePath,
  withWorkspaceLock,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { validateOutline } from './outline.js';

export type GateAction = 'approve' | 'escalate';

export interface GateTransitionOptions {
  bookRoot: string;
  targetId: string;
  note?: string;
  actor?: string;
}

export interface GateTransitionResult {
  target: string;
  targetType: GateTargetType;
  previousStatus: GateStatus;
  status: GateStatus;
  sourceHashes: Record<string, string>;
  note?: string;
  updatedAt: string;
}

const LEGAL_APPROVE_SOURCES: Record<GateTargetType, ReadonlySet<GateStatus>> = {
  book: new Set<GateStatus>(['draft', 'lint_passed', 'critic_passed', 'escalated']),
  part: new Set<GateStatus>(['draft', 'lint_passed', 'critic_passed', 'escalated']),
  event: new Set<GateStatus>(['draft', 'lint_passed', 'critic_passed', 'escalated']),
  chapter: new Set<GateStatus>(['lint_passed', 'critic_passed', 'escalated']),
};

const LEGAL_ESCALATE_SOURCES: ReadonlySet<GateStatus> = new Set<GateStatus>([
  'draft',
  'staged',
  'lint_passed',
  'critic_passed',
  'dirty',
  'stale',
]);

const HASH_SENSITIVE_STATUSES: ReadonlySet<GateStatus> = new Set<GateStatus>([
  'staged',
  'lint_passed',
  'critic_passed',
  'approved',
]);

interface DiscoveredTarget {
  targetType: GateTargetType;
  files: string[];
}

async function readFrontmatterId(absFile: string): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(absFile, 'utf8');
    const parsed = parseMarkdownWithFrontmatter(raw);
    const id = parsed.frontmatter['id'];
    return typeof id === 'string' && id.trim().length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

async function findMatchingMarkdownInDir(
  bookRoot: string,
  relDir: string,
  targetId: string,
): Promise<string | undefined> {
  const absDir = resolveWithinBookRoot(bookRoot, relDir);
  if (!(await pathExists(absDir))) {
    return undefined;
  }

  const entries = await fs.readdir(absDir, { withFileTypes: true });
  const mdFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  let filenameFallback: string | undefined;
  for (const name of mdFiles) {
    const relPath = path.posix.join(relDir, name);
    const absPath = resolveWithinBookRoot(bookRoot, relPath);
    const fmId = await readFrontmatterId(absPath);
    if (fmId === targetId) {
      return toBookRelativePath(bookRoot, absPath);
    }
    if (name === `${targetId}.md`) {
      filenameFallback = toBookRelativePath(bookRoot, absPath);
    }
  }

  return filenameFallback;
}

async function discoverGateTarget(
  bookRoot: string,
  targetId: string,
  existingRecord?: GateRecord,
): Promise<DiscoveredTarget | undefined> {
  // 1. Check Book outline
  const bookOutlineAbs = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.bookOutline);
  if (await pathExists(bookOutlineAbs)) {
    const bookFmId = await readFrontmatterId(bookOutlineAbs);
    if (targetId === 'book' || bookFmId === targetId) {
      return {
        targetType: 'book',
        files: [WORKSPACE_PATHS.bookOutline],
      };
    }
  }

  // 2. Check Part outline
  const partFile = await findMatchingMarkdownInDir(bookRoot, WORKSPACE_PATHS.partsDir, targetId);
  if (partFile) {
    return {
      targetType: 'part',
      files: [partFile],
    };
  }

  // 3. Check Event outline
  const eventFile = await findMatchingMarkdownInDir(bookRoot, WORKSPACE_PATHS.eventsDir, targetId);
  if (eventFile) {
    return {
      targetType: 'event',
      files: [eventFile],
    };
  }

  // 4. Check Chapter outline and/or Chapter prose
  const chapterOutlineFile = await findMatchingMarkdownInDir(
    bookRoot,
    WORKSPACE_PATHS.chaptersOutlineDir,
    targetId,
  );
  const chapterProseFile = await findMatchingMarkdownInDir(
    bookRoot,
    WORKSPACE_PATHS.chaptersDir,
    targetId,
  );
  if (chapterOutlineFile || chapterProseFile) {
    const files: string[] = [];
    if (chapterOutlineFile) files.push(chapterOutlineFile);
    if (chapterProseFile) files.push(chapterProseFile);
    return {
      targetType: 'chapter',
      files,
    };
  }

  // 5. Fallback to existing gate record if present
  if (existingRecord) {
    return {
      targetType: existingRecord.targetType,
      files: Object.keys(existingRecord.sourceHashes),
    };
  }

  return undefined;
}

async function computeEffectiveStatus(
  bookRoot: string,
  existingRecord?: GateRecord,
): Promise<GateStatus> {
  if (!existingRecord) {
    return 'draft';
  }

  if (existingRecord.status === 'dirty' || existingRecord.status === 'stale') {
    return existingRecord.status;
  }

  if (HASH_SENSITIVE_STATUSES.has(existingRecord.status)) {
    for (const [relFile, expectedHash] of Object.entries(existingRecord.sourceHashes)) {
      const absFile = resolveWithinBookRoot(bookRoot, relFile);
      if (!(await pathExists(absFile))) {
        return 'dirty';
      }
      const actualHash = await sha256File(absFile);
      if (actualHash !== expectedHash) {
        return 'dirty';
      }
    }
  }

  return existingRecord.status;
}

async function computeSourceHashes(
  bookRoot: string,
  relFiles: string[],
): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const relFile of [...new Set(relFiles)].sort((a, b) => a.localeCompare(b))) {
    const absFile = resolveWithinBookRoot(bookRoot, relFile);
    if (await pathExists(absFile)) {
      hashes[relFile] = await sha256File(absFile);
    }
  }
  return hashes;
}

export async function approveGate(options: GateTransitionOptions): Promise<GateTransitionResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const targetId = options.targetId.trim();
  const actor = options.actor ?? 'cli';

  await assertValidWorkspace(bookRoot);

  return withWorkspaceLock(bookRoot, async () => {
    const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
    const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const existingRecord = ledger.gates[targetId];

    const discovered = await discoverGateTarget(bookRoot, targetId, existingRecord);
    if (!discovered) {
      throw new NovelError(
        'GATE_TARGET_NOT_FOUND',
        EXIT_GATE_BLOCK,
        `Cannot approve Gate: target "${targetId}" was not found in outline, chapters, or gates ledger`,
        { targetId },
      );
    }

    const effectiveStatus = await computeEffectiveStatus(bookRoot, existingRecord);
    const allowedSources = LEGAL_APPROVE_SOURCES[discovered.targetType];

    if (!allowedSources.has(effectiveStatus)) {
      throw new NovelError(
        'ILLEGAL_GATE_TRANSITION',
        EXIT_GATE_BLOCK,
        `Illegal Gate transition for ${discovered.targetType} "${targetId}": cannot approve from status "${effectiveStatus}"`,
        {
          targetId,
          targetType: discovered.targetType,
          currentStatus: effectiveStatus,
          attemptedStatus: 'approved',
        },
      );
    }

    // Outline targets must pass schema + referential integrity validation before approval.
    if (
      discovered.targetType === 'book' ||
      discovered.targetType === 'part' ||
      discovered.targetType === 'event'
    ) {
      const validation = await validateOutline(bookRoot, discovered.targetType);
      if (!validation.ok) {
        throw new NovelError(
          'GATE_TARGET_UNVALIDATED',
          EXIT_GATE_BLOCK,
          `Cannot approve ${discovered.targetType} "${targetId}": outline validation failed with ${validation.errors.length} error(s)`,
          {
            targetId,
            targetType: discovered.targetType,
            errors: validation.errors,
          },
        );
      }
    }

    const sourceHashes = await computeSourceHashes(bookRoot, discovered.files);
    const now = new Date().toISOString();

    const updatedRecord: GateRecord = {
      targetId,
      targetType: discovered.targetType,
      status: 'approved',
      retryCount: existingRecord?.retryCount ?? 0,
      sourceHashes,
      ...(existingRecord?.committedDeltaHash !== undefined
        ? { committedDeltaHash: existingRecord.committedDeltaHash }
        : {}),
      ...(options.note !== undefined ? { note: options.note } : {}),
      updatedAt: now,
    };

    const nextLedger = GatesLedgerSchema.parse({
      ...ledger,
      gates: {
        ...ledger.gates,
        [targetId]: updatedRecord,
      },
    });

    await atomicWriteJson(gatesPath, nextLedger);

    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor,
        action: 'gate.approve',
        target: targetId,
        details: {
          targetType: discovered.targetType,
          fromStatus: effectiveStatus,
          toStatus: 'approved',
          ...(options.note !== undefined ? { note: options.note } : {}),
          sourceHashes,
        },
      },
      AuditEntrySchema,
    );

    return {
      target: targetId,
      targetType: discovered.targetType,
      previousStatus: effectiveStatus,
      status: 'approved',
      sourceHashes,
      ...(options.note !== undefined ? { note: options.note } : {}),
      updatedAt: now,
    };
  });
}

export async function escalateGate(options: GateTransitionOptions): Promise<GateTransitionResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const targetId = options.targetId.trim();
  const actor = options.actor ?? 'cli';

  await assertValidWorkspace(bookRoot);

  return withWorkspaceLock(bookRoot, async () => {
    const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
    const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const existingRecord = ledger.gates[targetId];

    const discovered = await discoverGateTarget(bookRoot, targetId, existingRecord);
    if (!discovered) {
      throw new NovelError(
        'GATE_TARGET_NOT_FOUND',
        EXIT_GATE_BLOCK,
        `Cannot escalate Gate: target "${targetId}" was not found in outline, chapters, or gates ledger`,
        { targetId },
      );
    }

    const effectiveStatus = await computeEffectiveStatus(bookRoot, existingRecord);

    if (!LEGAL_ESCALATE_SOURCES.has(effectiveStatus)) {
      throw new NovelError(
        'ILLEGAL_GATE_TRANSITION',
        EXIT_GATE_BLOCK,
        `Illegal Gate transition for ${discovered.targetType} "${targetId}": cannot escalate from status "${effectiveStatus}"`,
        {
          targetId,
          targetType: discovered.targetType,
          currentStatus: effectiveStatus,
          attemptedStatus: 'escalated',
        },
      );
    }

    const sourceHashes =
      existingRecord && Object.keys(existingRecord.sourceHashes).length > 0
        ? existingRecord.sourceHashes
        : await computeSourceHashes(bookRoot, discovered.files);
    const now = new Date().toISOString();

    const updatedRecord: GateRecord = {
      targetId,
      targetType: discovered.targetType,
      status: 'escalated',
      retryCount: existingRecord?.retryCount ?? 0,
      sourceHashes,
      ...(existingRecord?.committedDeltaHash !== undefined
        ? { committedDeltaHash: existingRecord.committedDeltaHash }
        : {}),
      ...(options.note !== undefined ? { note: options.note } : {}),
      updatedAt: now,
    };

    const nextLedger = GatesLedgerSchema.parse({
      ...ledger,
      gates: {
        ...ledger.gates,
        [targetId]: updatedRecord,
      },
    });

    await atomicWriteJson(gatesPath, nextLedger);

    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor,
        action: 'gate.escalate',
        target: targetId,
        details: {
          targetType: discovered.targetType,
          fromStatus: effectiveStatus,
          toStatus: 'escalated',
          ...(options.note !== undefined ? { note: options.note } : {}),
          sourceHashes,
        },
      },
      AuditEntrySchema,
    );

    return {
      target: targetId,
      targetType: discovered.targetType,
      previousStatus: effectiveStatus,
      status: 'escalated',
      sourceHashes,
      ...(options.note !== undefined ? { note: options.note } : {}),
      updatedAt: now,
    };
  });
}
