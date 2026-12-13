import { describe, expect, it } from 'vitest';
import { testRouteAllowed, tokensMatch } from '../src';

describe('tokensMatch', () => {
  const token = 'a'.repeat(64);

  it('matches the same token', () => {
    expect(tokensMatch(token, token)).toBe(true);
  });

  it('rejects a different token, including one of another length', () => {
    expect(tokensMatch('b'.repeat(64), token)).toBe(false);
    expect(tokensMatch('a'.repeat(63), token)).toBe(false);
  });

  it('never matches when either side is missing', () => {
    expect(tokensMatch(undefined, token)).toBe(false);
    expect(tokensMatch(token, undefined)).toBe(false);
    expect(tokensMatch('', '')).toBe(false);
    expect(tokensMatch(null, null)).toBe(false);
  });
});

describe('testRouteAllowed', () => {
  it('keeps the test routes off when TEST_ROUTES_TOKEN is unset', () => {
    expect(testRouteAllowed({}, 'anything')).toBe(false);
  });

  it('opens them only for a caller with the right token', () => {
    const env = { TEST_ROUTES_TOKEN: 't'.repeat(40) };
    expect(testRouteAllowed(env, 't'.repeat(40))).toBe(true);
    expect(testRouteAllowed(env, 'wrong')).toBe(false);
  });
});
