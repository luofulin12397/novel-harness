import path from 'node:path';
import { z } from 'zod';
import {
  atomicWriteFile,
  sha256String,
  serializeMarkdownWithFrontmatter as markdown,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { invalid, type Source } from './inkos-source.js';

export function text(source: Source, rel: string) {
  return source.files.get(rel)?.toString('utf8').replace(/\r\n?/g, '\n') ?? '';
}

export async function convertPlanning(root: string, source: Source, title: string) {
  const write = (rel: string, data: string) => atomicWriteFile(path.join(root, rel), data);
  const worldview = text(source, 'story/worldview.md');
  const [core = '', ...extensions] = worldview.split(/^##[ \t]+Extended Worldbuilding[ \t]*$/m);
  const heading = /^##[ \t]+Core Axioms[ \t]*$/m.exec(core);
  const body = (heading ? core.slice(heading.index + heading[0].length) : core).trim();
  if (body) {
    // The Markdown helper inserts a separator LF. It isn't part of the InkOS block.
    await write(
      'canon/axioms/core.md',
      markdown({ id: 'axiom:core', type: 'axiom', name: 'Core Axioms' }, '').slice(0, -1) + body,
    );
  }
  if (extensions.length)
    await write(
      'reference/worldview.md',
      '## Extended Worldbuilding' + extensions.join('## Extended Worldbuilding'),
    );
  await write(WORKSPACE_PATHS.styleGuide, text(source, 'story/style_guide.md'));

  const roles = new Set<string>();
  for (const file of source.files.keys()) {
    if (!file.startsWith('story/roles/')) continue;
    const name = path.basename(file, '.md').normalize().trim();
    if (!name || roles.has(name)) invalid('DUPLICATE_ROLE', file);
    roles.add(name);
    await write(
      'canon/entities/role-' + roles.size + '.md',
      markdown(
        {
          type: 'character',
          id: 'char:' + name,
          name,
        },
        text(source, file),
      ),
    );
  }

  const volumes = new Map<number, { title: string; body: string; detail?: string }>();
  const map = text(source, 'story/outline/volume_map.md');
  for (const section of map.split(/(?=^##\s+第\d+卷)/m)) {
    const match = /^##[ \t]+第(\d+)卷(.*)/.exec(section);
    if (!match) continue;
    const n = Number(match[1]);
    if (volumes.has(n)) invalid('DUPLICATE_VOLUME', match[0]);
    volumes.set(n, { title: match[0].slice(3).trim(), body: section });
  }
  for (const file of source.files.keys()) {
    const match = /^story\/outline\/volume-(\d+)\.md$/.exec(file);
    if (!match) continue;
    const n = Number(match[1]);
    const v = volumes.get(n);
    if (v?.detail !== undefined) invalid('DUPLICATE_VOLUME', file);
    volumes.set(n, { title: v?.title ?? '第' + n + '卷', body: v?.body ?? '', detail: text(source, file) });
  }

  const parts: string[] = [];
  const events = new Set<string>();
  const eventHashes: Record<string, string> = {};
  for (const [n, volume] of [...volumes].sort(([a], [b]) => a - b)) {
    const partId = 'part-' + String(n).padStart(2, '0');
    parts.push(partId);
    const ids: string[] = [];
    for (const section of (volume.detail ?? '').split(/(?=^##[ \t]+V\d+-E\d+)/m)) {
      const match = /^##[ \t]+(V\d+-E\d+)[ \t·]*(.*)/.exec(section);
      if (!match) continue;
      const id = match[1]!;
      if (events.has(id)) invalid('DUPLICATE_EVENT', id);
      events.add(id);
      ids.push(id);
      const suggested = field(section, '建议章幅');
      const eventFile = 'outline/events/' + id + '.md';
      const rendered = markdown(
        {
          id,
          type: 'event',
          partId,
          title: match[2]?.trim() || id,
          preconditions: [],
          postconditions: [],
          turn: field(section, '关键转折'),
          consequence: field(section, '不可逆后果'),
          pacingBeat: field(section, '节奏与情绪节拍'),
          suggestedChapters: suggested && /^\d+$/.test(suggested) ? Number(suggested) : suggested,
        },
        section,
      );
      eventHashes[eventFile] = sha256String(rendered);
      await write(eventFile, rendered);
    }
    const bounds = /弹性章数预算[*：: \t]*(\d+)\s*[-–—~至]\s*(\d+)/.exec(volume.body || volume.detail || '');
    await write(
      'outline/parts/' + partId + '.md',
      markdown(
        {
          id: partId,
          type: 'part',
          title: volume.title,
          events: ids,
          arcGoal: field(volume.body, '戏剧目的') ?? volume.title,
          climax: field(volume.body, '不可逆终点状态') ?? volume.title,
          ...(bounds ? { minChapters: Number(bounds[1]), maxChapters: Number(bounds[2]) } : {}),
        },
        volume.body,
      ),
    );
  }
  await write(WORKSPACE_PATHS.bookOutline, markdown({ id: 'book', type: 'book', title, parts }, ''));
  return { parts: parts.length, events: events.size, roles: roles.size, eventHashes };
}

function field(section: string, label: string) {
  return new RegExp(label + '[*：: \\t]*([^\\n]+)').exec(section)?.[1]?.trim() || undefined;
}

export const Index = z.array(
  z.object({
    number: z.number().int().positive(),
    title: z.string().min(1),
    pendingStateProjection: z
      .object({
        status: z.string(),
        lastAppliedChapter: z.number().int().optional(),
      })
      .passthrough()
      .nullish(),
  }),
);
