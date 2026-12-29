import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson, resolveWithinBookRoot } from '../storage/index.js';

export interface StudioEditorNote {
  id: string;
  chapterId: string;
  quote: string;
  note: string;
  status: 'open' | 'resolved';
  createdAt: string;
}

function notesPath(bookRoot: string): string {
  return resolveWithinBookRoot(path.resolve(bookRoot), '.novel/studio-notes.json');
}

export async function readEditorNotes(bookRoot: string): Promise<StudioEditorNote[]> {
  try {
    const data = JSON.parse(await fs.readFile(notesPath(bookRoot), 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError) return [];
    throw err;
  }
}

export async function writeEditorNotes(bookRoot: string, notes: StudioEditorNote[]): Promise<void> {
  await atomicWriteJson(notesPath(bookRoot), notes);
}
