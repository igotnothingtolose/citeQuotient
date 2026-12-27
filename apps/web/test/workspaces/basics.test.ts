import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ADMIN_MESSAGES } from '../../lib/admin/ops';
import { adminRefusal } from '../../lib/admin/workspaces';
import { avatarColour, formatDate, formatDateTime, initials } from '../../lib/format';
import { COUNTRY_CODES, countryName, countryOptions, parseCountry } from '../../lib/workspaces/countries';
import { isUuid } from '../../lib/workspaces/ids';
import { WORKSPACE_MESSAGES, messageForHint } from '../../lib/workspaces/messages';
import {
  ROLE_LABELS,
  canDeleteWorkspace,
  canManageBilling,
  canManageTeam,
  isAssignableRole,
} from '../../lib/workspaces/roles';

describe('the role matrix (section 4.3, S03-03)', () => {
  it('lets Owners and Admins manage the team, and only the Owner billing and deletion', () => {
    expect(['owner', 'admin', 'member'].map((role) => canManageTeam(role as 'owner'))).toEqual([
      true,
      true,
      false,
    ]);
    expect(['owner', 'admin', 'member'].map((role) => canManageBilling(role as 'owner'))).toEqual([
      true,
      false,
      false,
    ]);
    expect(['owner', 'admin', 'member'].map((role) => canDeleteWorkspace(role as 'owner'))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('invites and promotes to Member or Admin only; Owner moves with billing, later', () => {
    expect(isAssignableRole('member')).toBe(true);
    expect(isAssignableRole('admin')).toBe(true);
    for (const role of ['owner', 'client_viewer', 'Admin', '', undefined])
      expect(isAssignableRole(role)).toBe(false);
    expect(ROLE_LABELS).toEqual({ owner: 'Owner', admin: 'Admin', member: 'Member' });
  });
});

describe('isUuid', () => {
  it('accepts ids in either case and nothing else', () => {
    expect(isUuid('6f1c2a3b-0000-4000-8000-000000000001')).toBe(true);
    expect(isUuid('6F1C2A3B-0000-4000-8000-000000000001')).toBe(true);
    for (const value of ['', 'w1', '6f1c2a3b-0000-4000-8000-00000000000', "1' or '1'='1", null, 7]) {
      expect(isUuid(value)).toBe(false);
    }
  });
});

describe('billing countries (S03-20)', () => {
  it('are the 249 ISO 3166-1 codes, the United Kingdom as GB', () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    for (const code of COUNTRY_CODES) expect(code).toMatch(/^[A-Z]{2}$/);
    expect(COUNTRY_CODES).toEqual(expect.arrayContaining(['IN', 'US', 'GB']));
    expect(COUNTRY_CODES).not.toContain('UK');
  });

  it('take a code in any case and refuse anything else', () => {
    expect(parseCountry(' gb ')).toBe('GB');
    expect(parseCountry('UK')).toBeNull();
    expect(parseCountry('India')).toBeNull();
    expect(parseCountry(undefined)).toBeNull();
  });

  it('are listed by English name', () => {
    expect(countryName('IN')).toBe('India');
    expect(countryName('GB')).toBe('United Kingdom');
    const options = countryOptions();
    expect(options).toHaveLength(249);
    const names = options.map((option) => option.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en-GB')));
  });
});

describe('messages for database refusals', () => {
  const migrations = readdirSync(
    fileURLToPath(new URL('../../../../packages/db/supabase/migrations/', import.meta.url)),
  ).filter((file) => file.endsWith('.sql'));
  const hintsIn = (files: readonly string[]) =>
    new Set(
      files.flatMap((file) =>
        [
          ...readFileSync(
            fileURLToPath(new URL(`../../../../packages/db/supabase/migrations/${file}`, import.meta.url)),
            'utf8',
          ).matchAll(/hint = '([a-z_]+)'/g),
        ].map((match) => match[1]!),
      ),
    );
  // The founders' /admin functions (step 07 section 4.6, step 08's planned volume, step 15's billing) are
  // worded by /admin, not by these screens.
  const adminFiles = migrations.filter((file) =>
    /_admin_(workspaces|tracking_volume|billing|refunds|accounts|figures|books)\.sql$/.test(file),
  );
  const hintsRaised = hintsIn(migrations.filter((file) => !adminFiles.includes(file)));
  const adminHints = hintsIn(adminFiles);

  it('give every hint the founders’ workspace tools can meet its own words on /admin', () => {
    expect(adminHints.size).toBeGreaterThan(5);
    for (const hint of adminHints) {
      expect(adminRefusal({ hint }), hint).not.toEqual({ ok: false, error: ADMIN_MESSAGES.failed });
    }
  });
  // Raised only by internals the screens never reach, or by later steps' screens.
  const notForTheseScreens = new Set([
    'audit_log_append_only',
    'bad_bucket',
    'bad_window',
    'prompt_text_immutable',
    // Step 08: a check's branded mark, which only the workers write.
    'check_mark_kept',
    // Step 10: the founders' list of audits, worded by /admin.
    'not_founder',
    // Step 13: the app makes a link's path from the agency's name; nobody types one.
    'agency_path',
    // Step 15: the ledger of payments, which nobody can write to.
    'ledger_kept',
  ]);

  it('give every hint the screens can meet its own words', () => {
    expect(hintsRaised.size).toBeGreaterThan(10);
    for (const hint of hintsRaised) {
      if (notForTheseScreens.has(hint)) continue;
      expect(messageForHint(hint), hint).not.toBe(WORKSPACE_MESSAGES.unavailable);
    }
  });

  it('fall back to a plain apology, never the database text', () => {
    expect(messageForHint(undefined)).toBe(WORKSPACE_MESSAGES.unavailable);
    expect(messageForHint('something_new')).toBe(WORKSPACE_MESSAGES.unavailable);
  });
});

describe('formatting', () => {
  it('writes dates as the prototype does, in UTC and labelled', () => {
    expect(formatDate('2026-12-22T23:30:00Z')).toBe('22 Dec 2026');
    expect(formatDateTime('2026-12-22T09:05:00Z')).toBe('22 Dec 2026, 09:05 UTC');
  });

  it('makes avatar initials and steady colours', () => {
    expect(initials('Asha Rao')).toBe('AR');
    expect(initials('asha.rao@example.com')).toBe('AR');
    expect(initials('kabir@example.com')).toBe('K');
    expect(initials('Northlight Digital Media')).toBe('ND');
    expect(initials('  ')).toBe('?');
    expect(avatarColour('w1')).toBe(avatarColour('w1'));
    expect(avatarColour('w1')).toMatch(/^#[0-9a-f]{6}$/);
  });
});
