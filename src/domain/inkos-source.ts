import fs from 'node:fs/promises';
import path from 'node:path';
import { EXIT_VALIDATION_ERROR, NovelError } from '../errors.js';
import { isPathInside, resolveWithinBookRoot, sha256String } from '../storage/index.js';

export function invalid(code: string, message: string): never {
  throw new NovelError(code, EXIT_VALIDATION_ERROR, message);
}

async function stat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return undefined;
  }
}

export async function locate(input: string) {
  const dir = await fs.realpath(input);
  const direct = await stat(path.join(dir, 'book.json'));
  const nested = path.join(dir, 'source');
  if ((await stat(nested))?.isSymbolicLink()) invalid('SOURCE_LINK', nested);
  const inner = await stat(path.join(nested, 'book.json'));
  if (direct && inner) invalid('AMBIGUOUS_SOURCE', dir);
  if (inner && (await stat(path.join(dir, 'work.json')))?.isFile()) return { work: dir, root: nested };
  if (!direct?.isFile()) invalid('INVALID_SOURCE', 'Expected book.json or work.json + source/book.json');
  const parent = path.dirname(dir);
  const outer = path.basename(dir) === 'source' && (await stat(path.join(parent, 'work.json')))?.isFile();
  if (outer && (await stat(path.join(parent, 'book.json')))) invalid('AMBIGUOUS_SOURCE', parent);
  return { work: outer ? parent : dir, root: dir };
}

export async function destination(work: string, output?: string) {
  const target = path.resolve(output ?? work + '-harness');
  const parent = await fs.realpath(path.dirname(target));
  const out = path.join(parent, path.basename(target));
  if (isPathInside(work, out) || isPathInside(out, work)) invalid('SOURCE_OVERLAP', out);
  if (await stat(out)) invalid('TARGET_OCCUPIED', out);
  return out;
}

const fixed = [
  'book.json',
  'chapters/index.json',
  'story/prewriting/state.json',
  ...[
    'author_intent.md',
    'brief.md',
    'current_focus.md',
    'book_rules.json',
    'book_rules.md',
    'worldview.md',
    'style_guide.md',
    'current_state.md',
    'pending_hooks.md',
    'chapter_summaries.md',
    'outline/story_frame.md',
    'outline/volume_map.md',
    'state/manifest.json',
    'state/current_state.json',
    'state/hooks.json',
    'state/chapter_summaries.json',
  ].map((name) => 'story/' + name),
];

export async function snapshot(root: string, work = root) {
  const files = new Map<string, Buffer>();
  if (work !== root) {
    const wrapper = resolveWithinBookRoot(work, 'work.json');
    if (!(await stat(wrapper))?.isFile()) invalid('INVALID_WRAPPER', wrapper);
    files.set('work.json', await fs.readFile(wrapper));
  }
  async function checked(rel: string) {
    const file = resolveWithinBookRoot(root, rel);
    const info = await stat(file);
    if (info?.isSymbolicLink()) invalid('SOURCE_LINK', rel);
    return info;
  }
  async function read(rel: string) {
    const info = await checked(rel);
    if (!info) return;
    if (!info.isFile()) invalid('INVALID_ASSET', rel);
    files.set(rel, await fs.readFile(path.join(root, rel)));
  }
  async function walk(dir: string, match: RegExp, recursive = false) {
    if (!(await checked(dir))) return;
    for (const name of (await fs.readdir(path.join(root, dir))).sort()) {
      if (/^(\.|runtime$|memory\.db)|\.backup-/.test(name)) continue;
      const rel = dir + '/' + name;
      if (recursive && (await checked(rel))?.isDirectory()) await walk(rel, match, true);
      else if (match.test(name)) await read(rel);
    }
  }
  for (const dir of ['chapters', 'story', 'story/state', 'story/prewriting', 'story/outline'])
    await checked(dir);
  for (const rel of fixed) await read(rel);
  await walk('chapters', /^\d+_.+\.md$/);
  await walk('story/outline', /^volume-\d+\.md$/);
  await walk('story/roles', /\.md$/, true);
  const sources = Object.fromEntries([...files].map(([file, data]) => [file, sha256String(data)]));
  return { files, sources };
}

export type Source = Awaited<ReturnType<typeof snapshot>>;
