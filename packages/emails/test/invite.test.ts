import { describe, expect, it } from 'vitest';
import { escapeHtml, inviteEmail, oneLine } from '../src/index';

const base = {
  product: 'CiteQuotient',
  workspaceName: 'Northlight Digital',
  inviterName: 'Asha Rao',
  role: 'member' as const,
  acceptUrl: 'https://app.example.com/invite/abc_DEF-123',
  expiresAt: new Date('2026-12-22T09:05:00Z'),
};

describe('inviteEmail (SP-06, SP-29)', () => {
  it('names the inviter, the workspace, the role, the link and when it expires (in UTC)', () => {
    const email = inviteEmail(base);
    expect(email.subject).toBe('Asha Rao invited you to Northlight Digital on CiteQuotient');
    expect(email.text).toContain(
      'Asha Rao invited you to join Northlight Digital on CiteQuotient as a Member.',
    );
    expect(email.text).toContain('Accept the invite: https://app.example.com/invite/abc_DEF-123');
    expect(email.text).toContain('expires on 22 Dec 2026, 09:05 UTC');
    expect(email.html).toContain('href="https://app.example.com/invite/abc_DEF-123"');
    expect(email.html).toContain('<b>Northlight Digital</b> as a Member.');
  });

  it('says what an Admin can do', () => {
    const email = inviteEmail({ ...base, role: 'admin' });
    expect(email.text).toContain('as an Admin.');
    expect(email.text).toContain('everything except billing');
  });

  it('escapes names people typed, and keeps the subject on one line', () => {
    const email = inviteEmail({
      ...base,
      workspaceName: 'Acme <script>alert("x")</script>\r\nBcc: someone@example.com',
      inviterName: "O'Brien & Co",
    });
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.subject).toBe(
      'O\'Brien & Co invited you to Acme <script>alert("x")</script> Bcc: someone@example.com on CiteQuotient',
    );
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('Acme &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(email.html).toContain('O&#39;Brien &amp; Co');
  });
});

describe('helpers', () => {
  it('escapeHtml covers every character that matters in text and attributes', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('oneLine collapses whitespace of every kind', () => {
    expect(oneLine('  a\tb\r\n c d  ')).toBe('a b c d');
  });
});
