import { contrastOnWhite, safeLink } from '@cq/audit/branding';
import type { ReportSender } from '@cq/reports/branding';
import { parseEmail } from '../auth/input';

/*
 * The report branding an agency sets once (F1-13, F6-01): what may be typed, and what a logo must be. The
 * form and its Server Action share these rules, and the database checks the same limits again.
 */

/** The form as typed; empty means not set. */
export interface BrandingValues {
  readonly displayName: string;
  readonly accent: string;
  /** The image as a data URL. */
  readonly logo: string;
  /** The name report emails come from. */
  readonly senderName: string;
  readonly replyTo: string;
  readonly footer: string;
  readonly ctaLabel: string;
  readonly ctaUrl: string;
}

export type BrandingField = keyof BrandingValues;

export const BRANDING_LIMITS = {
  displayName: 120,
  senderName: 80,
  footer: 200,
  ctaLabel: 80,
  ctaUrl: 500,
} as const;

export const brandingValues = (branding: ReportSender | null): BrandingValues => ({
  displayName: branding?.display_name ?? '',
  accent: branding?.accent ?? '',
  logo: branding?.logo ?? '',
  senderName: branding?.sender_name ?? '',
  replyTo: branding?.reply_to ?? '',
  footer: branding?.footer ?? '',
  ctaLabel: branding?.cta_label ?? '',
  ctaUrl: branding?.cta_url ?? '',
});

/** The longest data URL the database keeps. */
export const LOGO_CHARS = 300_000;
const LOGO_URL = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/;

/** A web address as typed, with "https://" added where it was left out; null when it is not one. */
function webAddress(typed: string): string | null {
  const link = safeLink(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  if (link === null || link.length > BRANDING_LIMITS.ctaUrl) return null;
  const { hostname, username, password } = new URL(link);
  return hostname.includes('.') && username === '' && password === '' ? link : null;
}

/** What the values say, and what is wrong with them; a field with a problem counts as not set. */
export function readBranding(values: BrandingValues): {
  readonly branding: ReportSender;
  readonly problems: Partial<Record<BrandingField, string>>;
} {
  const problems: Partial<Record<BrandingField, string>> = {};
  const line = (field: 'displayName' | 'senderName' | 'footer' | 'ctaLabel'): string | null => {
    const value = values[field].trim().replace(/\s+/g, ' ');
    if (value === '') return null;
    if (value.length <= BRANDING_LIMITS[field] && !/\p{Cc}/u.test(value)) return value;
    problems[field] = `Keep this to ${BRANDING_LIMITS[field]} characters on one line.`;
    return null;
  };
  const display_name = line('displayName');
  const footer = line('footer');
  const cta_label = line('ctaLabel');

  let sender_name = line('senderName');
  // Mail programs take such a name for a disguise, or for an address of its own.
  if (sender_name !== null && /[<>"@]/.test(sender_name)) {
    sender_name = null;
    problems.senderName = 'Leave out @, quotes and < >: this is the name, not the address.';
  }
  const reply_to = values.replyTo.trim() === '' ? null : parseEmail(values.replyTo);
  if (reply_to === null && values.replyTo.trim() !== '') problems.replyTo = 'Enter a valid email address.';

  const colour = values.accent.trim().toLowerCase().replace(/^#?/, '#');
  let accent: string | null = null;
  if (/^#[0-9a-f]{6}$/.test(colour)) accent = colour;
  else if (colour !== '#') problems.accent = 'Enter a colour such as #3a49b8.';

  let logo: string | null = values.logo === '' ? null : values.logo;
  if (logo !== null && (logo.length > LOGO_CHARS || !LOGO_URL.test(logo))) {
    logo = null;
    problems.logo = LOGO_WORDS.type;
  }

  const typedLink = values.ctaUrl.trim();
  const cta_url = typedLink === '' ? null : webAddress(typedLink);
  if (typedLink !== '' && cta_url === null)
    problems.ctaUrl = 'Enter a web address such as https://example.com/call.';
  else if (cta_url !== null && cta_label === null)
    problems.ctaLabel ??= 'Say what the link is for, such as “Book a call”.';

  return {
    branding: { display_name, accent, logo, footer, cta_label, cta_url, sender_name, reply_to },
    problems,
  };
}

/** How a colour reads on a report's white paper, in the words next to it. */
export function accentWords(accent: string): { readable: boolean; ratio: string; words: string } {
  const contrast = contrastOnWhite(accent);
  const readable = contrast >= 4.5;
  return {
    readable,
    // Rounded down, so 4.46 does not read as the 4.5 it falls short of.
    ratio: `${(Math.floor(contrast * 10) / 10).toFixed(1)}:1 on white`,
    words: readable
      ? 'Readable as text and on buttons.'
      : 'Too light for text on white, which needs 4.5:1. Reports use a darker shade of it.',
  };
}

// The logo -------------------------------------------------------------------------------------------

const SVG = 'image/svg+xml';
export const LOGO_TYPES: readonly string[] = ['image/png', 'image/jpeg', SVG, 'image/webp'];
const LOGO_FILE_BYTES = 1024 * 1024;
/** Four times what a report's header shows, which prints sharply. */
const LOGO_BOX = { width: 640, height: 112 };

export const LOGO_WORDS = {
  type: 'Choose a PNG, JPEG, WebP or SVG image.',
  size: 'That file is over 1 MB. Use a smaller logo.',
  unreadable: 'That image could not be opened. Export it again as a PNG or an SVG.',
  detailed: 'That image is too detailed to keep. Use a simpler one.',
} as const;

/** Why a file cannot be the logo, before it is opened. */
export function logoFileProblem(file: { readonly type: string; readonly size: number }): string | null {
  if (!LOGO_TYPES.includes(file.type)) return LOGO_WORDS.type;
  return file.size > LOGO_FILE_BYTES ? LOGO_WORDS.size : null;
}

export interface LogoSize {
  readonly width: number;
  readonly height: number;
}

/** The sizes to keep an image at, the largest first; none is larger than the image itself. */
export function logoSizes({ width, height }: LogoSize): LogoSize[] {
  const fit = Math.min(1, LOGO_BOX.width / width, LOGO_BOX.height / height);
  return [1, 0.7, 0.5].map((part) => ({
    width: Math.max(1, Math.round(width * fit * part)),
    height: Math.max(1, Math.round(height * fit * part)),
  }));
}

/** Whether a file is kept as it is: a drawing scales by itself, and a small image needs no change. */
export const keepsFile = (type: string, size: LogoSize, dataUrl: string): boolean =>
  dataUrl.length <= LOGO_CHARS &&
  (type === SVG || (size.width <= LOGO_BOX.width && size.height <= LOGO_BOX.height));

/** Whether an image may be made smaller to fit. A drawing may not: it would lose what makes it sharp. */
export const canShrink = (type: string): boolean => type !== SVG;

/** What to expect of a logo, in the prototype's words. */
export function logoAdvice(type: string, { width, height }: LogoSize): { good: boolean; words: string } {
  if (type !== SVG && width < 200)
    return {
      good: false,
      words: `Only ${width} px wide. It may look blurry in PDFs; 200 px or more is best.`,
    };
  if (height > 0 && width / height < 1.2)
    return { good: false, words: 'A square logo works, but a wide wordmark reads better in report headers.' };
  return { good: true, words: type === SVG ? 'Looks good.' : `Looks good: ${width} × ${height} px.` };
}
