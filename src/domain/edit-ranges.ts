import { isUtf8 } from 'node:buffer';
import { z } from 'zod';
import { NovelError, EXIT_GATE_BLOCK } from '../errors.js';

export function denyEdit(message: string, code = 'EDIT_OUT_OF_BOUNDS'): never {
  throw new NovelError(code, EXIT_GATE_BLOCK, message);
}

const offset = z.number().int().nonnegative().safe();
export const rangesSchema = z.array(z.tuple([offset, offset])).nonempty();
export const replacementsSchema = z.array(
  z.object({ start: offset, end: offset, text: z.string() }).strict(),
);
type Range = [number, number];

export function validateRanges(bytes: Buffer, input: unknown) {
  const parsed = rangesSchema.safeParse(input);
  if (!isUtf8(bytes) || !parsed.success)
    denyEdit('Expected UTF-8 and nonempty [start,end) byte ranges', 'INVALID_EDIT_RANGE');
  const boundary = (i: number) =>
    i === bytes.length ||
    (i < bytes.length && (bytes[i]! & 0xc0) !== 0x80 && !(bytes[i - 1] === 13 && bytes[i] === 10));
  let cursor = 0;
  for (const [start, end] of parsed.data) {
    if (start < cursor || start >= end || !boundary(start) || !boundary(end)) {
      denyEdit(
        'Invalid, unordered or overlapping UTF-8 range (do not split CRLF): ' + start + '..' + end,
        'INVALID_EDIT_RANGE',
      );
    }
    cursor = end;
  }
  return parsed.data;
}

// Adjacent spans denote the same set of authorized bytes as their union.
function union(ranges: Range[]) {
  const result: Range[] = [];
  for (const [s, e] of ranges) {
    const last = result.at(-1);
    if (last && last[1] === s) last[1] = e;
    else result.push([s, e]);
  }
  return result;
}
export function isStrictSubset(next: Range[], prior: Range[]) {
  const previous = union(prior);
  const size = (r: Range[]) => r.reduce((total, [a, b]) => total + b - a, 0);
  return (
    next.length > 0 &&
    size(next) < size(prior) &&
    next.every(([a, b]) => previous.some(([s, e]) => s <= a && b <= e))
  );
}

export function reconstruct(base: Buffer, ranges: Range[], input: unknown) {
  const allowed = union(validateRanges(base, ranges));
  const parsed = replacementsSchema.safeParse(input);
  if (!parsed.success) denyEdit('Expected ordered {start,end,text} replacements');
  const edits = parsed.data;
  if (edits.length)
    validateRanges(
      base,
      edits.map((e) => [e.start, e.end]),
    );
  const chunks: Buffer[] = [];
  let cursor = 0;
  let index = 0;
  for (const [left, right] of allowed) {
    chunks.push(base.subarray(cursor, left));
    cursor = left;
    const parts: Buffer[] = [];
    while (index < edits.length && edits[index]!.start < right) {
      const { start, end, text } = edits[index++]!;
      if (start < left || end > right) denyEdit('Replacement crosses a protected byte');
      const bytes = Buffer.from(text);
      if (bytes.toString('utf8') !== text || /\r(?!\n)/.test(text))
        denyEdit('Invalid Unicode or bare CR in replacement');
      parts.push(base.subarray(cursor, start), bytes);
      cursor = end;
    }
    parts.push(base.subarray(cursor, right));
    const replacement = Buffer.concat(parts);
    const prior = base.subarray(left, right);
    // Check the net effect across the span, including split edits at the same boundary.
    if (
      replacement.length > prior.length &&
      (replacement.subarray(0, prior.length).equals(prior) ||
        replacement.subarray(-prior.length).equals(prior))
    )
      denyEdit('Insertion at an authorization boundary');
    chunks.push(replacement);
    cursor = right;
  }
  if (index !== edits.length) denyEdit('Replacement outside allowed ranges');
  chunks.push(base.subarray(cursor));
  return Buffer.concat(chunks);
}
