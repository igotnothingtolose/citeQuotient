/**
 * The only addresses an answer may link to (F3-02): absolute http and https web addresses with no
 * sign-in details in them. Anything else (`javascript:`, `data:`, `vbscript:`, `file:`, relative and
 * protocol-relative addresses, addresses with spaces or control characters) is shown as text.
 */
export function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  // Browsers strip tabs and line breaks inside an address ("java\nscript:"): refuse them outright.
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (trimmed === '' || /[\u0000-\u0020\u007f-\u009f]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url.href;
}

/** The site an address belongs to, without `www.`, for a link's label: `lh3.googleusercontent.com`. */
export function hostOf(href: string): string {
  try {
    return new URL(href).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
