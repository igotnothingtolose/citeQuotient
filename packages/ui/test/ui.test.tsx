import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ACCENT, Logo, PRODUCT } from '../src';

const read = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../src/${file}`, import.meta.url)), 'utf8');

describe('brand', () => {
  it("uses the product's name (FD-01) and the prototype's accent", () => {
    expect(PRODUCT.name).toBe('CiteQuotient');
    expect(ACCENT).toBe('#00a862');
  });

  it('renders the logo as decorative SVG at the requested size', () => {
    const svg = renderToStaticMarkup(<Logo size={26} />);
    expect(svg).toContain('width="26"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('M6.5 15.6a5.5 5.5 0 0 1 11 0');
    expect(svg.match(new RegExp(ACCENT, 'g'))).toHaveLength(3);
  });
});

describe('tokens.css', () => {
  const css = read('tokens.css');

  it.each([
    ['--acc', '#00a862'],
    ['--bg', 'light-dark(#fff, #07130d)'],
    ['--ink', 'light-dark(#0b0b10, #e8f1ec)'],
    ['--warn', 'light-dark(#b04305, #f4a76f)'],
    ['--bad', 'light-dark(#b42318, #f49d93)'],
    ['--info', 'light-dark(#3347b8, #a9b6ff)'],
  ])('keeps the prototype value of %s', (name, value) => {
    expect(css).toContain(`${name}: ${value};`);
  });

  it('uses the three prototype typefaces', () => {
    expect(css).toContain("'Inter'");
    expect(css).toContain("'Space Grotesk'");
    expect(css).toContain("'Noto Sans Devanagari'");
  });
});
