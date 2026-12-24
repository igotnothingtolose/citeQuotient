import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { domainRecords, lookUpDomain } from '../../lib/email/domain';

/* The sending domain's records (step 13 section 4.9). No test asks a real name server. */

type Zone = Record<string, string[][] | 'none' | 'refused' | 'never'>;
const asked: string[] = [];
const zone = (records: Zone) => (name: string) => {
  asked.push(name);
  const found = records[name] ?? 'none';
  if (found === 'never') return new Promise<string[][]>(() => undefined);
  if (typeof found === 'string')
    return Promise.reject(
      Object.assign(new Error(found), { code: found === 'none' ? 'ENOTFOUND' : 'ESERVFAIL' }),
    );
  return Promise.resolve(found);
};
const ALL: Zone = {
  'send.mail.example.com': [['v=spf1 include:amazonses.com ~all']],
  // A long key comes in pieces.
  'resend._domainkey.mail.example.com': [['p=MIGfMA0GCSqG', 'SIb3DQEBAQUAA4GN']],
  '_dmarc.mail.example.com': [['v=DMARC1; p=none;']],
};

beforeEach(() => {
  asked.length = 0;
});
afterEach(() => vi.useRealTimers());

describe('the sending domain’s records', () => {
  it('are looked for where Resend has them put', async () => {
    expect(await lookUpDomain('mail.example.com', zone(ALL))).toEqual({ SPF: true, DKIM: true, DMARC: true });
    expect(asked.sort()).toEqual(Object.keys(ALL).sort());
  });

  it('are missing when a name has none, or something else', async () => {
    expect(await lookUpDomain('mail.example.com', zone({}))).toEqual({
      SPF: false,
      DKIM: false,
      DMARC: false,
    });
    expect(
      await lookUpDomain(
        'mail.example.com',
        zone({
          'send.mail.example.com': [['google-site-verification=abc']],
          // A key that was taken back.
          'resend._domainkey.mail.example.com': [['v=DKIM1; p=']],
          '_dmarc.mail.example.com': [['v=spf1 -all']],
        }),
      ),
    ).toEqual({ SPF: false, DKIM: false, DMARC: false });
    expect(
      (
        await lookUpDomain(
          'mail.example.com',
          zone({ 'resend._domainkey.mail.example.com': [['v=DKIM1; k=rsa; p=MIGf']] }),
        )
      ).DKIM,
    ).toBe(true);
  });

  it('go by the domain above for DMARC, as mailboxes do', async () => {
    const above = zone({ '_dmarc.example.com': [['v=DMARC1; p=quarantine']] });
    expect((await lookUpDomain('mail.example.com', above)).DMARC).toBe(true);
    expect(asked).toContain('_dmarc.example.com');
    expect(asked).not.toContain('_dmarc.com');
  });

  it('are not checked when nobody answers, rather than missing (SP-35)', async () => {
    const refused = zone({
      'send.mail.example.com': 'refused',
      'resend._domainkey.mail.example.com': 'refused',
      '_dmarc.mail.example.com': 'refused',
    });
    const none = { SPF: null, DKIM: null, DMARC: null };
    expect(await lookUpDomain('mail.example.com', refused)).toEqual(none);
    expect(await lookUpDomain('localhost', zone({}))).toEqual(none);

    vi.useFakeTimers();
    const slow = lookUpDomain('mail.example.com', zone({ ...ALL, 'send.mail.example.com': 'never' }));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await slow).toEqual({ SPF: null, DKIM: true, DMARC: true });
  });

  it('are remembered: an hour when all are there, five minutes when one is missing', async () => {
    const minutes = (count: number) => count * 60_000;
    const good = zone({
      'send.good.example': ALL['send.mail.example.com']!,
      'resend._domainkey.good.example': ALL['resend._domainkey.mail.example.com']!,
      '_dmarc.good.example': ALL['_dmarc.mail.example.com']!,
    });
    expect(await domainRecords('reports@good.example', 0, good)).toEqual({
      SPF: true,
      DKIM: true,
      DMARC: true,
    });
    const before = asked.length;
    await domainRecords('Reports@Good.example', minutes(59), good);
    expect(asked).toHaveLength(before);
    await domainRecords('reports@good.example', minutes(61), good);
    expect(asked.length).toBeGreaterThan(before);

    await domainRecords('reports@bad.example', 0, zone({}));
    const missing = asked.length;
    await domainRecords('reports@bad.example', minutes(4), zone({}));
    expect(asked).toHaveLength(missing);
    await domainRecords('reports@bad.example', minutes(6), zone({}));
    expect(asked.length).toBeGreaterThan(missing);
  });
});
