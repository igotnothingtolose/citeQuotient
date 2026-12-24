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

/** Under this contrast a shape can hardly be told from white paper; WCAG sets no minimum for logos. */
const FAINT = 1.5;

/** What white paper shows of a pixel: its ink, a mark too faint to tell from the paper, or nothing. */
function onPaper(red: number, green: number, blue: number, alpha: number): 'ink' | 'faint' | 'nothing' {
  const mixed = (value: number) => 255 - ((255 - value) * alpha) / 255;
  if (contrastOnWhite([mixed(red), mixed(green), mixed(blue)]) >= FAINT) return 'ink';
  return alpha >= 128 ? 'faint' : 'nothing';
}

/**
 * Whether a logo can be seen on a report's white paper (F6-14), from its pixels as a canvas gives them:
 * more of its outline has to stand out from the paper than is lost on it. Its outline and not its area:
 * white letters in a dark badge can be read, and dark ones on a white card. A white name beside a coloured
 * symbol cannot, and that is the version an agency has for its dark web page.
 */
export function showsOnPaper(rgba: ArrayLike<number>, { width, height }: LogoSize): boolean {
  const pixels = Array.from({ length: width * height }, (_, index) => {
    const [red = 0, green = 0, blue = 0, alpha = 0] = [0, 1, 2, 3].map((part) => rgba[index * 4 + part]);
    return onPaper(red, green, blue, alpha);
  });
  const at = (x: number, y: number) => (x < width && y < height ? pixels[y * width + x] : undefined);
  let seen = 0;
  let lost = 0;
  const outline = (one: ReturnType<typeof at>, other: ReturnType<typeof at>) => {
    if (one === other) return;
    if (one === 'ink' || other === 'ink') seen += 1;
    // Where a light card meets the edge of its image, nothing was drawn that could be lost.
    else if (one && other) lost += 1;
  };
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      outline(at(x, y), at(x + 1, y));
      outline(at(x, y), at(x, y + 1));
    }
  return seen > lost;
}

/**
 * What to expect of a logo: whether paper shows it, null when nobody could look, then its size and shape in
 * the prototype's words. It is advice, and the preview beside it shows the same: any logo can be kept.
 */
export function logoAdvice(
  type: string,
  { width, height }: LogoSize,
  shows: boolean | null,
): { good: boolean; words: string } {
  if (shows === false)
    return {
      good: false,
      words: 'Much of it is too light to show on white paper. Use the version made for light backgrounds.',
    };
  if (type !== SVG && width < 200)
    return {
      good: false,
      words: `Only ${width} px wide. It may look blurry in PDFs; 200 px or more is best.`,
    };
  if (height > 0 && width / height < 1.2)
    return { good: false, words: 'A square logo works, but a wide wordmark reads better in report headers.' };
  if (shows === null)
    return { good: true, words: 'Its colours could not be checked: look at it in the report header.' };
  return { good: true, words: type === SVG ? 'Looks good.' : `Looks good: ${width} × ${height} px.` };
}
