import { describe, expect, it } from 'vitest';
import {
  decodeBody,
  decodeEntities,
  looksLikeChallenge,
  looksLikeChallengeText,
  parseHtml,
  parseJsonLd,
  readHtml,
} from '../src/fetcher/html';

const ARTICLE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Best CRM for small agencies &ndash; Example</title>
  <meta name="description" content="How we compared five CRMs.">
  <meta property="og:type" content="article">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Best CRM"}</script>
  <script type="application/ld+json"><!-- {"@type":"Organization","name":"Example",} --></script>
  <script type="application/ld+json">{ not json at all </script>
  <script src="/app.js"></script>
  <style>body { color: red }</style>
</head>
<body>
  <header class="site-header"><a href="/">Home</a> <a href="/blog">Blog</a></header>
  <nav><ul><li><a href="/a">Products</a></li><li><a href="/b">Pricing</a></li></ul></nav>
  <div id="cookie-banner">We use cookies. <button>Accept</button></div>
  <main>
    <article>
      <header><h1>Best CRM for small agencies</h1></header>
      <p>We compared five CRMs on price, support &amp; reporting.</p>
      <p>Our pick costs <b>$12</b> a month&nbsp;per seat.</p>
      <ul><li>Fast setup</li><li>Good reports</li></ul>
      <table><tr><th>Plan</th><th>Price</th></tr><tr><td>Starter</td><td>$12</td></tr></table>
      <div class="share-buttons social"><a href="/x">Share</a><a href="/y">Tweet</a><a href="/z">Mail</a></div>
      <pre>line one
line two</pre>
    </article>
    <aside>Related: <a href="/other">Other post</a></aside>
  </main>
  <footer>© Example 2026 · <a href="/terms">Terms</a></footer>
  <script>window.track && window.track();</script>
</body>
</html>`;

describe('reader mode (SP-25)', () => {
  const page = readHtml(ARTICLE);

  it('keeps the main text and drops navigation, headers, footers, sidebars, banners and scripts', () => {
    expect(page.text).toBe(
      [
        'Best CRM for small agencies',
        'We compared five CRMs on price, support & reporting.',
        'Our pick costs $12 a month per seat.',
        '- Fast setup',
        '- Good reports',
        'Plan | Price',
        'Starter | $12',
        'line one',
        'line two',
      ].join('\n'),
    );
    for (const furniture of ['Home', 'Products', 'cookies', 'Related', 'Terms', 'Share', 'track', 'color']) {
      expect(page.text).not.toContain(furniture);
    }
  });

  it('reads the title, description and og:type', () => {
    expect(page.title).toBe('Best CRM for small agencies – Example');
    expect(page.description).toBe('How we compared five CRMs.');
    expect(page.ogType).toBe('article');
  });

  it('parses every JSON-LD block that is JSON, forgiving comments and trailing commas', () => {
    expect(page.jsonLd).toEqual([
      { '@context': 'https://schema.org', '@type': 'Article', headline: 'Best CRM' },
      { '@type': 'Organization', name: 'Example' },
    ]);
    expect(parseJsonLd('//<![CDATA[\n{"@type":"FAQPage"}\n//]]>')).toEqual([{ '@type': 'FAQPage' }]);
    expect(parseJsonLd('{"description":"two\nlines"}')).toEqual([{ description: 'two lines' }]);
    expect(parseJsonLd('')).toEqual([]);
  });

  it('leaves out a JSON-LD block nested without end, which could not be stored', () => {
    const nested = (levels: number) => `{"x":${'['.repeat(levels)}${']'.repeat(levels)}}`;
    expect(parseJsonLd(nested(20))).toHaveLength(1);
    expect(parseJsonLd(nested(50_000))).toEqual([]);
  });

  it('reads one <main> or <article> inside another once, and an inner one that stands apart', () => {
    expect(readHtml(`<main><p>One</p><main><p>Two</p></main></main>`).text).toBe('One\nTwo');
    const apart = `<article><p>Post.</p><aside><article><p>${'A long aside. '.repeat(9)}</p></article></aside></article>`;
    expect(readHtml(`<body>${apart}</body>`).text).toMatch(/^A long aside/);
  });

  it.each([
    ['cells without a row', '', '<td>x'],
    ['cells in an endless row', '<main><table><tr>', '\n<td>x</td>'],
    ['one main text inside another', '<main>'.repeat(200), '<li>x'],
    ['one article inside another', '<article>'.repeat(200), '<p>x'],
    ['drawings without a title', '', '<svg><title'],
    ['a drawing with titles never closed', '<svg>', '<title '],
    // CI's runner takes about 20 times as long as a laptop; time that grows with the square takes minutes.
  ])('reads a page made to be slow: %s', { timeout: 30_000 }, (_what, start, piece) => {
    const page = readHtml(start + piece.repeat(Math.ceil(400_000 / piece.length)));
    expect(page.jsonLd).toEqual([]);
  });

  it('counts scripts that run code, not data blocks', () => {
    expect(page.scripts).toBe(2);
  });

  it('reads the body when there is no <main>, and one big <article> when there is one', () => {
    const noMain = readHtml(
      '<html><body><div class="menu"><a href="/1">One</a><a href="/2">Two</a><a href="/3">Three</a></div><p>Plain body text.</p></body></html>',
    );
    expect(noMain.text).toBe('Plain body text.');
    const listing = readHtml(
      `<body><article><p>${'a '.repeat(40)}</p></article><article><p>${'b '.repeat(40)}</p></article></body>`,
    );
    expect(listing.text).toContain('a a');
    expect(listing.text).toContain('b b');
  });

  it('keeps a form that wraps the whole page, but drops a short one', () => {
    const wrapped = readHtml(
      `<body><form id="aspnetForm"><p>${'Real content. '.repeat(50)}</p></form><form><input name="q"> Search</form></body>`,
    );
    expect(wrapped.text).toContain('Real content.');
    expect(wrapped.text).not.toContain('Search');
  });

  it('drops hidden elements', () => {
    const page = readHtml(
      '<body><p>Shown.</p><p hidden>Hidden.</p><div style="display: none">Gone.</div><p aria-hidden="true">Aria.</p></body>',
    );
    expect(page.text).toBe('Shown.');
  });

  it('copes with broken markup: unclosed paragraphs and list items, stray end tags, deep nesting', () => {
    const broken = readHtml('<body><p>One<p>Two<ul><li>A<li>B</ul></div></span><div><p>Three</body>');
    expect(broken.text).toBe('One\nTwo\n- A\n- B\nThree');
    const deep = readHtml(`<body>${'<div>'.repeat(5000)}Deep text${'</div>'.repeat(5000)}</body>`);
    expect(deep.text).toBe('Deep text');
  });

  it('never parses the inside of script, style or svg as markup', () => {
    const root = parseHtml(
      '<body><script>if (a < b) document.write("<p>fake</p>")</script><svg><text>Logo</text></svg><p>Real</p></body>',
    );
    expect(readHtml('<body><script>document.write("<p>fake</p>")</script><p>Real</p></body>').text).toBe(
      'Real',
    );
    expect(JSON.stringify(root)).not.toContain('"tag":"text"');
  });

  it('falls back to og:title, then the first heading, for the title', () => {
    expect(
      readHtml('<head><meta property="og:title" content="OG title"></head><body><h1>H</h1></body>').title,
    ).toBe('OG title');
    expect(readHtml('<body><h1>Heading title</h1></body>').title).toBe('Heading title');
  });
});

describe('what reader mode leaves out (step 12: a page is not said to leave out a name it holds)', () => {
  const lines = (body: string) => readHtml(`<html><body>${body}</body></html>`).otherText?.split('\n') ?? [];
  const FILLER = `<p>${'A long guide to choosing a CRM. '.repeat(10)}</p>`;

  it('keeps menus, sidebars, comments and footers apart from the main text, one piece to a line', () => {
    const page = readHtml(ARTICLE);
    const left = page.otherText?.split('\n') ?? [];
    for (const piece of [
      'Home Blog',
      'Products',
      'Pricing',
      'We use cookies.',
      'Accept',
      'Related: Other post',
      'Share Tweet Mail',
      '© Example 2026 · Terms',
    ])
      expect(left).toContain(piece);
    for (const kept of ['Fast setup', 'Our pick', 'Plan', 'track', 'color']) {
      expect(page.otherText).not.toContain(kept);
    }
  });

  it('keeps the replies of a thread whole', () => {
    expect(
      lines(
        `<main><h1>Which CRM?</h1>${FILLER}</main>` +
          '<div class="comments"><p>We moved to <a href="https://pipeloop.com/x">PipeLoop</a>, and it works.</p>' +
          '<p>Briskly for us.</p></div>',
      ),
    ).toEqual(['We moved to PipeLoop, and it works.', 'Briskly for us.', 'link: pipeloop.com']);
  });

  it('says what images show: their label and their file’s name, those in tables first', () => {
    expect(
      lines(
        `<main>${FILLER}<img src="/hero.jpg" alt="A team">` +
          '<img src="data:image/gif;base64,R0lGOD" data-src="https://cdn.example.com/a/corvana_logo-2x.png?w=64">' +
          '<img src="/_next/image?url=%2Flogos%2Fbriskly.svg&w=64" alt=""><img src="/8f1c.png">' +
          '<table><tr><th>Feature</th><th><img alt="Logo" src="/img/pipeloop.svg"></th></tr></table>' +
          '<svg aria-label="Salesmint"></svg><svg><title>Ledgerly</title><path d="M0 0"/></svg></main>',
      ),
    ).toEqual([
      'image: Logo · pipeloop.svg',
      'image: A team · hero.jpg',
      'image: corvana_logo-2x.png',
      'image: briskly.svg',
      'image: Salesmint',
      'image: Ledgerly',
    ]);
  });

  it('says where links lead: the other site, and the path of a link without words', () => {
    expect(
      lines(
        `<main>${FILLER}<p><a href="https://www.corvana.com/pricing?ref=1">See prices</a> and ` +
          '<a href="/about">about us</a> or <a href="mailto:a@b.example">write</a>.</p>' +
          '<a href="/go/corvana"><img src="/1.png"></a><a href="https://corvana.com/" aria-label="Corvana"></a></main>',
      ),
    ).toEqual(['image: Corvana', 'link: corvana.com', 'link: /go/corvana']);
  });

  it('keeps no more than it needs, and nothing when there is nothing', () => {
    expect(readHtml(`<html><body><p>Only this.</p></body></html>`).otherText).toBeNull();
    const long = readHtml(
      `<main>${FILLER}</main><footer>${Array.from({ length: 5000 }, (_, i) => `<p>Line number ${i} of many</p>`).join('')}` +
        `${Array.from({ length: 2000 }, (_, i) => `<img alt="Picture number ${i}">`).join('')}</footer>`,
    ).otherText;
    expect(long?.length).toBeLessThanOrEqual(36_000);
    expect(long).toContain('image: Picture number 1');
    // Said twice, kept once.
    expect(
      lines(`<main>${FILLER}</main><nav><a href="/a">Home</a></nav><footer><p>Home</p></footer>`),
    ).toEqual(['Home']);
  });
});

describe('character references and character sets', () => {
  it('decodes numeric and common named references, and leaves unknown names alone', () => {
    expect(decodeEntities('&lt;b&gt; &amp; &#169; &#xA9; &eacute; &rsquo; &#150; &notaname; &amp')).toBe(
      '<b> & © © é ’ – &notaname; &',
    );
    expect(decodeEntities('a=1&b=2')).toBe('a=1&b=2');
  });

  it('reads the charset from the header, a <meta> tag or a byte-order mark', () => {
    const latin = Buffer.from('<meta charset="windows-1252"><p>caf\xe9 \x93quoted\x94</p>', 'latin1');
    expect(decodeBody(latin, 'text/html')).toContain('café “quoted”');
    expect(decodeBody(Buffer.from('caf\xe9', 'latin1'), 'text/html; charset=ISO-8859-1')).toBe('café');
    expect(decodeBody(Buffer.from('\ufeffhello', 'utf8'), 'text/html; charset=windows-1252')).toBe('hello');
    expect(decodeBody(Buffer.from('नमस्ते', 'utf8'), null)).toBe('नमस्ते');
    expect(decodeBody(Buffer.from('x', 'utf8'), 'text/html; charset=no-such-charset')).toBe('x');
  });
});

describe('bot challenges', () => {
  it('recognises challenge pages, not ordinary pages that load the same services', () => {
    expect(looksLikeChallenge({ 'cf-mitigated': 'challenge' }, '')).toBe(true);
    expect(looksLikeChallenge({}, '<html><head><title>Just a moment...</title></head></html>')).toBe(true);
    expect(looksLikeChallenge({}, '<script src="https://geo.captcha-delivery.com/captcha/"></script>')).toBe(
      true,
    );
    expect(
      looksLikeChallenge(
        {},
        '<p>Hello</p><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>',
      ),
    ).toBe(false);
    expect(looksLikeChallenge({}, `<p>${'Just a moment... '.repeat(10_000)}</p>`)).toBe(false);
    expect(looksLikeChallengeText('Verifying you are human. This may take a few seconds.')).toBe(true);
    expect(looksLikeChallengeText('Our CRM costs $12 a month.')).toBe(false);
  });
});
