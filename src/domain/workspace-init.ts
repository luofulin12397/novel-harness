import fs from 'node:fs/promises';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { EXIT_CLI_ARG_ERROR, NovelError } from '../errors.js';
import {
  AuditEntrySchema,
  BookConfigSchema,
  CallbacksLedgerSchema,
  GatesLedgerSchema,
  GenreProfileSchema,
  SummariesLedgerSchema,
} from '../schemas/index.js';
import {
  appendJsonl,
  atomicWriteFile,
  atomicWriteJson,
  pathExists,
  resolveWithinBookRoot,
  serializeMarkdownWithFrontmatter,
  sha256String,
  withWorkspaceLock,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { DEFAULT_PROFILE_NAME, getBuiltinGenreProfile } from './profiles.js';

export interface InitWorkspaceOptions {
  bookRoot: string;
  title: string;
  profile?: string;
  force?: boolean;
}

export interface InitWorkspaceResult {
  bookPath: string;
  bookId: string;
  title: string;
  profile: string;
  createdFiles: string[];
}

function slugifyBookId(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii.length > 0 ? ascii : `book-${Date.now()}`;
}

export async function initBookWorkspace(
  options: InitWorkspaceOptions,
): Promise<InitWorkspaceResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const title = options.title.trim();
  if (!title) {
    throw new NovelError(
      'INVALID_TITLE',
      EXIT_CLI_ARG_ERROR,
      'Book title must not be empty',
    );
  }

  const profile = GenreProfileSchema.parse(
    getBuiltinGenreProfile(options.profile ?? DEFAULT_PROFILE_NAME),
  );

  // Guard against initializing into a non-empty directory unless --force is passed.
  if (await pathExists(bookRoot)) {
    const stat = await fs.stat(bookRoot);
    if (!stat.isDirectory()) {
      throw new NovelError(
        'NOT_A_DIRECTORY',
        EXIT_CLI_ARG_ERROR,
        `Target path "${bookRoot}" exists and is not a directory`,
      );
    }
    const entries = await fs.readdir(bookRoot);
    if (entries.length > 0 && !options.force) {
      throw new NovelError(
        'DIR_NOT_EMPTY',
        EXIT_CLI_ARG_ERROR,
        `Target directory "${bookRoot}" is not empty. Pass --force to initialize anyway.`,
        { bookRoot, existingEntries: entries.length },
      );
    }
  } else {
    await fs.mkdir(bookRoot, { recursive: true });
  }

  const now = new Date().toISOString();
  const bookId = slugifyBookId(title);

  const directories = [
    WORKSPACE_PATHS.partsDir,
    WORKSPACE_PATHS.eventsDir,
    WORKSPACE_PATHS.chaptersOutlineDir,
    WORKSPACE_PATHS.axiomsDir,
    WORKSPACE_PATHS.entitiesDir,
    WORKSPACE_PATHS.chaptersDir,
    WORKSPACE_PATHS.scenesStateDir,
    WORKSPACE_PATHS.materializedStateDir,
    WORKSPACE_PATHS.stagingDir,
    'profile',
    '.novel/foreshadow',
  ];

  const createdFiles: string[] = [];

  await withWorkspaceLock(bookRoot, async () => {
    for (const relDir of directories) {
      const absDir = resolveWithinBookRoot(bookRoot, relDir);
      await fs.mkdir(absDir, { recursive: true });
    }

    const bookConfig = BookConfigSchema.parse({
      schemaVersion: 1,
      id: bookId,
      title,
      profile: WORKSPACE_PATHS.defaultProfile,
      gates: {
        bookOutline: 'manual',
        partOutline: 'manual',
        eventOutline: 'manual',
        chapterDraft: 'manual',
        maxCriticRetries: 2,
      },
      contextBudget: {
        defaultTokens: 12000,
      },
      createdAt: now,
    });

    const bookConfigPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.bookConfig);
    await atomicWriteFile(bookConfigPath, stringifyYaml(bookConfig));
    createdFiles.push(WORKSPACE_PATHS.bookConfig);

    const guidePath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.styleGuide);
    if (!(await pathExists(guidePath))) {
      await atomicWriteFile(guidePath, '');
      createdFiles.push(WORKSPACE_PATHS.styleGuide);
    }

    const profilePath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.defaultProfile);
    await atomicWriteFile(profilePath, stringifyYaml(profile));
    createdFiles.push(WORKSPACE_PATHS.defaultProfile);

    const bookOutlineContent = serializeMarkdownWithFrontmatter(
      {
        id: 'book',
        type: 'book',
        title,
        parts: [],
      },
      `# ${title}\n\n## Premise\n\n_Describe the overarching premise, central conflict, and ending goal of this Book._\n`,
    );
    const bookOutlinePath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.bookOutline);
    await atomicWriteFile(bookOutlinePath, bookOutlineContent);
    createdFiles.push(WORKSPACE_PATHS.bookOutline);

    const bookOutlineHash = sha256String(bookOutlineContent);

    const gatesLedger = GatesLedgerSchema.parse({
      schemaVersion: 1,
      gates: {
        book: {
          targetId: 'book',
          targetType: 'book',
          status: 'draft',
          retryCount: 0,
          sourceHashes: {
            [WORKSPACE_PATHS.bookOutline]: bookOutlineHash,
          },
          updatedAt: now,
        },
      },
    });
    const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
    await atomicWriteJson(gatesPath, gatesLedger);
    createdFiles.push(WORKSPACE_PATHS.gates);

    const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    await atomicWriteFile(foreshadowPath, '');
    createdFiles.push(WORKSPACE_PATHS.foreshadowEvents);

    const callbacksLedger = CallbacksLedgerSchema.parse({
      schemaVersion: 1,
      items: [],
    });
    const callbacksPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.callbacks);
    await atomicWriteJson(callbacksPath, callbacksLedger);
    createdFiles.push(WORKSPACE_PATHS.callbacks);

    const summariesLedger = SummariesLedgerSchema.parse({
      schemaVersion: 1,
      book: '',
      parts: {},
      chapters: {},
    });
    const summariesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.summaries);
    await atomicWriteJson(summariesPath, summariesLedger);
    createdFiles.push(WORKSPACE_PATHS.summaries);

    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await atomicWriteFile(auditPath, '');
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor: 'cli',
        action: 'init',
        target: 'book',
        details: {
          bookId,
          title,
          profile: profile.name,
          force: Boolean(options.force),
        },
      },
      AuditEntrySchema,
    );
    createdFiles.push(WORKSPACE_PATHS.audit);
  });

  return {
    bookPath: bookRoot,
    bookId,
    title,
    profile: profile.name,
    createdFiles,
  };
}
