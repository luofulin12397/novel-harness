import fs from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { buildContextPack, getWorkspaceStatus, reviewChapter } from '../domain/index.js';
import { editPermission } from '../domain/edit-permission.js';
import { revisionHandoff } from '../studio/review.js';
import { readStagedProse } from '../domain/review.js';
import { replacementsSchema } from '../domain/edit-ranges.js';
import { assertValidWorkspace, resolveWithinBookRoot, sha256String } from '../storage/index.js';
import { readEditorNotes } from '../studio/notes.js';
import { isNovelError } from '../errors.js';

const chapterId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const version = { chapterId, permissionId: z.string().uuid(), baselineHash: hash, candidateHash: hash };

function receipt(result: Awaited<ReturnType<typeof editPermission>>) {
  const { permissionId, baselineHash, ranges, contentHash, verified } = result;
  return { permissionId, baselineHash, ranges, candidateHash: contentHash ?? baselineHash, verified };
}

export async function createNovelMcp(book: string, readerChapter?: string) {
  const root = await fs.realpath(book);
  await assertValidWorkspace(root);
  const server = new McpServer({ name: 'novel-harness', version: '0.1.0' });

  function tool<S extends z.ZodRawShape>(
    name: string, description: string, readOnlyHint: boolean, shape: S,
    run: (input: z.output<z.ZodObject<S>>) => Promise<unknown>,
  ) {
    const inputSchema = z.object(shape).strict();
    server.registerTool(name, {
      description, inputSchema, annotations: { readOnlyHint, openWorldHint: false },
    }, async (input) => {
      try {
        const data = await run(input);
        return { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (error) {
        const message = isNovelError(error) ? error.code + ': ' + error.message :
          error instanceof Error ? error.message : 'Operation failed';
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    });
  }

  // 单章读者进程不注册通用工具。校验失败时也不返回可能包含设定或文件内容的错误详情。
  if (readerChapter !== undefined) {
    const id = chapterId.parse(readerChapter);
    tool('getReviewStatus', '只读取指定章节的已暂存正文及版本编号。', true,
      {chapterId:z.literal(id).optional(),view:z.literal('reader').optional()}, async () => {
        try { return await readStagedProse(root,id); }
        catch { throw new Error('READER_COPY_UNAVAILABLE: 请协调者核对暂存及依赖。'); }
      });
    return server;
  }

  tool('getBookStatus', '查看当前书籍进度和门禁。', true, {}, () => getWorkspaceStatus(root));
  tool('listEditorNotes', '列出作者批注及选区授权。', true, {}, () => readEditorNotes(root));
  tool('readChapter', '读取正式章节完整 Markdown 和 SHA-256，偏移按 UTF-8 字节计算。', true,
    { chapterId }, async ({ chapterId }) => {
      const bytes = await fs.readFile(resolveWithinBookRoot(root, 'chapters/' + chapterId + '.md'));
      return { chapterId, text: bytes.toString('utf8'), baselineHash: sha256String(bytes) };
    });
  tool('getReviewStatus', '默认查看审稿记录。独立读者使用 view=reader，只读取已暂存正文与版本编号。', true,
    { chapterId, view: z.enum(['reader','status']).optional() },
    ({ chapterId, view }) => view === 'reader' ? readStagedProse(root,chapterId)
      : reviewChapter(root, 'status', { chapter: chapterId }));
  tool('getRevisionStatus', '读取授权、候选、差异、待暂存的 choiceId 和已暂存的 submissionId。无活跃修订时返回 null。', true,
    { chapterId }, ({ chapterId }) => revisionHandoff(root, chapterId));

  tool('buildChapterContext', '构建创作上下文并写入依赖摘要凭据。', false, { chapterId },
    ({ chapterId }) => buildContextPack(root, { chapterId }));
  tool('lockRevisionPermission', '仅使用 Studio 作者已明确授权的未解决批注锁定选区。', false,
    { chapterId, noteId: z.string().min(1), baselineHash: hash }, async ({ chapterId, noteId, baselineHash }) => {
      return receipt(await editPermission(root, 'lock', async () => {
        const note = (await readEditorNotes(root)).find(n => n.id === noteId && n.chapterId === chapterId);
        if (!note?.grant || note.status !== 'open' || note.grant.baselineHash !== baselineHash)
          throw new Error('EDIT_PERMISSION_REQUIRED: missing or stale author grant');
        return {
          chapter: chapterId, baselineHash, ranges: note.grant.ranges, reauthorize: note.grant.reauthorize,
          actor: 'studio-author', reason: noteId + ' ' + note.note,
        };
      }));
    });
  tool('writeRevisionCandidate', '按完整基线的 UTF-8 半开字节区间替换，提交全量替换列表。仅写候选。', false,
    { ...version, replacements: replacementsSchema.min(1) }, async ({ chapterId, ...options }) =>
      receipt(await editPermission(root, 'write', { chapter: chapterId, ...options })));
  tool('verifyRevisionCandidate', '核验授权、版本、保护区及候选内容。', false,
    version, async ({ chapterId, ...options }) =>
      receipt(await editPermission(root, 'verify', { chapter: chapterId, ...options })));
  tool('recordReviewFinding', '登记意见会撤销旧批准。提供唯一引文或行号，并用读稿时的 expectedContentHash 和 expectedSubmissionId 防止错版。', false, {
    expectedContentHash: hash.optional(), expectedSubmissionId: z.string().uuid().nullable().optional(),
    chapterId, dimension: z.enum(['reader', 'consistency', 'delta']),
    severity: z.enum(['blocking', 'warning', 'info']), message: z.string().trim().min(1),
    quote: z.string().optional(), lines: z.string().optional(),
  }, ({ chapterId, ...options }) => reviewChapter(root, 'record', { chapter: chapterId, ...options }));
  return server;
}

export async function startMcp(book: string, readerChapter?: string) {
  const server = await createNovelMcp(book, readerChapter);
  await server.connect(new StdioServerTransport());
}
