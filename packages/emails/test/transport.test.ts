import { describe, expect, it, vi } from 'vitest';
import {
  formatMailbox,
  isLocalEnv,
  parseMailbox,
  sendThrough,
  senderOf,
  transportOf,
  type EmailMessage,
  type EmailTransport,
} from '../src/transport';

// How every email of ours goes out (SP-29). Nothing here reaches a network.

const RESEND: EmailTransport = {
  kind: 'resend',
  apiKey: 're_test_key',
  from: 'CiteQuotient <noreply@mail.example.com>',
};
const MAILPIT: EmailTransport = {
  kind: 'mailpit',
  url: 'http://127.0.0.1:24324',
  from: 'CiteQuotient <noreply@localhost>',
};
const MESSAGE: EmailMessage = {
  to: 'meera@corvana.example',
  subject: 'Your November report',
  html: '<p>Ready</p>',
  text: 'Ready',
};
const REPORT: EmailMessage = {
  ...MESSAGE,
  fromName: 'Northlight, Digital',
  mailbox: 'reports',
  replyTo: 'hello@northlight.example',
  headers: { 'List-Unsubscribe': '<https://app.example.com/u/t/one-click>' },
  attachments: [{ filename: 'report.pdf', content: new TextEncoder().encode('%PDF-1.7') }],
  tags: { delivery: '0b5c1d2e-0000-4000-8000-000000000001' },
};

/** Answers once, and keeps the request it was asked with. */
function service(answer: () => Response | Promise<Response>) {
  const asked: Request[] = [];
  const fetchIt = vi.fn((request: Request) => {
    asked.push(request);
    return Promise.resolve(answer());
  });
  return { asked, fetch: fetchIt as unknown as typeof fetch };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });
const sent = async (transport: EmailTransport, message: EmailMessage, key?: string) => {
  const { asked, fetch } = service(() =>
    json(200, transport.kind === 'resend' ? { id: 'email-1' } : { ID: 'mailpit-1' }),
  );
  const outcome = await sendThrough(transport, message, {
    fetch,
    ...(key ? { idempotencyKey: key } : {}),
  });
  const request = asked[0]!;
  return { outcome, request, body: (await request.json()) as Record<string, unknown> };
};

describe('through Resend', () => {
  it('sends one email, naming itself and the attempt', async () => {
    const { outcome, request, body } = await sent(RESEND, MESSAGE, 'delivery/1');
    expect(outcome).toEqual({ ok: true, id: 'email-1' });
    expect(request.url).toBe('https://api.resend.com/emails');
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer re_test_key');
    // Resend answers 403 to a request without one.
    expect(request.headers.get('user-agent')).toBe('cq-mailer/1.0');
    expect(request.headers.get('idempotency-key')).toBe('delivery/1');
    expect(body).toEqual({
      from: 'CiteQuotient <noreply@mail.example.com>',
      to: ['meera@corvana.example'],
      subject: 'Your November report',
      html: '<p>Ready</p>',
      text: 'Ready',
    });
  });

  it('sends a report under the agency’s name from our domain, with its reply-to and PDF (F6-10)', async () => {
    const { body } = await sent(RESEND, REPORT);
    expect(body).toMatchObject({
      from: '"Northlight, Digital" <reports@mail.example.com>',
      reply_to: 'hello@northlight.example',
      headers: { 'List-Unsubscribe': '<https://app.example.com/u/t/one-click>' },
      attachments: [{ filename: 'report.pdf', content: Buffer.from('%PDF-1.7').toString('base64') }],
      tags: [{ name: 'delivery', value: '0b5c1d2e-0000-4000-8000-000000000001' }],
    });
    expect(JSON.stringify(body)).not.toContain('CiteQuotient');
  });

  it.each([
    ['a busy service', 429, 'rate_limit_exceeded', 'later'],
    ['a spent day', 429, 'daily_quota_exceeded', 'later'],
    ['the same email still on its way', 409, 'concurrent_idempotent_requests', 'later'],
    ['a fault of theirs', 500, 'internal_server_error', 'later'],
    ['a key it does not know', 403, 'validation_error', 'setup'],
    ['no key', 401, 'missing_api_key', 'setup'],
    ['an address that is none', 422, 'validation_error', 'refused'],
  ] as const)('tells %s apart', async (_, status, code, reason) => {
    const { fetch } = service(() =>
      json(status, { name: code, message: 'no' }, status === 429 ? { 'retry-after': '3' } : {}),
    );
    expect(await sendThrough(RESEND, MESSAGE, { fetch })).toEqual({
      ok: false,
      reason,
      status,
      code,
      waitMs: status === 429 ? 3_000 : null,
    });
  });

  it('counts an email it already has as sent', async () => {
    const { fetch } = service(() => json(409, { name: 'invalid_idempotent_request' }));
    expect(await sendThrough(RESEND, MESSAGE, { fetch })).toEqual({ ok: true, id: null });
  });

  it('never throws: no answer, or one that is no JSON, comes back as an outcome', async () => {
    const away = service(() => Promise.reject(new TypeError('fetch failed')));
    expect(await sendThrough(RESEND, MESSAGE, { fetch: away.fetch })).toEqual({
      ok: false,
      reason: 'later',
      status: null,
      code: null,
      waitMs: null,
    });
    const html = service(() => new Response('<h1>Bad gateway</h1>', { status: 502 }));
    expect(await sendThrough(RESEND, MESSAGE, { fetch: html.fetch })).toMatchObject({
      ok: false,
      reason: 'later',
      status: 502,
      code: null,
    });
  });
});

describe('into the local mailbox', () => {
  it('sends the same email in Mailpit’s words', async () => {
    const { outcome, request, body } = await sent(MAILPIT, REPORT, 'delivery/1');
    expect(outcome).toEqual({ ok: true, id: 'mailpit-1' });
    expect(request.url).toBe('http://127.0.0.1:24324/api/v1/send');
    expect(body).toEqual({
      From: { Email: 'reports@localhost', Name: 'Northlight, Digital' },
      To: [{ Email: 'meera@corvana.example' }],
      Subject: 'Your November report',
      HTML: '<p>Ready</p>',
      Text: 'Ready',
      ReplyTo: [{ Email: 'hello@northlight.example' }],
      Headers: { 'List-Unsubscribe': '<https://app.example.com/u/t/one-click>' },
      Attachments: [{ Filename: 'report.pdf', Content: Buffer.from('%PDF-1.7').toString('base64') }],
    });
  });
});

describe('which way emails go', () => {
  const key = { RESEND_API_KEY: 're_1', EMAIL_FROM: 'Us <noreply@example.com>' };

  it('is Resend once its settings are there, the local mailbox at home, and no way anywhere else', () => {
    expect(transportOf({ APP_ENV: 'production', ...key }, 'x@localhost')).toEqual({
      kind: 'resend',
      apiKey: 're_1',
      from: 'Us <noreply@example.com>',
    });
    expect(transportOf({ APP_ENV: 'development' }, 'x@localhost')).toMatchObject({
      kind: 'mailpit',
      from: 'x@localhost',
    });
    expect(transportOf({ APP_ENV: 'staging' }, 'x@localhost')).toBeNull();
    expect(transportOf({ APP_ENV: 'staging', RESEND_API_KEY: 're_1' }, 'x@localhost')).toBeNull();
  });

  it('takes a build without APP_ENV for a deployment, never for a developer’s machine', () => {
    expect(isLocalEnv({ NODE_ENV: 'production' })).toBe(false);
    expect(isLocalEnv({})).toBe(true);
    expect(isLocalEnv({ APP_ENV: 'test' })).toBe(true);
  });
});

describe('senders', () => {
  it('reads EMAIL_FROM with and without a name', () => {
    expect(parseMailbox('CiteQuotient <noreply@example.com>')).toEqual({
      name: 'CiteQuotient',
      address: 'noreply@example.com',
    });
    expect(parseMailbox('"Cite, Quotient" <noreply@example.com>').name).toBe('Cite, Quotient');
    expect(parseMailbox(' noreply@example.com ')).toEqual({ address: 'noreply@example.com' });
  });

  it('lets a typed name change neither the address nor the next header', () => {
    const from = senderOf('CiteQuotient <noreply@example.com>', {
      fromName: 'Evil <a@evil.example>\r\nBcc: b@evil.example, "x"',
      mailbox: 'reports',
    });
    expect(from.address).toBe('reports@example.com');
    const header = formatMailbox(from);
    expect(header).not.toMatch(/[\r\n]/);
    expect(header).toBe('"Evil  a@evil.example  Bcc: b@evil.example, \\"x\\"" <reports@example.com>');
  });

  it('writes a name in any script', () => {
    expect(formatMailbox({ name: 'नॉर्थलाइट', address: 'r@example.com' })).toBe('"नॉर्थलाइट" <r@example.com>');
    expect(formatMailbox({ name: 'Northlight Digital', address: 'r@example.com' })).toBe(
      'Northlight Digital <r@example.com>',
    );
    expect(formatMailbox({ address: 'r@example.com' })).toBe('r@example.com');
  });
});
