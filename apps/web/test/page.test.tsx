import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import HomePage from '../app/page';

describe('holding page', () => {
  it("shows the prototype's logo and product name", () => {
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain('<svg');
    expect(html).toContain('AEO Platform');
  });
});
