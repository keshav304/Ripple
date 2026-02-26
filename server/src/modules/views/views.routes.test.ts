import { describe, it, expect } from 'vitest';
import { parseMaxDepth, MAX_DEPTH } from './views.routes.js';

describe('parseMaxDepth', () => {
  it('returns undefined when raw is undefined', () => {
    expect(parseMaxDepth(undefined)).toBeUndefined();
  });

  it('parses valid non-negative integers', () => {
    expect(parseMaxDepth('0')).toBe(0);
    expect(parseMaxDepth('1')).toBe(1);
    expect(parseMaxDepth('5')).toBe(5);
    expect(parseMaxDepth('99')).toBe(99);
    expect(parseMaxDepth(String(MAX_DEPTH))).toBe(MAX_DEPTH);
  });

  it('rejects negative numbers', () => {
    expect(parseMaxDepth('-1')).toBe('invalid');
    expect(parseMaxDepth('-100')).toBe('invalid');
  });

  it('rejects values above MAX_DEPTH', () => {
    expect(parseMaxDepth(String(MAX_DEPTH + 1))).toBe('invalid');
    expect(parseMaxDepth('999')).toBe('invalid');
  });

  it('rejects non-integer numbers', () => {
    expect(parseMaxDepth('3.5')).toBe('invalid');
    expect(parseMaxDepth('0.1')).toBe('invalid');
  });

  it('rejects strings that parseInt would wrongly accept (e.g. "3abc")', () => {
    expect(parseMaxDepth('3abc')).toBe('invalid');
    expect(parseMaxDepth('10px')).toBe('invalid');
    expect(parseMaxDepth('1e2')).toBe('invalid'); // Number('1e2') = 100, which is integer, but let's verify
  });

  it('rejects empty string', () => {
    expect(parseMaxDepth('')).toBe('invalid');
  });

  it('rejects whitespace-only strings', () => {
    expect(parseMaxDepth(' ')).toBe('invalid');
    expect(parseMaxDepth('\t')).toBe('invalid');
  });

  it('rejects non-numeric strings', () => {
    expect(parseMaxDepth('abc')).toBe('invalid');
    expect(parseMaxDepth('NaN')).toBe('invalid');
    expect(parseMaxDepth('Infinity')).toBe('invalid');
  });
});
