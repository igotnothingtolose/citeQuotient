import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collapseWhitespace,
  compareCodePoints,
  head,
  htmlUnescape,
  pyFixed,
  pyLen,
  pySum,
  splitLines,
  splitWords,
  strip,
  stripChars,
} from '../src/python';
import { candidateNames, looksLikeName } from '../src/report';

/**
 * Expected values written by Python 3.12.10 itself (the interpreter that reproduces the stored
 * reports), so these tests compare the port with Python, not with what we think Python does.
 */
interface Cases {
  fixed: Array<[number, number, string]>;
  sum: Array<[number[], number]>;
  unescape: Array<[string, string]>;
  strip: Array<[string, string]>;
  splitlines: Array<[string, string[]]>;
  split: Array<[string, string[]]>;
  names: Array<[string, boolean]>;
  bold: Array<[string, string[]]>;
}
const cases = JSON.parse(readFileSync(new URL('./python-cases.json', import.meta.url), 'utf8')) as Cases;

describe('Python behaviour the report port depends on', () => {
  it.each(cases.fixed)('formats %s to %s places as Python does (ties to even)', (x, digits, expected) => {
    expect(pyFixed(x, digits)).toBe(expected);
  });

  it('differs from toFixed exactly where Python rounds a tie to even', () => {
    expect(pyFixed(0.125, 2)).toBe('0.12');
    expect((0.125).toFixed(2)).toBe('0.13');
  });

  it.each(cases.sum)('adds floats as Python 3.12 sum() does (case %#)', (values, expected) => {
    expect(pySum(values)).toBe(expected);
  });

  it.each(cases.unescape)('unescapes %j as html.unescape does', (input, expected) => {
    expect(htmlUnescape(input)).toBe(expected);
  });

  it.each(cases.strip)('strips %j as str.strip() does', (input, expected) => {
    expect(strip(input)).toBe(expected);
  });

  it.each(cases.splitlines)('splits %j into lines as str.splitlines() does', (input, expected) => {
    expect(splitLines(input)).toEqual(expected);
  });

  it.each(cases.split)('splits %j into words as str.split() does', (input, expected) => {
    expect(splitWords(input)).toEqual(expected);
  });

  it.each(cases.names)('judges %j a brand-like name: %s, as run_test.py does', (input, expected) => {
    expect(looksLikeName(input)).toBe(expected);
  });

  it('counts and slices by code point, as Python does', () => {
    const text = 'a😀b';
    expect(pyLen(text)).toBe(3);
    expect(head(text, 2)).toBe('a😀');
    expect(stripChars('||a|b||', '|')).toBe('a|b');
    expect(collapseWhitespace('a \x1c\n b')).toBe('a b');
    expect(compareCodePoints('\uffff', '😀')).toBeLessThan(0);
    expect('\uffff' < '😀').toBe(false);
  });
});

describe('the bold-name pattern of run_test.py', () => {
  it.each(cases.bold)('finds the same bold names as Python in %j', (text, expected) => {
    // candidate_names() cleans and filters what the pattern finds; apply the same to Python's matches.
    const python = expected
      .map((name) => strip(name.replaceAll('\\', '')))
      .filter((name) => looksLikeName(name));
    expect(candidateNames('gemini', {}, text)).toEqual([...new Set(python)]);
  });
});
