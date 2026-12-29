import fs from 'node:fs/promises';
import { z } from 'zod';
import { NovelError, EXIT_GATE_BLOCK } from '../errors.js';
import { StateDeltaSchema, type BookConfig, type GateRecord } from '../schemas/index.js';
import {
  listMarkdownFiles,
  parseMarkdownWithFrontmatter,
  pathExists,
  readJsonFile,
  resolveWithinBookRoot as at,
  sha256File,
  sha256String,
  WORKSPACE_PATHS as paths,
} from '../storage/index.js';
import { baselineFile, reportFile } from './migration.js';

export function block(code: string, message: string, details?: unknown): never {
  throw new NovelError(code, EXIT_GATE_BLOCK, message, details);
}

export function receiptPath(root: string, id: string) {
  return at(root, '.novel/context/' + id + '.json');
}

export async function dependencies(root: string, config: BookConfig) {
  const files = [
    paths.bookConfig,
    config.profile,
    paths.styleGuide,
    paths.summaries,
    paths.foreshadowEvents,
    paths.callbacks,
    baselineFile,
    reportFile,
    ...(await listMarkdownFiles(root, 'canon')),
    ...(await listMarkdownFiles(root, 'outline')),
  ];
  const scenes = at(root, paths.scenesStateDir);
  for (const file of (await pathExists(scenes)) ? await fs.readdir(scenes) : []) {
    if (file.endsWith('.json')) files.push(paths.scenesStateDir + '/' + file);
  }
  const entries = [];
  for (const rel of files.sort()) {
    const file = at(root, rel);
    entries.push([rel, (await pathExists(file)) ? await sha256File(file) : null]);
  }
  return sha256String(JSON.stringify(entries));
}

export async function checkDependencies(root: string, id: string, config: BookConfig, expected?: string) {
  const receipt = receiptPath(root, id);
  const digest = await dependencies(root, config);
  if (
    (expected !== undefined && expected !== digest) ||
    ((await pathExists(receipt)) &&
      (await readJsonFile(receipt, z.object({ dependencyDigest: z.string() }))).dependencyDigest !== digest)
  ) {
    block('CONTEXT_DRIFT', 'Context dependencies changed. Rebuild the pack and stage again.');
  }
  return digest;
}

export async function chapterSnapshot(root: string, id: string) {
  const file = paths.chaptersDir + '/' + id + '.md';
  const abs = at(root, file);
  if (!(await pathExists(abs))) block('CHAPTER_PROSE_NOT_FOUND', 'Missing chapter ' + file);
  const bytes = await fs.readFile(abs);
  const body = parseMarkdownWithFrontmatter(bytes.toString('utf8'), undefined, file).body;
  return { file, body, contentHash: sha256String(bytes) };
}
// A quality override cannot authorize an edit whose byte ranges have not been verified.
export async function assertUnrestricted(root: string, id: string) {
  const permission = at(root, '.novel/edit-permissions/' + id + '.json');
  if (await pathExists(permission))
    block('EDIT_PERMISSION_REQUIRED', 'Restricted edit needs byte-range verification');
}
export async function candidate(root: string, id: string, config: BookConfig, gate?: GateRecord) {
  const staging = at(root, paths.stagingDir + '/' + id + '.delta.json');
  if (!(await pathExists(staging))) block('STAGING_DELTA_NOT_FOUND', 'No staging delta for ' + id);
  if (!gate?.submission || gate.targetId !== id || gate.targetType !== 'chapter')
    block('REVIEW_REQUIRED', 'Stage a fresh version before review');
  const snapshot = await chapterSnapshot(root, id);
  if (gate.sourceHashes[snapshot.file] !== snapshot.contentHash)
    block('SOURCE_HASH_DRIFT', 'Chapter changed since staging');
  const bytes = await fs.readFile(staging);
  const deltaHash = sha256String(bytes);
  if (deltaHash !== gate.submission.deltaHash) block('DELTA_DRIFT', 'Staged Delta changed since submission');
  const delta = StateDeltaSchema.parse(JSON.parse(bytes.toString('utf8')));
  if (delta.chapterId !== id || delta.sourceHashes[snapshot.file] !== snapshot.contentHash)
    block('SOURCE_HASH_DRIFT', 'Chapter and staging hashes do not match');
  await assertUnrestricted(root, id);
  const dependencyDigest = await checkDependencies(root, id, config, gate.submission.dependencyDigest);
  return { ...snapshot, delta, deltaHash, dependencyDigest, submissionId: gate.submission.id };
}
export type Candidate = Awaited<ReturnType<typeof candidate>>;
