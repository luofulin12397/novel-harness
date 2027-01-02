const encoder = new TextEncoder();

export interface ProseRun {
  text: string;
  offset: number;
  tag?: 'strong' | 'em' | 'code';
}

export interface ProseParagraph {
  zh: boolean;
  runs: ProseRun[];
}

export interface ByteSelectionResult {
  quote: string;
  selection: {
    baselineHash: string;
    start: number;
    end: number;
  };
}

/**
 * Parse chapter Markdown into rendered paragraph runs while preserving each run's
 * exact UTF-16 character offset in the original source string.
 */
export function parseProseBlocks(text: string): ProseParagraph[] {
  const body = text
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
    .replace(/^#\s+.*\r?\n?/, '');
  let cursor = text.length - body.length;
  const paragraphs: ProseParagraph[] = [];

  for (const paragraph of body.split(/\r?\n\s*\r?\n/)) {
    if (!paragraph) continue;
    const base = text.indexOf(paragraph, cursor);
    cursor = base + paragraph.length;
    const runs: ProseRun[] = [];
    const pushRun = (value: string, at: number, tag?: 'strong' | 'em' | 'code') => {
      if (!value) return;
      runs.push(tag ? { text: value, offset: base + at, tag } : { text: value, offset: base + at });
    };
    let pos = 0;
    for (const m of paragraph.matchAll(/\*\*([^*]+)\*\*|\*([^*]+)\*|\x60([^\x60]+)\x60/g)) {
      pushRun(paragraph.slice(pos, m.index), pos);
      pushRun(
        m[1] || m[2] || m[3]!,
        m.index! + (m[1] ? 2 : 1),
        m[1] ? 'strong' : m[2] ? 'em' : 'code',
      );
      pos = m.index! + m[0].length;
    }
    pushRun(paragraph.slice(pos), pos);
    paragraphs.push({
      zh: /^[\s「『“]*\p{Script=Han}/u.test(paragraph),
      runs,
    });
  }
  return paragraphs;
}

/**
 * Convert a UTF-16 selection span [a, b) in `source` into exact UTF-8 byte offsets
 * bound to `baselineHash`.
 */
export function resolveByteSelection(
  source: string,
  a: number,
  b: number,
  baselineHash: string,
): ByteSelectionResult | undefined {
  if (a < 0 || b <= a || b > source.length) return undefined;
  const quote = source.slice(a, b);
  if (!quote.trim()) return undefined;
  const lo = encoder.encode(source.slice(0, a)).length;
  return {
    quote,
    selection: {
      baselineHash,
      start: lo,
      end: lo + encoder.encode(quote).length,
    },
  };
}
