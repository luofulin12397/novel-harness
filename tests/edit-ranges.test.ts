import { it, expect } from 'vitest';
import { validateRanges, reconstruct, isStrictSubset } from '../src/domain/edit-ranges.js';
const b = Buffer.from('甲🐋乙\r\nabc');
it('accepts ordered UTF-8 byte boundaries and never splits a code point or CRLF', () => {
  expect(
    validateRanges(b, [
      [0, 3],
      [3, 7],
      [10, 12],
    ]),
  ).toEqual([
    [0, 3],
    [3, 7],
    [10, 12],
  ]);
  for (const ranges of [
    [],
    [[1, 3]],
    [[3, 6]],
    [[10, 11]],
    [[11, 13]],
    [[7, 7]],
    [[-1, 0]],
    [[7, 17]],
    [
      [3, 7],
      [0, 3],
    ],
    [
      [0, 7],
      [3, 10],
    ],
    [[1.5, 3]],
  ])
    expect(() => validateRanges(b, ranges)).toThrow();
  expect(() => validateRanges(Buffer.from([0xff]), [[0, 1]])).toThrow();
});
it('uses baseline offsets after variable-length edits, never searches for protected fragments', () => {
  expect(
    reconstruct(
      b,
      [
        [0, 3],
        [7, 10],
      ],
      [
        { start: 0, end: 3, text: '开始' },
        { start: 7, end: 10, text: '' },
      ],
    ).toString(),
  ).toBe('开始🐋\r\nabc');
  for (const edits of [
    [{ start: 3, end: 3, text: 'x' }],
    [{ start: 0, end: 7, text: 'x' }],
    [{ start: 0, end: 3, text: '甲插字' }],
    [{ start: 0, end: 3, text: '\ud800' }],
  ])
    expect(() => reconstruct(b, [[0, 3]], edits)).toThrow();
  expect(
    isStrictSubset(
      [
        [0, 3],
        [7, 10],
      ],
      [[0, 10]],
    ),
  ).toBe(true);
  expect(
    isStrictSubset(
      [[0, 10]],
      [
        [0, 3],
        [7, 10],
      ],
    ),
  ).toBe(false);
  expect(
    isStrictSubset(
      [
        [0, 3],
        [3, 10],
      ],
      [[0, 10]],
    ),
  ).toBe(false);
});
it('cannot disguise a boundary insertion by splitting a replacement into two operations', () => {
  expect(() =>
    reconstruct(
      b,
      [[0, 7]],
      [
        { start: 0, end: 3, text: '甲🐋' },
        { start: 3, end: 7, text: '插字' },
      ],
    ),
  ).toThrow();
});
