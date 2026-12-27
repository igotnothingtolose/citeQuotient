import { describe, expect, it } from 'vitest';
import { SIGNED_OUT_PAGES, isPublicPath, safeNextPath, signInUrl } from '../../lib/auth/paths';

describe('isPublicPath', () => {
  it('opens the sign-in pages, email links and the public pages to everyone (section 4.7)', () => {
    for (const path of [
      '/sign-in',
      '/sign-up',
      '/forgot-password',
      '/terms',
      '/privacy',
      '/refunds',
      '/contact',
      '/pricing',
      '/bot',
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
    expect(isPublicPath('/auth/confirm')).toBe(true);
    expect(isPublicPath('/auth/callback')).toBe(true);
    // An invite link says what to do to accept it, signed in or not (SP-06).
    expect(isPublicPath('/invite/abc')).toBe(true);
    // A client opens shared evidence without an account (step 09 section 4.4).
    expect(isPublicPath('/e/token/link')).toBe(true);
    // A prospect opens an audit report without an account (step 10 section 4.5).
    expect(isPublicPath('/a/token')).toBe(true);
    expect(isPublicPath('/a/token/view')).toBe(true);
    // A client opens a report, and the way out of its emails, without an account (step 13; F6-10, F6-14).
    expect(isPublicPath('/r/northlight-digital/token')).toBe(true);
    expect(isPublicPath('/r/northlight-digital/token/pdf')).toBe(true);
    // Its live view asks for a passcode of its own, if any (F6-12).
    expect(isPublicPath('/live/northlight-digital/token')).toBe(true);
    expect(isPublicPath('/live/northlight-digital/token/view')).toBe(true);
    expect(isPublicPath('/u/token')).toBe(true);
    expect(isPublicPath('/u/token/one-click')).toBe(true);
    // The PDF service opens the invoice it is printing (step 15 section 4.3).
    expect(isPublicPath('/i/token')).toBe(true);
  });

  it('keeps everything else behind a session', () => {
    for (const path of [
      '/',
      '/consent',
      '/reset-password',
      '/settings',
      '/sign-in-now',
      '/terms/x',
      '/bot/x',
      '/admin',
      '/auth',
      '/invite',
      '/e',
      '/evidence',
      '/a',
      '/audits',
      '/r',
      '/reports',
      '/live',
      '/u',
      '/i',
      '/invoices',
      '/workspaces/new',
      '/workspaces/6f1c2a3b-0000-4000-8000-000000000001/plan',
      '/w/6f1c2a3b-0000-4000-8000-000000000001/team',
    ]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });

  it('sends signed-in people away only from the sign-in pages', () => {
    expect([...SIGNED_OUT_PAGES].sort()).toEqual(['/forgot-password', '/sign-in', '/sign-up']);
  });
});

describe('safeNextPath', () => {
  it('keeps a path inside the app, with its query and fragment', () => {
    expect(safeNextPath('/projects/7?tab=prompts#top')).toBe('/projects/7?tab=prompts#top');
    expect(safeNextPath('/invite/abc_DEF-123')).toBe('/invite/abc_DEF-123');
    expect(safeNextPath('/')).toBe('/');
  });

  it('refuses anything that could leave the site', () => {
    for (const raw of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '\\\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      'javascript:alert(1)',
      'projects',
      '',
    ]) {
      expect(safeNextPath(raw), JSON.stringify(raw)).toBe('/');
    }
  });

  it('refuses values that are not strings, or too long, using the fallback', () => {
    expect(safeNextPath(undefined)).toBe('/');
    expect(safeNextPath(['/projects'])).toBe('/');
    expect(safeNextPath(`/${'a'.repeat(600)}`)).toBe('/');
    expect(safeNextPath(null, '/reset-password')).toBe('/reset-password');
  });

  it('refuses the sign-in pages and email-link handlers, which would loop', () => {
    expect(safeNextPath('/sign-in?next=/x')).toBe('/');
    expect(safeNextPath('/auth/confirm?token_hash=abc')).toBe('/');
    expect(safeNextPath('/auth/callback')).toBe('/');
  });
});

describe('signInUrl', () => {
  it('remembers where the person was going, unless it is the home page', () => {
    expect(signInUrl('/')).toBe('/sign-in');
    expect(signInUrl('/projects/7?tab=prompts')).toBe('/sign-in?next=%2Fprojects%2F7%3Ftab%3Dprompts');
    expect(signInUrl('https://evil.example')).toBe('/sign-in');
  });
});
