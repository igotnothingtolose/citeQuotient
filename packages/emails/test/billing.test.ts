import { describe, expect, it } from 'vitest';
import { billingEmail, type BillingEmailInput } from '../src/index';

const base: BillingEmailInput = {
  product: 'CiteQuotient',
  workspaceName: 'Northlight Digital',
  subject: 'Your renewal on 21 Dec: ₹29,498.82 to pay',
  paragraphs: ['The plan renews on 21 Dec 2026.', 'Pay it before that day and nothing changes.'],
  button: { label: 'Pay ₹29,498.82', url: 'https://pay.example.com/plink?id=1&for=2' },
  billingUrl: 'https://app.example.com/w/1/billing',
};

describe('billingEmail (step 15 sections 4.5 to 4.8)', () => {
  it('says the same as text and as HTML, with the payment page first and ours beside it', () => {
    const email = billingEmail(base);
    expect(email.subject).toBe(base.subject);
    expect(email.text).toBe(
      [
        'The plan renews on 21 Dec 2026.',
        'Pay it before that day and nothing changes.',
        'Pay ₹29,498.82: https://pay.example.com/plink?id=1&for=2',
        'Your plan and your invoices are on the billing page: https://app.example.com/w/1/billing',
        'You get this email because you own the workspace Northlight Digital.',
        '— CiteQuotient',
      ].join('\n\n'),
    );
    expect(email.html).toContain('href="https://pay.example.com/plink?id=1&amp;for=2"');
    expect(email.html).toContain('>Pay ₹29,498.82</a>');
    expect(email.html).toContain(
      'href="https://app.example.com/w/1/billing" style="color:#5a616e">Your plan and your invoices are on the billing page</a>',
    );
  });

  it('has one button when that leads to our own page', () => {
    const email = billingEmail({
      ...base,
      button: { label: 'Choose a plan', url: 'https://app.example.com/w/1/billing' },
      billingUrl: null,
    });
    expect(email.text).not.toContain('Your plan and your invoices');
    expect(email.html.match(/<a /g)).toHaveLength(1);
  });

  it('escapes the names people gave, and keeps the subject on one line', () => {
    const email = billingEmail({
      ...base,
      workspaceName: '<b>North</b>\nlight',
      subject: 'On 9 Jan 2027 <b>North</b>\r\nlight is deleted',
      paragraphs: ['The workspace <b>North</b>\nlight is deleted.'],
    });
    expect(email.subject).toBe('On 9 Jan 2027 <b>North</b> light is deleted');
    expect(email.html).not.toContain('<b>North');
    expect(email.html).toContain('The workspace &lt;b&gt;North&lt;/b&gt; light is deleted.');
  });
});
