import { createHmac } from 'node:crypto';

// Messages as Resend's webhooks send and sign them. The addresses are made up.

export const WEBHOOK_SECRET = `whsec_${Buffer.alloc(24, 7).toString('base64')}`;
export const DELIVERY = '0b5c1d2e-7f3a-4b1c-8d2e-000000000001';
export const ADDRESS = 'priya@corvana.example';

export function resendMessage(
  type: string,
  data: Record<string, unknown> = {},
  tags: unknown = { delivery: DELIVERY },
): string {
  return JSON.stringify({
    type,
    created_at: '2026-12-01T03:31:07.250Z',
    data: {
      broadcast_id: null,
      created_at: '2026-12-01T03:30:01.000Z',
      email_id: '56761188-7520-42d8-8898-ff6fc54ce618',
      from: 'Northlight Digital <reports@mail.example.com>',
      to: [ADDRESS],
      subject: 'Your November AI visibility report for Corvana CRM',
      tags,
      ...data,
    },
  });
}

export const signatureOf = (secret: string, id: string, timestamp: number, body: string): string =>
  `v1,${createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64')}`;
