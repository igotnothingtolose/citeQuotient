import { PRODUCT } from '@cq/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emailLinkOrigin,
  emailTransport,
  linkEmailsReady,
  parseMailbox,
  reportsAddress,
  sendEmail,
} from '../../lib/email/send';

const RESEND = {
  APP_ENV: 'production',
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM: 'CiteQuotient <invites@mail.example.com>',
};
const EMAIL = { to: 'ravi@agency.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Hi' };

describe('emailTransport (S03-19)', () => {
  it("sends through Resend's API when the key and the sender are set", () => {
    expect(emailTransport(RESEND)).toEqual({
      kind: 'resend',
      apiKey: 're_test_key',
      from: RESEND.EMAIL_FROM,
    });
  });

  it("locally, sends to the local stack's Mailpit, so nothing leaves the machine", () => {
    for (const env of [{ APP_ENV: 'development' }, { APP_ENV: 'test' }, { NODE_ENV: 'test' }, {}]) {
      expect(emailTransport(env)).toEqual({
        kind: 'mailpit',
        url: 'http://127.0.0.1:24324',
        from: `${PRODUCT.name} <invites@localhost>`,
      });
    }
  });

  it('sends nothing from a deployment without both settings', () => {
    expect(emailTransport({ APP_ENV: 'staging' })).toBeNull();
    expect(emailTransport({ APP_ENV: 'production', RESEND_API_KEY: 'k' })).toBeNull();
    expect(emailTransport({ NODE_ENV: 'production', EMAIL_FROM: 'a@b.co' })).toBeNull();
  });
});

describe('reportsAddress (step 13; S13-21)', () => {
  it('is the reports mailbox at our sending domain, and nothing where no email can go', () => {
    expect(reportsAddress(RESEND)).toBe('reports@mail.example.com');
    expect(reportsAddress({ APP_ENV: 'development' })).toBe('reports@localhost');
    expect(reportsAddress({ APP_ENV: 'production' })).toBeNull();
  });
});

describe('emailLinkOrigin', () => {
  it('uses APP_URL when set, whatever address the request came in on', () => {
    expect(emailLinkOrigin('https://evil.example', { ...RESEND, APP_URL: 'https://app.example.com/' })).toBe(
      'https://app.example.com',
    );
  });

  it("uses the request's address only locally, and refuses to guess when deployed", () => {
    expect(emailLinkOrigin('http://localhost:3000', { APP_ENV: 'development' })).toBe(
      'http://localhost:3000',
    );
    expect(emailLinkOrigin('https://forged.example', RESEND)).toBeNull();
    expect(emailLinkOrigin('https://x', { ...RESEND, APP_URL: 'not a url' })).toBeNull();
  });

  it('says whether this server can send invites at all', () => {
    expect(linkEmailsReady({ APP_ENV: 'development' })).toBe(true);
    expect(linkEmailsReady(RESEND)).toBe(false);
    expect(linkEmailsReady({ ...RESEND, APP_URL: 'https://app.example.com' })).toBe(true);
    expect(linkEmailsReady({ APP_ENV: 'staging', APP_URL: 'https://app.example.com' })).toBe(false);
  });
});

describe('parseMailbox', () => {
  it('splits "Name <address>" and accepts a bare address', () => {
    expect(parseMailbox('CiteQuotient <invites@mail.example.com>')).toEqual({
      name: 'CiteQuotient',
      address: 'invites@mail.example.com',
    });
    expect(parseMailbox('"Team, Inc" <a@b.co>')).toEqual({ name: 'Team, Inc', address: 'a@b.co' });
    expect(parseMailbox(' a@b.co ')).toEqual({ address: 'a@b.co' });
  });
});

describe('sendEmail', () => {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
  let logged: string[];

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    logged = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('posts to Resend with the key, an idempotency key and the content', async () => {
    expect(await sendEmail(EMAIL, { env: RESEND, idempotencyKey: 'invite-1-abc' })).toEqual({ ok: true });
    const request = fetchMock.mock.calls[0]![0];
    expect(request.url).toBe('https://api.resend.com/emails');
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer re_test_key');
    expect(request.headers.get('idempotency-key')).toBe('invite-1-abc');
    expect(await request.json()).toEqual({
      from: RESEND.EMAIL_FROM,
      to: ['ravi@agency.com'],
      subject: 'Hello',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
  });

  it("posts to Mailpit's send API locally", async () => {
    expect(await sendEmail(EMAIL, { env: { APP_ENV: 'test' } })).toEqual({ ok: true });
    const request = fetchMock.mock.calls[0]![0];
    expect(request.url).toBe('http://127.0.0.1:24324/api/v1/send');
    expect(await request.json()).toEqual({
      From: { Email: 'invites@localhost', Name: PRODUCT.name },
      To: [{ Email: 'ravi@agency.com' }],
      Subject: 'Hello',
      HTML: '<p>Hi</p>',
      Text: 'Hi',
    });
  });

  it('reports a refusal or a network failure without throwing, and logs neither address nor content', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"message":"bad"}', { status: 422 }));
    expect(await sendEmail(EMAIL, { env: RESEND })).toEqual({ ok: false, reason: 'failed' });
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await sendEmail(EMAIL, { env: RESEND })).toEqual({ ok: false, reason: 'failed' });
    expect(await sendEmail(EMAIL, { env: { APP_ENV: 'production' } })).toEqual({
      ok: false,
      reason: 'not_configured',
    });
    expect(logged.length).toBe(3);
    for (const line of logged) {
      expect(line).not.toContain('ravi@agency.com');
      expect(line).not.toContain('Hello');
      expect(line).not.toContain('re_test_key');
    }
  });
});
