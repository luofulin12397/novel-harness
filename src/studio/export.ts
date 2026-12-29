import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { countProseWords } from '../domain/lint.js';
import { parseMarkdownWithFrontmatter, resolveWithinBookRoot } from '../storage/index.js';

export async function readTextOptional(absPath: string): Promise<string> {
  try {
    return await fs.readFile(absPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

export async function listFiles(dirPath: string, ext: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith(ext))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export function extractHeadingTitle(markdown: string, fallback: string): string {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match?.[1]?.trim() || fallback;
}

// Share the manuscript with the snapshot without loading reviews, notes or the timeline for export.
export async function readManuscript(bookRoot: string) {
  const root = path.resolve(bookRoot);
  const at = (rel: string) => resolveWithinBookRoot(root, rel);
  const bookRaw = (parseYaml(await readTextOptional(at('book.yaml'))) ?? {}) as Record<string, unknown>;
  // Load chapter outlines
  const chapterOutlineFiles = await listFiles(at('outline/chapters'), '.md');
  const chapterOutlines = new Map<string, { frontmatter: Record<string, unknown>; body: string }>();
  for (const file of chapterOutlineFiles) {
    const raw = await readTextOptional(at(`outline/chapters/${file}`));
    const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, file);
    const id = String(parsed.frontmatter.id || file.replace(/\.md$/, ''));
    chapterOutlines.set(id, { frontmatter: parsed.frontmatter, body: parsed.body.trim() });
  }

  // Load chapters
  const chapterFiles = await listFiles(at('chapters'), '.md');
  const chapters = [];
  for (const file of chapterFiles) {
    const abs = at(`chapters/${file}`);
    const [raw, stat] = await Promise.all([readTextOptional(abs), fs.stat(abs)]);
    const id = file.replace(/\.md$/, '');
    const outline = chapterOutlines.get(id) ?? null;
    const outlineTitle = outline?.frontmatter?.title ? String(outline.frontmatter.title) : '';
    const proseBody = parseMarkdownWithFrontmatter(raw).body;
    chapters.push({
      id,
      title: extractHeadingTitle(raw, outlineTitle || id),
      wordCount: countProseWords(proseBody),
      outline,
      prose: raw,
      updatedAt: stat.mtime.toISOString(),
    });
  }

  return {
    bookRaw,
    id: String(bookRaw.id || path.basename(root)),
    title: String(bookRaw.title || path.basename(root)),
    chapters,
    totalWords: chapters.reduce((sum, ch) => sum + ch.wordCount, 0),
  };
}

export async function buildExportDocument(
  bookRoot: string,
  format: 'txt' | 'md',
): Promise<{ filename: string; content: string; contentType: string }> {
  const snap = await readManuscript(bookRoot);
  const safeTitle = snap.title.replace(/[/\\:*?"<>|]/g, '_') || snap.id;
  if (format === 'md') {
    const parts = [
      `# ${snap.title}\n`,
      `> 累计 ${snap.chapters.length} 章 · ${snap.totalWords.toLocaleString('zh-CN')} 字 · 导出时间 ${new Date().toISOString()}\n`,
      ...snap.chapters.map((c) => c.prose.trim()),
    ];
    return {
      filename: `${safeTitle}.md`,
      content: parts.join('\n\n---\n\n') + '\n',
      contentType: 'text/markdown; charset=utf-8',
    };
  }
  const txtChapters = snap.chapters.map((c) => {
    const body = c.prose
      .replace(/^---[\s\S]*?---\r?\n?/, '')
      .replace(/^#\s+.*\r?\n?/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    return `${c.title}\n\n${body}`;
  });
  const header = `${snap.title}\n共 ${snap.chapters.length} 章 · ${snap.totalWords} 字\n========================================\n\n`;
  return {
    filename: `${safeTitle}.txt`,
    content: header + txtChapters.join('\n\n\n') + '\n',
    contentType: 'text/plain; charset=utf-8',
  };
}
