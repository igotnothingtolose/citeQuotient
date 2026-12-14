import { describe, expect, it } from 'vitest';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  parseEmail,
  parseName,
  passwordProblem,
  text,
} from '../../lib/auth/input';

describe('parseEmail', () => {
  it('trims and lower-cases an address', () => {
    expect(parseEmail('  Asha.Rao@Example.COM ')).toBe('asha.rao@example.com');
  });

  it('refuses anything that is not one plausible address', () => {
    for (const value of ['', 'asha', 'asha@', '@example.com', 'asha@example', 'a b@example.com', 42, null]) {
      expect(parseEmail(value), String(value)).toBeNull();
    }
    expect(parseEmail(`${'a'.repeat(250)}@example.com`)).toBeNull();
  });
});

describe('parseName', () => {
  it('trims and collapses spaces', () => {
    expect(parseName('  Asha   Rao ')).toBe('Asha Rao');
    expect(parseName('आशा राव')).toBe('आशा राव');
  });

  it('refuses empty, overlong and control-character names', () => {
    expect(parseName('   ')).toBeNull();
    expect(parseName('a'.repeat(101))).toBeNull();
    expect(parseName('Asha\u0000Rao')).toBeNull();
    expect(parseName(undefined)).toBeNull();
  });
});

describe('passwordProblem', () => {
  it('asks for at least 8 characters, as Supabase Auth is set to (S03-16)', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8);
    expect(passwordProblem('a'.repeat(7))).toBe('short');
    expect(passwordProblem('a'.repeat(8))).toBeNull();
  });

  it('refuses passwords longer than the 72 bytes bcrypt reads', () => {
    expect(passwordProblem('a'.repeat(MAX_PASSWORD_LENGTH))).toBeNull();
    expect(passwordProblem('a'.repeat(MAX_PASSWORD_LENGTH + 1))).toBe('long');
    expect(passwordProblem('é'.repeat(37))).toBe('long');
  });
});

describe('text', () => {
  it('reads form values as text, and files or nothing as empty', () => {
    expect(text('x')).toBe('x');
    expect(text(null)).toBe('');
    expect(text(new Blob(['x']))).toBe('');
  });
});
