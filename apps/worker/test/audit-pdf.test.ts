import { describe, expect, it } from 'vitest';
import { pdfService } from '../src/audit/pdf';

/*
 * The worker's side of the PDF service (step 10 section 4.5). Printing, storing and trying again are
 * tested against the database in audit.int.test.ts; the service itself in apps/renderer.
 */

const TOKEN = 'r'.repeat(40);
const PATH = `/a/${'test-audit-report-token'.padEnd(43, '0')}`;
const PDF = new TextEncoder().encode('%PDF-1.4 six pages');

/** A PDF service that gives these answers, one a call, and keeps what it was sent. */
function service(...answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = ((url: URL, init: RequestInit) => {
    calls.push({ url: url.href, init });
    const answer = answers.shift()!;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }) as unknown as typeof fetch;
  const print = pdfService({ url: 'http://renderer.railway.internal:8090', token: TOKEN, fetch: fake });
  return { calls, print };
}

const refused = async (answer: Response | Error): Promise<string> =>
  service(answer)
    .print(PATH)
    .then(
      () => 'printed',
      (error: Error) => error.message,
    );

describe('the PDF service, as the worker calls it', () => {
  it('asks for a report’s path with the token, and takes a PDF', async () => {
    const { calls, print } = service(new Response(PDF, { headers: { 'content-type': 'application/pdf' } }));
    expect(await print(PATH)).toEqual(PDF);
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls as [(typeof calls)[0]];
    expect(url).toBe('http://renderer.railway.internal:8090/pdf');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path: PATH }),
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('says why there is none, and never repeats the report’s address or the token', async () => {
    const words = [
      await refused(Response.json({ error: 'page', reason: 'the page answered HTTP 401' }, { status: 502 })),
      await refused(Response.json({ error: 'token' }, { status: 401 })),
      await refused(new Response('Bad Gateway', { status: 502 })),
      await refused(new Response('<!doctype html>')),
      await refused(new TypeError('fetch failed')),
    ];
    expect(words).toEqual([
      'the PDF service answered HTTP 502 (the page answered HTTP 401)',
      'the PDF service answered HTTP 401 (token)',
      'the PDF service answered HTTP 502',
      'the PDF service sent no PDF',
      'fetch failed',
    ]);
    for (const word of words) {
      expect(word).not.toContain(PATH);
      expect(word).not.toContain(TOKEN);
    }
  });

  it('gives up on a service that does not answer', async () => {
    const silent = ((_: URL, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error));
      })) as unknown as typeof fetch;
    const print = pdfService({ url: 'http://localhost:8090', token: TOKEN, fetch: silent, timeoutMs: 20 });
    await expect(print(PATH)).rejects.toThrow(/timeout/i);
  });
});
