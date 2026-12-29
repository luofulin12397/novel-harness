import fs from 'node:fs/promises';
import { sha256File } from '../src/index.js';
import { invoke } from './review-helper.js';

export async function authorizeRevision(root: string, id: string, next?: string) {
  const file = root + '/chapters/' + id + '.md';
  const end = (await fs.stat(file)).size;
  const locked = await invoke(
    root,
    'edit-permission',
    'lock',
    '--chapter',
    id,
    '--baseline-hash',
    await sha256File(file),
    '--ranges',
    JSON.stringify([[0, end]]),
    '--actor',
    'fixture author',
    '--reason',
    'Revise chapter for replay',
  );
  if (locked.code) throw Error(JSON.stringify(locked.data));
  if (next === undefined) return;
  await fs.writeFile(locked.data.candidatePath, next);
  const result = await invoke(
    root,
    'edit-permission',
    'verify',
    '--chapter',
    id,
    '--replacements',
    JSON.stringify([{ start: 0, end, text: next }]),
  );
  if (result.code) throw Error(JSON.stringify(result.data));
}
