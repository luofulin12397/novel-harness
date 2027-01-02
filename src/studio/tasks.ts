import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { z } from 'zod';
import { assertSafeId, atomicWriteJson, resolveWithinBookRoot, sha256File, withWorkspaceLock } from '../storage/index.js';
import { readEditorNotes } from './notes.js';

const Uuid = z.string().uuid();
const Request = z.object({
  requestId: Uuid,
  chapterId: z.string().min(1),
  noteId: z.string().min(1),
  baselineHash: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(['normal', 'lost-receipt']),
}).strict();
const Action = z.object({ taskId: Uuid }).strict();
const Task = Request.extend({
  taskId: Uuid,
  state: z.enum(['dispatching', 'running', 'unknown', 'completed', 'cancelled']),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  runId: Uuid.nullable(),
  note: z.string(),
});
const Ledger = z.object({
  workspace: z.string(),
  tasks: z.array(z.object({ task: Task, instruction: z.string() })),
});
const Receipt = z.object({
  workspace: z.string(),
  taskId: Uuid,
  runId: Uuid,
  finishAt: z.number().int().safe(),
  cancelledAt: z.number().int().safe().nullable(),
});

export type StudioTask = z.infer<typeof Task>;
type TaskLedger = z.infer<typeof Ledger>;
type SimulatedReceipt = z.infer<typeof Receipt>;

export class TaskConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskConflict';
  }
}

const ACTIVE_STATES = new Set<StudioTask['state']>(['dispatching', 'running', 'unknown']);
const now = () => new Date(Date.now()).toISOString();
const ledgerPath = (root: string) => resolveWithinBookRoot(root, '.novel/studio/tasks.json');
const receiptPath = (root: string, taskId: string) =>
  resolveWithinBookRoot(root, '.novel/studio/task-receipts/' + taskId + '.json');

async function readOptional<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function readLedger(root: string): Promise<TaskLedger> {
  const ledger = await readOptional(ledgerPath(root), Ledger);
  if (ledger && ledger.workspace !== root) {
    throw new TaskConflict('任务记录属于另一工作区，请核对书籍绑定。');
  }
  return ledger ?? { workspace: root, tasks: [] };
}

async function readReceipt(root: string, task: StudioTask): Promise<SimulatedReceipt | null> {
  const receipt = await readOptional(receiptPath(root, task.taskId), Receipt);
  if (receipt && (receipt.workspace !== root || receipt.taskId !== task.taskId ||
      (task.runId !== null && receipt.runId !== task.runId))) {
    throw new TaskConflict('模拟运行凭据与本任务不符，请核对工作区。');
  }
  return receipt;
}

async function saveLedger(root: string, ledger: TaskLedger) {
  await atomicWriteJson(ledgerPath(root), ledger);
}

function changeState(task: StudioTask, state: StudioTask['state'], note: string, runId = task.runId): boolean {
  if (task.state === state && task.note === note && task.runId === runId) return false;
  Object.assign(task, { state, note, runId, updatedAt: now() });
  return true;
}

const unknownNote = '模拟运行未收到回执，请点击「核对状态」。系统不会自动重派。';

function observeReceipt(task: StudioTask, receipt: SimulatedReceipt | null): boolean {
  if (!receipt) return changeState(task, 'unknown', unknownNote);
  if (receipt.cancelledAt !== null) {
    return changeState(task, 'cancelled', '模拟运行取消已确认。', receipt.runId);
  }
  if (Date.now() >= receipt.finishAt) {
    return changeState(task, 'completed', '模拟运行完成，未生成候选稿。', receipt.runId);
  }
  return changeState(task, 'running', '模拟运行中。', receipt.runId);
}

async function refresh(root: string, ledger: TaskLedger): Promise<boolean> {
  let changed = false;
  for (const { task } of ledger.tasks) {
    if (task.state === 'dispatching') {
      // 进程可能已发送任务但在记录回执前退出，必须等作者显式核对。
      changed = changeState(task, 'unknown', unknownNote) || changed;
    } else if (task.state === 'running') {
      changed = observeReceipt(task, await readReceipt(root, task)) || changed;
    }
  }
  return changed;
}

function findTask(ledger: TaskLedger, taskId: string): StudioTask {
  const task = ledger.tasks.find(record => record.task.taskId === taskId)?.task;
  if (!task) throw new TaskConflict('本工作区没有该任务。');
  return task;
}

export async function listTasks(bookRoot: string): Promise<StudioTask[]> {
  const root = await fs.realpath(bookRoot);
  return withWorkspaceLock(root, async () => {
    const ledger = await readLedger(root);
    if (await refresh(root, ledger)) await saveLedger(root, ledger);
    return ledger.tasks.map(record => record.task);
  });
}

export async function startTask(bookRoot: string, input: unknown): Promise<StudioTask> {
  const request = Request.parse(input);
  const chapterId = assertSafeId(request.chapterId, 'chapterId');
  if (chapterId !== request.chapterId || /[<>:"|?*\x00-\x1f]/.test(chapterId) || chapterId.endsWith('.') ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(chapterId)) {
    throw new Error('Invalid chapterId');
  }
  const root = await fs.realpath(bookRoot);
  const prepared = await withWorkspaceLock(root, async () => {
    const ledger = await readLedger(root);
    const existing = ledger.tasks.find(({ task }) => task.requestId === request.requestId)?.task;
    if (existing) {
      if (existing.chapterId !== request.chapterId || existing.noteId !== request.noteId ||
          existing.baselineHash !== request.baselineHash || existing.mode !== request.mode) {
        throw new TaskConflict('同一请求标识已用于其他任务。');
      }
      if (await refresh(root, ledger)) await saveLedger(root, ledger);
      return { task: existing, dispatch: false };
    }

    if (await refresh(root, ledger)) await saveLedger(root, ledger);
    if (ledger.tasks.some(({ task }) => task.chapterId === chapterId && task.noteId === request.noteId &&
        ACTIVE_STATES.has(task.state))) {
      throw new TaskConflict('该批注已有进行中或待核对任务。');
    }
    const originalHash = await sha256File(resolveWithinBookRoot(root, 'chapters/' + chapterId + '.md'))
      .catch(err => {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new TaskConflict('原文不存在。');
        throw err;
      });
    if (originalHash !== request.baselineHash) throw new TaskConflict('原文版本已变化，请刷新。');

    const note = (await readEditorNotes(root)).find(item => item.id === request.noteId &&
      item.chapterId === chapterId && item.status === 'open');
    if (!note) throw new TaskConflict('批注不存在、已关闭或不属于该章节。');
    if (note.selection && note.selection.baselineHash !== originalHash) {
      throw new TaskConflict('批注绑定的原文版本已变化，请重新选择。');
    }

    const timestamp = now();
    const task: StudioTask = {
      ...request, taskId: randomUUID(), state: 'dispatching',
      createdAt: timestamp, updatedAt: timestamp, runId: null,
      note: '模拟运行派单意图已记录，等待回执。',
    };
    ledger.tasks.push({ task, instruction: note.note });
    await saveLedger(root, ledger);
    return { task, dispatch: true };
  });
  if (!prepared.dispatch) return prepared.task;

  // 独立模拟运行端先持久化接单回执。即使工作台的回执记录写入失败，也能按任务号核对。
  const taskId = prepared.task.taskId;
  const receipt: SimulatedReceipt = {
    workspace: root, taskId, runId: randomUUID(), finishAt: Date.now() + 10_000, cancelledAt: null,
  };
  let receiptWritten = false;
  try {
    await atomicWriteJson(receiptPath(root, taskId), receipt);
    receiptWritten = true;
  } catch {
    // 接单写入结果不确定，保留原派单意图，禁止自动再次发送。
  }

  return withWorkspaceLock(root, async () => {
    const ledger = await readLedger(root);
    const task = findTask(ledger, taskId);
    if (task.state === 'dispatching' || task.state === 'unknown') {
      const changed = receiptWritten && task.mode === 'normal'
        ? observeReceipt(task, await readReceipt(root, task))
        : changeState(task, 'unknown', unknownNote);
      if (changed) await saveLedger(root, ledger);
    }
    return task;
  });
}

export async function reconcileTask(bookRoot: string, input: unknown): Promise<StudioTask> {
  const { taskId } = Action.parse(input);
  const root = await fs.realpath(bookRoot);
  return withWorkspaceLock(root, async () => {
    const ledger = await readLedger(root);
    const task = findTask(ledger, taskId);
    if (ACTIVE_STATES.has(task.state) && observeReceipt(task, await readReceipt(root, task))) {
      await saveLedger(root, ledger);
    }
    return task;
  });
}

export async function cancelTask(bookRoot: string, input: unknown): Promise<StudioTask> {
  const { taskId } = Action.parse(input);
  const root = await fs.realpath(bookRoot);
  return withWorkspaceLock(root, async () => {
    const ledger = await readLedger(root);
    const task = findTask(ledger, taskId);
    if (task.state === 'cancelled') return task;
    if (task.state !== 'running') throw new TaskConflict('当前状态无法确认取消，请先核对任务。');

    const receipt = await readReceipt(root, task);
    const timestamp = Date.now();
    if (!receipt || receipt.cancelledAt !== null || timestamp >= receipt.finishAt) {
      if (observeReceipt(task, receipt)) await saveLedger(root, ledger);
      if (receipt?.cancelledAt != null) return task;
      throw new TaskConflict('模拟运行已完成或无法确认取消，请刷新任务。');
    }
    receipt.cancelledAt = timestamp;
    await atomicWriteJson(receiptPath(root, taskId), receipt);
    observeReceipt(task, receipt);
    await saveLedger(root, ledger);
    return task;
  });
}
