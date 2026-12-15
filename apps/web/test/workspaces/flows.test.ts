import { createHash } from 'node:crypto';
import { PRODUCT } from '@cq/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue, type FakeDb } from './fake-db';

const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('../../lib/email/send', () => email);

const flows = await import('../../lib/workspaces/flows');
const {
  acceptInvite,
  cancelDeletion,
  cancelInvite,
  changeRole,
  createWorkspace,
  editPromptText,
  fetchTeam,
  hashInviteToken,
  inviteExpired,
  isInviteToken,
  newInviteToken,
  parseInviteEmails,
  removeMember,
  requestDeletion,
  resendInvite,
  sendInvites,
} = flows;

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const OWNER = '6f1c2a3b-0000-4000-8000-0000000000a1';
const MEMBER = '6f1c2a3b-0000-4000-8000-0000000000a2';
const INVITE = '6f1c2a3b-0000-4000-8000-0000000000b1';
const PROMPT = '6f1c2a3b-0000-4000-8000-0000000000c1';
const ORIGIN = 'https://app.example.com';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function teamOf(db: FakeDb, invites: Array<{ id: string; email: string; role: string }> = []) {
  db.onRpc('list_workspace_members', {
    data: [
      { user_id: OWNER, email: 'priya@northlight.test', full_name: 'Priya', role: 'owner', status: 'active' },
      { user_id: MEMBER, email: 'sana@northlight.test', full_name: null, role: 'member', status: 'active' },
    ],
    error: null,
  });
  db.on('invites', 'select', {
    data: invites.map((invite) => ({
      ...invite,
      expires_at: '2026-12-22T09:05:00Z',
      created_at: '2026-12-15T09:05:00Z',
    })),
    error: null,
  });
}

function contextFor(db: FakeDb, status = 'active') {
  return {
    supabase: db.client,
    ip: '203.0.113.9',
    origin: ORIGIN,
    inviter: { email: 'priya@northlight.test', name: 'Priya' },
    workspace: { id: WS, name: 'Northlight', status },
  };
}

beforeEach(() => {
  email.sendEmail.mockReset();
  email.sendEmail.mockResolvedValue({ ok: true });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('invite tokens (S03-04)', () => {
  it('are 32 random bytes in base64url, kept only as the SHA-256 that accept_invite compares', () => {
    const { token, hash } = newInviteToken();
    expect(isInviteToken(token)).toBe(true);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    // accept_invite: encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    expect(hash).toBe(sha256(token));
    expect(hashInviteToken(token)).toBe(hash);
    expect(newInviteToken().token).not.toBe(token);
  });

  it('refuses anything else as a token before it reaches the database', () => {
    for (const value of ['', 'short', `${'a'.repeat(42)}+`, 'a'.repeat(44), undefined, 42]) {
      expect(isInviteToken(value)).toBe(false);
    }
  });
});

describe('inviteExpired', () => {
  it('is true from the moment the seven days end', () => {
    const now = Date.parse('2026-12-22T09:05:00Z');
    expect(inviteExpired({ expires_at: '2026-12-22T09:05:00Z' }, now)).toBe(true);
    expect(inviteExpired({ expires_at: '2026-12-22T09:05:01Z' }, now)).toBe(false);
  });
});

describe('parseInviteEmails', () => {
  it('splits on commas, semicolons, spaces and new lines, lower-cases and drops repeats', () => {
    expect(parseInviteEmails(' Ravi@Agency.com, asha@agency.com;\nravi@agency.com  mo@x.io ')).toEqual({
      emails: ['ravi@agency.com', 'asha@agency.com', 'mo@x.io'],
      invalid: [],
    });
  });

  it('names what is not an address', () => {
    expect(parseInviteEmails('ravi@agency.com, nope, @x').invalid).toEqual(['nope', '@x']);
    expect(parseInviteEmails(null)).toEqual({ emails: [], invalid: [] });
  });
});

describe('createWorkspace (SP-03)', () => {
  it('checks every field before asking the database', async () => {
    const db = fakeDb();
    const result = await createWorkspace(db.client, { type: 'client', name: '  ', country: 'UK' });
    expect(result).toEqual({
      ok: false,
      error: 'Check the fields marked below.',
      fields: {
        type: WORKSPACE_MESSAGES.workspaceType,
        name: WORKSPACE_MESSAGES.workspaceName,
        country: WORKSPACE_MESSAGES.billingCountry,
      },
    });
    expect(db.rpcCalls).toEqual([]);
  });

  it('refuses names that are too long or carry control characters', async () => {
    const db = fakeDb();
    for (const name of ['x'.repeat(121), 'North\u0000light']) {
      const result = await createWorkspace(db.client, { type: 'agency', name, country: 'IN' });
      expect(result.ok).toBe(false);
    }
    expect(db.rpcCalls).toEqual([]);
  });

  it('creates it through create_workspace with tidy values; the creator becomes Owner there', async () => {
    const db = fakeDb();
    db.onRpc('create_workspace', {
      data: { id: WS, type: 'agency', name: 'Northlight Digital' },
      error: null,
    });
    const result = await createWorkspace(db.client, {
      type: 'agency',
      name: '  Northlight   Digital ',
      country: 'gb',
    });
    expect(result).toMatchObject({ ok: true, workspace: { id: WS } });
    expect(db.rpcCalls).toEqual([
      {
        name: 'create_workspace',
        args: { p_type: 'agency', p_name: 'Northlight Digital', p_billing_country: 'GB' },
      },
    ]);
  });

  it("says what the database refused in the app's words", async () => {
    const db = fakeDb();
    db.onRpc('create_workspace', {
      data: null,
      error: { code: '42501', hint: 'not_signed_in', message: 'x' },
    });
    expect(await createWorkspace(db.client, { type: 'brand', name: 'Acme', country: 'US' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.signedOut,
    });
  });
});

describe('deletion (SP-33, S03-05)', () => {
  it('schedules deletion and returns the date', async () => {
    const db = fakeDb();
    db.onRpc('request_workspace_deletion', {
      data: { id: WS, deletion_scheduled_for: '2027-01-14T10:00:00Z' },
      error: null,
    });
    expect(await requestDeletion(db.client, WS)).toEqual({ ok: true, scheduledFor: '2027-01-14T10:00:00Z' });
  });

  it('passes on refusals for anyone but the Owner', async () => {
    const db = fakeDb();
    db.onRpc('request_workspace_deletion', {
      data: null,
      error: { code: '42501', hint: 'not_owner', message: 'x' },
    });
    db.onRpc('cancel_workspace_deletion', {
      data: null,
      error: { code: '42501', hint: 'not_owner', message: 'x' },
    });
    expect(await requestDeletion(db.client, WS)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.notOwner });
    expect(await cancelDeletion(db.client, WS)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.notOwner });
    expect(await requestDeletion(db.client, 'not-an-id')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notOwner,
    });
  });
});

describe('fetchTeam', () => {
  it("reads people through list_workspace_members and pending invites, never an invite's token hash", async () => {
    const db = fakeDb();
    teamOf(db, [{ id: INVITE, email: 'kabir@northlight.test', role: 'member' }]);
    const result = await fetchTeam(db.client, WS);
    expect(result.ok && result.team.members).toHaveLength(2);
    expect(result.ok && result.team.invites).toHaveLength(1);
    const [query] = db.queriesOn('invites', 'select');
    expect(query?.columns).not.toContain('token_hash');
    expect(filterValue(query!, 'is', 'accepted_at')).toBeNull();
  });

  it("turns a Member's refusal into words", async () => {
    const db = fakeDb();
    db.onRpc('list_workspace_members', {
      data: null,
      error: { code: '42501', hint: 'not_admin', message: 'x' },
    });
    expect(await fetchTeam(db.client, WS)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.notAdmin });
  });
});

describe('sendInvites (SP-06, S03-19)', () => {
  it('checks the addresses and the role before anything else', async () => {
    const db = fakeDb();
    const ctx = contextFor(db);
    const many = Array.from({ length: 21 }, (_, i) => `p${i}@x.io`).join(',');
    for (const [input, field] of [
      [{ emails: 'ravi@x.io, nope', role: 'member' }, { emails: 'Not an email address: nope' }],
      [{ emails: '  ', role: 'member' }, { emails: WORKSPACE_MESSAGES.inviteEmails }],
      [{ emails: many, role: 'member' }, { emails: WORKSPACE_MESSAGES.inviteTooMany }],
      [{ emails: 'ravi@x.io', role: 'owner' }, { role: WORKSPACE_MESSAGES.inviteRole }],
    ] as const) {
      expect(await sendInvites(ctx, input)).toEqual({
        ok: false,
        error: 'Check the fields marked below.',
        fields: field,
      });
    }
    expect(db.queries).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });

  it('takes no new people while deletion is scheduled', async () => {
    const db = fakeDb();
    expect(
      await sendInvites(contextFor(db, 'deletion_scheduled'), { emails: 'ravi@x.io', role: 'member' }),
    ).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.deletionScheduled,
    });
  });

  it('emails each new invite a single-use link to this deployment, and stores only its hash', async () => {
    const db = fakeDb();
    teamOf(db);
    db.on('invites', 'insert', (query) => ({
      data: [{ id: INVITE, ...(query.payload as object), expires_at: '2026-12-22T09:05:00Z' }],
      error: null,
    }));
    const result = await sendInvites(contextFor(db), { emails: 'Ravi@Agency.com', role: 'admin' });
    expect(result).toEqual({ ok: true, outcomes: [{ email: 'ravi@agency.com', result: 'sent' }] });

    const [insert] = db.queriesOn('invites', 'insert');
    const payload = insert?.payload as Record<string, string>;
    expect(Object.keys(payload).sort()).toEqual(['email', 'role', 'token_hash', 'workspace_id']);
    expect(payload).toMatchObject({ workspace_id: WS, email: 'ravi@agency.com', role: 'admin' });
    expect(payload.token_hash).toMatch(/^[0-9a-f]{64}$/);

    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const [sent, options] = email.sendEmail.mock.calls[0] as [
      { to: string; subject: string; html: string; text: string },
      { idempotencyKey: string },
    ];
    expect(sent.to).toBe('ravi@agency.com');
    expect(sent.subject).toBe(`Priya invited you to Northlight on ${PRODUCT.name}`);
    const token = new RegExp(`${ORIGIN}/invite/([A-Za-z0-9_-]{43})`).exec(sent.text)?.[1];
    expect(token && sha256(token)).toBe(payload.token_hash);
    expect(sent.html).toContain(`${ORIGIN}/invite/${token}`);
    expect(options.idempotencyKey).toBe(`invite-${INVITE}-${payload.token_hash!.slice(0, 16)}`);
    // Counted against the inviter's limits (S03-19).
    expect(db.rpcCalls.filter((call) => call.name === 'record_auth_attempt')).toHaveLength(2);
  });

  it('skips people already in the workspace', async () => {
    const db = fakeDb();
    teamOf(db);
    const result = await sendInvites(contextFor(db), { emails: 'SANA@northlight.test', role: 'member' });
    expect(result).toEqual({ ok: true, outcomes: [{ email: 'sana@northlight.test', result: 'member' }] });
    expect(db.queriesOn('invites', 'insert')).toEqual([]);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('sends a new link when the address already has a pending invite with that role', async () => {
    const db = fakeDb();
    teamOf(db, [{ id: INVITE, email: 'kabir@northlight.test', role: 'member' }]);
    db.on('invites', 'update', {
      data: [
        { id: INVITE, email: 'kabir@northlight.test', role: 'member', expires_at: '2026-12-22T09:05:00Z' },
      ],
      error: null,
    });
    const result = await sendInvites(contextFor(db), { emails: 'kabir@northlight.test', role: 'member' });
    expect(result).toEqual({ ok: true, outcomes: [{ email: 'kabir@northlight.test', result: 'resent' }] });
    const [update] = db.queriesOn('invites', 'update');
    expect(Object.keys(update?.payload as object)).toEqual(['token_hash']);
    expect(filterValue(update!, 'eq', 'id')).toBe(INVITE);
    expect(filterValue(update!, 'is', 'accepted_at')).toBeNull();
    expect(db.queriesOn('invites', 'insert')).toEqual([]);
  });

  it('replaces a pending invite that had another role', async () => {
    const db = fakeDb();
    teamOf(db, [{ id: INVITE, email: 'kabir@northlight.test', role: 'member' }]);
    db.on('invites', 'delete', { data: null, error: null });
    db.on('invites', 'insert', (query) => ({
      data: [{ id: 'new', ...(query.payload as object), expires_at: '2026-12-22T09:05:00Z' }],
      error: null,
    }));
    const result = await sendInvites(contextFor(db), { emails: 'kabir@northlight.test', role: 'admin' });
    expect(result).toEqual({ ok: true, outcomes: [{ email: 'kabir@northlight.test', result: 'sent' }] });
    expect(filterValue(db.queriesOn('invites', 'delete')[0]!, 'eq', 'id')).toBe(INVITE);
    expect(db.queriesOn('invites', 'insert')[0]?.payload).toMatchObject({ role: 'admin' });
  });

  it('stops at the invite limit, and fails closed when it cannot count', async () => {
    for (const reply of [
      { data: { attempts: 51, window_ends_at: '2026-12-15T11:00:00Z' }, error: null },
      { data: null, error: { message: 'database down' } },
    ]) {
      const db = fakeDb();
      teamOf(db);
      db.onRpc('record_auth_attempt', reply);
      const result = await sendInvites(contextFor(db), { emails: 'a@x.io, b@x.io', role: 'member' });
      expect(result).toEqual({
        ok: true,
        outcomes: [
          { email: 'a@x.io', result: 'limited' },
          { email: 'b@x.io', result: 'limited' },
        ],
      });
      expect(db.queriesOn('invites', 'insert')).toEqual([]);
      expect(email.sendEmail).not.toHaveBeenCalled();
    }
  });

  it('keeps an invite whose email did not go out, and says so', async () => {
    const db = fakeDb();
    teamOf(db);
    db.on('invites', 'insert', (query) => ({
      data: [{ id: INVITE, ...(query.payload as object), expires_at: '2026-12-22T09:05:00Z' }],
      error: null,
    }));
    email.sendEmail.mockResolvedValue({ ok: false, reason: 'failed' });
    expect(await sendInvites(contextFor(db), { emails: 'ravi@x.io', role: 'member' })).toEqual({
      ok: true,
      outcomes: [{ email: 'ravi@x.io', result: 'not_emailed' }],
    });
  });

  it("stops at the database's refusal for people who may not manage the team", async () => {
    const db = fakeDb();
    db.onRpc('list_workspace_members', {
      data: null,
      error: { code: '42501', hint: 'not_admin', message: 'x' },
    });
    expect(await sendInvites(contextFor(db), { emails: 'ravi@x.io', role: 'member' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });
    expect(db.queriesOn('invites', 'insert')).toEqual([]);
  });
});

describe('resendInvite and cancelInvite', () => {
  it('sends a new link only for a pending invite of this workspace', async () => {
    const db = fakeDb();
    expect(await resendInvite(contextFor(db), 'nope')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteNotPending,
    });
    db.on('invites', 'select', { data: [], error: null });
    expect(await resendInvite(contextFor(db), INVITE)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteNotPending,
    });
    const [lookup] = db.queriesOn('invites', 'select');
    expect(filterValue(lookup!, 'eq', 'workspace_id')).toBe(WS);

    const pending = {
      id: INVITE,
      email: 'kabir@northlight.test',
      role: 'member',
      expires_at: '2026-12-22T09:05:00Z',
    };
    db.on('invites', 'select', { data: [pending], error: null });
    db.on('invites', 'update', { data: [pending], error: null });
    expect(await resendInvite(contextFor(db), INVITE)).toEqual({ ok: true, result: 'resent' });
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('cancels only a pending invite of this workspace, and says when there was none', async () => {
    const db = fakeDb();
    db.on('invites', 'delete', { data: [{ id: INVITE }], error: null }, { data: [], error: null });
    expect(await cancelInvite(db.client, WS, INVITE)).toEqual({ ok: true });
    const [query] = db.queriesOn('invites', 'delete');
    expect(filterValue(query!, 'eq', 'workspace_id')).toBe(WS);
    expect(filterValue(query!, 'is', 'accepted_at')).toBeNull();
    expect(await cancelInvite(db.client, WS, INVITE)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteNotPending,
    });
  });
});

describe('roles and removal (SP-04)', () => {
  it('sets Admin or Member, never Owner, and never on the Owner', async () => {
    const db = fakeDb();
    expect(await changeRole(db.client, WS, { userId: MEMBER, role: 'owner' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteRole,
    });
    db.on('members', 'update', { data: [{ user_id: MEMBER }], error: null }, { data: [], error: null });
    expect(await changeRole(db.client, WS, { userId: MEMBER, role: 'admin' })).toEqual({ ok: true });
    const [query] = db.queriesOn('members', 'update');
    expect(query?.payload).toEqual({ role: 'admin' });
    expect(filterValue(query!, 'neq', 'role')).toBe('owner');
    // No row changed: the Owner, someone gone, or a caller row-level security refused.
    expect(await changeRole(db.client, WS, { userId: OWNER, role: 'member' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.memberNotFound,
    });
  });

  it('removes anyone but the Owner and the person asking', async () => {
    const db = fakeDb();
    expect(await removeMember(db.client, WS, { userId: OWNER, selfId: OWNER })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.removeSelf,
    });
    expect(db.queries).toEqual([]);
    db.on('members', 'delete', { data: [{ user_id: MEMBER }], error: null });
    expect(await removeMember(db.client, WS, { userId: MEMBER, selfId: OWNER })).toEqual({ ok: true });
    expect(filterValue(db.queriesOn('members', 'delete')[0]!, 'neq', 'role')).toBe('owner');
  });
});

describe('acceptInvite', () => {
  it('checks the token, then lets accept_invite decide', async () => {
    const db = fakeDb();
    expect(await acceptInvite(db.client, 'bad')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteInvalid,
    });
    expect(db.rpcCalls).toEqual([]);
    const { token } = newInviteToken();
    db.onRpc('accept_invite', { data: WS, error: null });
    expect(await acceptInvite(db.client, token)).toEqual({ ok: true, workspaceId: WS });
    expect(db.rpcCalls).toEqual([{ name: 'accept_invite', args: { p_token: token } }]);
  });

  it.each([
    ['invite_not_found', WORKSPACE_MESSAGES.inviteInvalid],
    ['invite_used', WORKSPACE_MESSAGES.inviteUsed],
    ['invite_expired', WORKSPACE_MESSAGES.inviteExpired],
    ['invite_wrong_email', WORKSPACE_MESSAGES.inviteWrongEmail],
    ['workspace_unavailable', WORKSPACE_MESSAGES.deletionScheduled],
  ])('explains %s', async (hint, message) => {
    const db = fakeDb();
    db.onRpc('accept_invite', { data: null, error: { hint, message: 'x' } });
    expect(await acceptInvite(db.client, newInviteToken().token)).toEqual({ ok: false, error: message });
  });
});

describe('editPromptText (F2-03, F2-20)', () => {
  function promptDb(returned: Record<string, unknown>) {
    const db = fakeDb();
    db.on('prompts', 'select', { data: [{ project_id: 'p1' }], error: null });
    db.on('brands', 'select', { data: [{ id: 'b1', name: 'Corvana' }], error: null });
    db.on('brand_aliases', 'select', { data: [{ alias: 'Corvana CRM', match_case: false }], error: null });
    db.onRpc('edit_prompt_text', (args) => ({
      data: { id: 'new', version: 2, is_branded: args.p_is_branded, ...returned },
      error: null,
    }));
    return db;
  }

  it("works out from the client's names whether the new text is branded", async () => {
    const db = promptDb({});
    expect(await editPromptText(db.client, { promptId: PROMPT, text: '  Is   corvana worth it? ' })).toEqual({
      ok: true,
      version: 2,
      branded: true,
      changed: true,
    });
    expect(db.rpcCalls.at(-1)).toEqual({
      name: 'edit_prompt_text',
      args: { p_prompt_id: PROMPT, p_text: 'Is corvana worth it?', p_is_branded: true },
    });
    const plain = promptDb({});
    await editPromptText(plain.client, { promptId: PROMPT, text: 'Best CRM for small teams' });
    expect(plain.rpcCalls.at(-1)?.args.p_is_branded).toBe(false);
  });

  it('says when the text was the same, so no version was made', async () => {
    const db = promptDb({ id: PROMPT, version: 1 });
    expect(await editPromptText(db.client, { promptId: PROMPT, text: 'Same text' })).toMatchObject({
      ok: true,
      version: 1,
      changed: false,
    });
  });

  it('refuses empty, overlong or unknown prompts, and explains a stale edit', async () => {
    const db = promptDb({});
    expect(await editPromptText(db.client, { promptId: PROMPT, text: ' ' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptText,
    });
    expect(await editPromptText(db.client, { promptId: PROMPT, text: 'x'.repeat(501) })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptText,
    });
    expect(await editPromptText(db.client, { promptId: 'nope', text: 'Fine' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptNotFound,
    });
    db.on('prompts', 'select', { data: [], error: null });
    expect(await editPromptText(db.client, { promptId: PROMPT, text: 'Fine' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptNotFound,
    });
    const stale = promptDb({});
    stale.onRpc('edit_prompt_text', { data: null, error: { hint: 'prompt_superseded', message: 'x' } });
    expect(await editPromptText(stale.client, { promptId: PROMPT, text: 'Fine' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptSuperseded,
    });
  });
});
