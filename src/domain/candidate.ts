import { draftScope } from './prewrite-state.js';
import { chapterBytes } from './edit-permission.js';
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

export async function dependencies(root: string, config: BookConfig, id: string) {
  const scope = await draftScope(root, id);
  // Approved plans already bind their Part and Event files. A future wave can expand independently.
  const outline = scope
    ? [paths.bookOutline, ...(await listMarkdownFiles(root, paths.chaptersOutlineDir))]
    : await listMarkdownFiles(root, 'outline');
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
    ...outline,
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
  if (scope) entries.push(['prewrite', scope.version]);
  return { dependencyDigest: sha256String(JSON.stringify(entries)), scope };
}

export async function checkDependencies(root: string, id: string, config: BookConfig, expected?: string) {
  const receipt = receiptPath(root, id);
  const result = await dependencies(root, config, id);
  const digest = result.dependencyDigest;
  if (
    (expected !== undefined && expected !== digest) ||
    ((await pathExists(receipt)) &&
      (await readJsonFile(receipt, z.object({ dependencyDigest: z.string() }))).dependencyDigest !== digest)
  ) {
    block('CONTEXT_DRIFT', 'Context dependencies changed. Rebuild the pack and stage again.');
  }
  return result;
}

export async function chapterSnapshot(root: string, id: string, forSubmission = false) {
  const source = await chapterBytes(root, id, forSubmission);
  const body = parseMarkdownWithFrontmatter(source.bytes.toString('utf8'), undefined, source.file).body;
  return { ...source, body, contentHash: sha256String(source.bytes) };
}

export async function candidate(root: string, id: string, config: BookConfig, gate?: GateRecord) {
  const staging = at(root, paths.stagingDir + '/' + id + '.delta.json');
  if (!(await pathExists(staging))) block('STAGING_DELTA_NOT_FOUND', 'No staging delta for ' + id);
  if (!gate?.submission || gate.targetId !== id || gate.targetType !== 'chapter')
    block('REVIEW_REQUIRED', 'Stage a fresh version before review');
  const snapshot = await chapterSnapshot(root, id, true);
  if (gate.sourceHashes[snapshot.file] !== snapshot.contentHash)
    block('SOURCE_HASH_DRIFT', 'Chapter changed since staging');
  const bytes = await fs.readFile(staging);
  const deltaHash = sha256String(bytes);
  if (deltaHash !== gate.submission.deltaHash) block('DELTA_DRIFT', 'Staged Delta changed since submission');
  const delta = StateDeltaSchema.parse(JSON.parse(bytes.toString('utf8')));
  if (delta.chapterId !== id || delta.sourceHashes[snapshot.file] !== snapshot.contentHash)
    block('SOURCE_HASH_DRIFT', 'Chapter and staging hashes do not match');
  const { dependencyDigest, scope } = await checkDependencies(
    root,
    id,
    config,
    gate.submission.dependencyDigest,
  );
  return { ...snapshot, scope, delta, deltaHash, dependencyDigest, submissionId: gate.submission.id };
}
export type Candidate = Awaited<ReturnType<typeof candidate>>;
