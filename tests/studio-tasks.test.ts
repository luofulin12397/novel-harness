import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256String } from '../src/storage/index.js';
import { writeEditorNotes } from '../src/studio/notes.js';
import { cancelTask, listTasks, reconcileTask, startTask, TaskConflict } from '../src/studio/tasks.js';

describe('Studio simulated tasks', () => {
  let root: string;
  let copy: string;
  const baselineHash = sha256String('chapter');
  const request = (mode: 'normal' | 'lost-receipt' = 'normal') => ({
    requestId: randomUUID(), chapterId: 'ch-001', noteId: 'note-1', baselineHash, mode,
  });
  const studio = () => path.join(root, '.novel/studio');
  const action = (taskId: string) => ({ taskId });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-tasks-'));
    copy = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-tasks-copy-'));
    await fs.mkdir(path.join(root, 'chapters'));
    await fs.writeFile(path.join(root, 'chapters/ch-001.md'), 'chapter');
    await writeEditorNotes(root, [{
      id: 'note-1', chapterId: 'ch-001', quote: 'chapter', note: 'revise',
      status: 'open', createdAt: new Date().toISOString(),
    }]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all([root, copy].map(dir => fs.rm(dir, { recursive: true, force: true })));
  });

  it('deduplicates concurrent requests and conflicts with altered or competing requests', async () => {
    const input = request();
    const [first, second] = await Promise.all([startTask(root, input), startTask(root, input)]);
    expect(second.taskId).toBe(first.taskId);
    expect(await listTasks(root)).toMatchObject([{ taskId: first.taskId, state: 'running' }]);
    expect((await fs.readdir(path.join(studio(), 'task-receipts'))).length).toBe(1);
    await expect(startTask(root, { ...input, mode: 'lost-receipt' })).rejects.toBeInstanceOf(TaskConflict);
    await expect(startTask(root, request())).rejects.toBeInstanceOf(TaskConflict);
  });

  it('accepts only the current original and an open note of that chapter', async () => {
    await expect(startTask(root, { ...request(), additional: true })).rejects.toThrow();
    await expect(startTask(root, { ...request(), requestId: 'no' })).rejects.toThrow();
    await expect(startTask(root, { ...request(), chapterId: '../other' })).rejects.toThrow();
    await expect(startTask(root, { ...request(), baselineHash: '0'.repeat(64) })).rejects.toBeInstanceOf(TaskConflict);
    await expect(startTask(root, { ...request(), noteId: 'absent' })).rejects.toBeInstanceOf(TaskConflict);
    expect(await listTasks(root)).toEqual([]);
  });

  it('holds lost receipts for explicit reconciliation even after completion time', async () => {
    const input = request('lost-receipt');
    const task = await startTask(root, input);
    expect(task).toMatchObject({ state: 'unknown', runId: null });
    expect(task.note).toContain('核对');
    await expect(cancelTask(root, action(task.taskId))).rejects.toBeInstanceOf(TaskConflict);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12_000);
    expect((await listTasks(root))[0]?.state).toBe('unknown');
    expect((await startTask(root, input)).taskId).toBe(task.taskId);
    const recovered = await reconcileTask(root, action(task.taskId));
    expect(recovered.state).toBe('completed');
    expect(recovered.runId).toBeTruthy();
  });

  it('derives elapsed completion from the durable receipt after module reload', async () => {
    const task = await startTask(root, request());
    expect(task.state).toBe('running');
    vi.resetModules();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12_000);
    const restarted = await import('../src/studio/tasks.js');
    expect(await restarted.listTasks(root)).toMatchObject([{ taskId: task.taskId, state: 'completed' }]);
  });

  it('persists confirmed cancellation and permits a subsequent task', async () => {
    const task = await startTask(root, request());
    expect(await cancelTask(root, action(task.taskId))).toMatchObject({ state: 'cancelled' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12_000);
    expect((await listTasks(root))[0]?.state).toBe('cancelled');
    expect(await startTask(root, request())).toMatchObject({ state: 'running' });
  });

  it('leaves accepted dispatch intent recoverable when updating its record fails', async () => {
    const rename = fs.rename;
    let ledgerWrites = 0;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('tasks.json') && ++ledgerWrites === 2) throw new Error('injected final write failure');
      return rename(from, to);
    });
    const input = request();
    await expect(startTask(root, input)).rejects.toThrow();
    vi.restoreAllMocks();
    const [unknown] = await listTasks(root);
    expect(unknown?.state).toBe('unknown');
    expect(await startTask(root, input)).toMatchObject({ taskId: unknown!.taskId });
    expect(await reconcileTask(root, action(unknown!.taskId))).toMatchObject({ state: 'running' });
  });

  it('prevents two independent service instances from dispatching different keys for the same note', async () => {
    vi.resetModules();
    const second = await import('../src/studio/tasks.js');
    const results = await Promise.allSettled([startTask(root, request()), second.startTask(root, request())]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(await listTasks(root)).toHaveLength(1);
    expect(await fs.readdir(path.join(studio(), 'task-receipts'))).toHaveLength(1);
  });

  it('sends no simulated work if saving the intent fails', async () => {
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('tasks.json')) throw new Error('injected intent write failure');
      return rename(from, to);
    });
    await expect(startTask(root, request())).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await listTasks(root)).toEqual([]);
    await expect(fs.readdir(path.join(studio(), 'task-receipts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not redispatch when no receipt can be confirmed', async () => {
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).includes('task-receipts')) throw new Error('injected receipt write failure');
      return rename(from, to);
    });
    const input = request();
    const task = await startTask(root, input);
    vi.restoreAllMocks();
    expect(task.state).toBe('unknown');
    expect(await reconcileTask(root, action(task.taskId))).toMatchObject({ state: 'unknown' });
    expect(await startTask(root, input)).toMatchObject({ taskId: task.taskId, state: 'unknown' });
    expect(await fs.readdir(path.join(studio(), 'task-receipts'))).toHaveLength(0);
  });

  it('cannot cancel an elapsed run', async () => {
    const task = await startTask(root, request());
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12_000);
    await expect(cancelTask(root, action(task.taskId))).rejects.toBeInstanceOf(TaskConflict);
    expect((await listTasks(root))[0]?.state).toBe('completed');
  });

  it('rejects a copied workspace with identical chapters and receipts', async () => {
    const task = await startTask(root, request());
    await fs.cp(root, copy, { recursive: true });
    await expect(listTasks(copy)).rejects.toBeInstanceOf(TaskConflict);
    await expect(reconcileTask(copy, action(task.taskId))).rejects.toBeInstanceOf(TaskConflict);
    await expect(startTask(copy, request())).rejects.toBeInstanceOf(TaskConflict);
  });
});