import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchBranding, saveBranding } from '../../lib/workspaces/branding';
import {
  LOGO_CHARS,
  LOGO_WORDS,
  accentWords,
  brandingValues,
  canShrink,
  keepsFile,
  logoAdvice,
  logoFileProblem,
  logoSizes,
  readBranding,
  showsOnPaper,
  type BrandingValues,
} from '../../lib/workspaces/branding-rules';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue, type FakeDb } from './fake-db';

/* The report branding an agency sets once (F1-13): what may be typed, and how it is saved. */

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const NOTHING = {
  display_name: null,
  accent: null,
  logo: null,
  footer: null,
  cta_label: null,
  cta_url: null,
  sender_name: null,
  reply_to: null,
};
const typed = (values: Partial<BrandingValues>) => readBranding({ ...brandingValues(null), ...values });

describe('what may be typed', () => {
  it('reads each field tidied, and an empty one as not set', () => {
    expect(typed({})).toEqual({ branding: NOTHING, problems: {} });
    expect(
      typed({
        displayName: '  Northlight   Digital ',
        accent: '3A49B8',
        logo: PNG,
        footer: 'Northlight Digital · Bengaluru',
        ctaLabel: 'Book a call',
        ctaUrl: 'northlight.example/call',
        senderName: ' Northlight  reports ',
        replyTo: ' Hello@Northlight.example ',
      }),
    ).toEqual({
      branding: {
        display_name: 'Northlight Digital',
        accent: '#3a49b8',
        logo: PNG,
        footer: 'Northlight Digital · Bengaluru',
        cta_label: 'Book a call',
        cta_url: 'https://northlight.example/call',
        sender_name: 'Northlight reports',
        reply_to: 'hello@northlight.example',
      },
      problems: {},
    });
    // What was saved comes back into the form as it was.
    const saved = { ...NOTHING, display_name: 'Northlight', cta_label: 'Call +91 80 5550 0100' };
    expect(readBranding(brandingValues(saved))).toEqual({ branding: saved, problems: {} });
  });

  it('keeps to the lengths the database keeps, on one line', () => {
    expect(typed({ displayName: 'x'.repeat(120) }).problems).toEqual({});
    expect(
      typed({ displayName: 'x'.repeat(121), footer: 'y'.repeat(201), ctaLabel: 'z'.repeat(81) }),
    ).toEqual({
      branding: NOTHING,
      problems: {
        displayName: 'Keep this to 120 characters on one line.',
        footer: 'Keep this to 200 characters on one line.',
        ctaLabel: 'Keep this to 80 characters on one line.',
      },
    });
    expect(Object.keys(typed({ footer: 'one\u0007two' }).problems)).toEqual(['footer']);
  });

  it('takes a sender’s name that mail programs show as a name, and a reply-to that can be written to', () => {
    for (const senderName of ['reports@northlight.example', 'Northlight <reports>', '"Northlight"'])
      expect(typed({ senderName }), senderName).toEqual({
        branding: NOTHING,
        problems: { senderName: 'Leave out @, quotes and < >: this is the name, not the address.' },
      });
    expect(typed({ senderName: 'Priya, Northlight & Co.' }).problems).toEqual({});
    expect(typed({ senderName: 'x'.repeat(81) }).problems).toEqual({
      senderName: 'Keep this to 80 characters on one line.',
    });
    for (const replyTo of [
      'hello',
      'hello@northlight',
      'a b@northlight.example',
      `${'x'.repeat(250)}@a.example`,
    ])
      expect(typed({ replyTo }), replyTo).toEqual({
        branding: NOTHING,
        problems: { replyTo: 'Enter a valid email address.' },
      });
  });

  it('takes a colour only as six hex digits', () => {
    for (const accent of ['red', '#fff', '#12345g', 'rgb(1,2,3)', '##123456'])
      expect(typed({ accent }).problems.accent, accent).toBe('Enter a colour such as #3a49b8.');
  });

  it('takes a link only to a web page, and only with words to click', () => {
    for (const ctaUrl of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'mailto:hello@northlight.example',
      'https://user:secret@northlight.example',
      'ftp://northlight.example',
      'call',
      'two words.example',
      `https://northlight.example/${'x'.repeat(500)}`,
    ]) {
      const { branding, problems } = typed({ ctaLabel: 'Book a call', ctaUrl });
      expect([branding.cta_url, problems.ctaUrl], ctaUrl).toEqual([
        null,
        'Enter a web address such as https://example.com/call.',
      ]);
    }
    expect(typed({ ctaUrl: 'https://northlight.example/call' }).problems).toEqual({
      ctaLabel: 'Say what the link is for, such as “Book a call”.',
    });
  });

  it('takes a logo only as an image of the kinds and size the database keeps', () => {
    for (const logo of [
      'https://northlight.example/logo.png',
      'data:text/html;base64,PGI+',
      'data:image/gif;base64,R0lGODlh',
      'data:image/png;base64,not base64!',
      `data:image/png;base64,${'A'.repeat(LOGO_CHARS)}`,
    ])
      expect(typed({ logo }), logo.slice(0, 40)).toEqual({
        branding: NOTHING,
        problems: { logo: LOGO_WORDS.type },
      });
    expect(typed({ logo: 'data:image/svg+xml;base64,PHN2Zy8+' }).problems).toEqual({});
  });

  it('says how the colour reads on paper, never rounding it up to readable', () => {
    expect(accentWords('#3a49b8')).toMatchObject({
      readable: true,
      words: 'Readable as text and on buttons.',
    });
    expect(accentWords('#ffffff')).toMatchObject({ readable: false, ratio: '1.0:1 on white' });
    // 4.48:1, which rounds to the 4.5 it does not reach.
    expect(accentWords('#777777')).toMatchObject({ readable: false, ratio: '4.4:1 on white' });
  });
});

describe('a logo file', () => {
  it('is refused before it is opened when it is another kind, or over 1 MB', () => {
    expect(logoFileProblem({ type: 'image/png', size: 1024 * 1024 })).toBeNull();
    expect(logoFileProblem({ type: 'image/png', size: 1024 * 1024 + 1 })).toBe(LOGO_WORDS.size);
    expect(logoFileProblem({ type: 'application/pdf', size: 10 })).toBe(LOGO_WORDS.type);
    expect(logoFileProblem({ type: '', size: 10 })).toBe(LOGO_WORDS.type);
  });

  it('is kept as it is when it is small or a drawing, and made smaller otherwise', () => {
    expect(keepsFile('image/png', { width: 640, height: 112 }, PNG)).toBe(true);
    expect(keepsFile('image/png', { width: 641, height: 112 }, PNG)).toBe(false);
    expect(keepsFile('image/png', { width: 100, height: 20 }, 'x'.repeat(LOGO_CHARS + 1))).toBe(false);
    expect(keepsFile('image/svg+xml', { width: 4000, height: 900 }, PNG)).toBe(true);
    expect(canShrink('image/svg+xml')).toBe(false);
    expect(logoSizes({ width: 1280, height: 200 })).toEqual([
      { width: 640, height: 100 },
      { width: 448, height: 70 },
      { width: 320, height: 50 },
    ]);
    // Never larger than it is, and never nothing.
    expect(logoSizes({ width: 90, height: 1 })[0]).toEqual({ width: 90, height: 1 });
    expect(logoSizes({ width: 90, height: 1 }).every(({ height }) => height === 1)).toBe(true);
  });

  it('comes with the prototype’s advice', () => {
    expect(logoAdvice('image/png', { width: 120, height: 40 }, true).words).toBe(
      'Only 120 px wide. It may look blurry in PDFs; 200 px or more is best.',
    );
    expect(logoAdvice('image/png', { width: 400, height: 400 }, true).words).toMatch(/^A square logo works/);
    expect(logoAdvice('image/png', { width: 480, height: 96 }, true)).toEqual({
      good: true,
      words: 'Looks good: 480 × 96 px.',
    });
    expect(logoAdvice('image/svg+xml', { width: 120, height: 40 }, true)).toEqual({
      good: true,
      words: 'Looks good.',
    });
  });

  it('is called too light before anything else, and never good when nobody could look (F6-14, SP-35)', () => {
    expect(logoAdvice('image/png', { width: 120, height: 120 }, false)).toEqual({
      good: false,
      words: 'Much of it is too light to show on white paper. Use the version made for light backgrounds.',
    });
    // A drawing may not say how large it is.
    expect(logoAdvice('image/svg+xml', { width: 0, height: 0 }, null).words).toBe(
      'Its colours could not be checked: look at it in the report header.',
    );
    expect(logoAdvice('image/png', { width: 120, height: 40 }, null).words).toMatch(/^Only 120 px wide/);
  });

  describe('on white paper (F6-14)', () => {
    /** Pixels as a canvas gives them, from a drawing: each letter is a colour, and "." is nothing. */
    const shows = (...rows: string[]) => {
      const colours: Record<string, readonly number[]> = {
        k: [20, 20, 30, 255], // near black
        b: [58, 73, 184, 255], // the report's blue
        o: [255, 152, 0, 255], // orange, 2.2:1
        y: [255, 235, 59, 255], // pale yellow, 1.2:1
        w: [255, 255, 255, 255],
        s: [20, 20, 30, 90], // the soft edge of a dark letter
      };
      return showsOnPaper(
        rows.flatMap((row) => [...row].flatMap((dot) => colours[dot] ?? [0, 0, 0, 0])),
        { width: rows[0]?.length ?? 0, height: rows.length },
      );
    };

    it('can be seen when it is dark or in a strong colour, on nothing or on a white card', () => {
      expect(shows('........', '.k.kk.k.', '.k.k..k.', '........')).toBe(true);
      expect(shows('........', '.sksoo..', '.skso.o.', '........')).toBe(true);
      expect(shows('wwwwwwww', 'wkwkkwkw', 'wkwkwwkw', 'wwwwwwww')).toBe(true);
    });

    it('can be seen as white letters in a dark badge', () => {
      expect(shows('.bbbbbb.', 'bwbwwbwb', 'bwbwbbwb', '.bbbbbb.')).toBe(true);
    });

    it('is lost when it is white or pale, also with a coloured symbol beside a white name', () => {
      expect(shows('........', '.w.ww.w.', '.w.w..w.', '........')).toBe(false);
      expect(shows('..........', '.oo.w.ww.w', '.oo.w.w..w', '..........')).toBe(false);
      expect(shows('........', '.y.yy.y.', '.y.y..y.', '........')).toBe(false);
      // The same without a transparent ground, as a JPEG has it.
      expect(shows('wwwwwwww', 'wywyywyw', 'wywywwyw', 'wwwwwwww')).toBe(false);
      expect(shows('....', '....')).toBe(false);
    });
  });
});

describe('saving it', () => {
  let db: FakeDb;
  const branding = { ...NOTHING, display_name: 'Northlight Digital' };
  beforeEach(() => {
    db = fakeDb();
  });

  it('changes what is there, and adds it the first time', async () => {
    db.on('workspace_branding', 'update', { data: [{ workspace_id: W }], error: null });
    expect(await saveBranding(db.client, W, branding)).toEqual({ ok: true });
    const [change] = db.queriesOn('workspace_branding', 'update');
    expect(change?.payload).toEqual(branding);
    expect(filterValue(change!, 'eq', 'workspace_id')).toBe(W);
    expect(db.queriesOn('workspace_branding', 'insert')).toHaveLength(0);

    db.on('workspace_branding', 'update', { data: [], error: null });
    expect(await saveBranding(db.client, W, branding)).toEqual({ ok: true });
    expect(db.queriesOn('workspace_branding', 'insert')[0]?.payload).toEqual({
      workspace_id: W,
      ...branding,
    });
  });

  it('says who may, when the database refuses', async () => {
    db.on('workspace_branding', 'update', { data: [], error: null });
    db.on('workspace_branding', 'insert', {
      data: null,
      error: { code: '42501', message: 'row-level security' },
    });
    expect(await saveBranding(db.client, W, branding)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });
  });

  it('changes the row another person added meanwhile, and says when nothing could be saved', async () => {
    db.on(
      'workspace_branding',
      'update',
      { data: [], error: null },
      { data: [{ workspace_id: W }], error: null },
    );
    db.on('workspace_branding', 'insert', { data: null, error: { code: '23505', message: 'duplicate key' } });
    expect(await saveBranding(db.client, W, branding)).toEqual({ ok: true });
    expect(db.queriesOn('workspace_branding', 'update')).toHaveLength(2);
    // Never "Saved" when the second try changed nothing either.
    db.on('workspace_branding', 'update', { data: [], error: null });
    expect(await saveBranding(db.client, W, branding)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });

    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.on('workspace_branding', 'update', { data: null, error: { code: '57014', message: 'timeout' } });
    expect(await saveBranding(db.client, W, branding)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.unavailable,
    });
    logged.mockRestore();
  });

  it('is read as it is, or as nothing', async () => {
    expect(await fetchBranding(db.client, W)).toBeNull();
    db.on('workspace_branding', 'select', { data: [branding], error: null });
    expect(await fetchBranding(db.client, W)).toEqual(branding);
    db.on('workspace_branding', 'select', { data: null, error: { message: 'timeout' } });
    await expect(fetchBranding(db.client, W)).rejects.toThrow('timeout');
  });
});
