/**
 * Whose report it is (F1-13; step 10 section 4.5): an agency plan's audits carry the agency's name,
 * logo, colour and call to action and nothing of ours, and the Free plan's carry ours. It is frozen
 * with the report, so the page and the PDF stay alike when an agency changes its colours later.
 */
export interface ReportBranding {
  readonly owner: 'agency' | 'ours';
  readonly name: string;
  /** `#rrggbb`, dark enough to read as text on white paper. */
  readonly accent: string;
  /** The logo as a data URL, frozen with the report; null shows the name with the default mark. */
  readonly logo: string | null;
  readonly footer: string | null;
  readonly cta: {
    readonly title: string;
    readonly text: string;
    /** "Book a call"; null when the agency has set no call to action. */
    readonly label: string | null;
    readonly url: string | null;
  };
}

/** What an agency sets once (F6-01); every field may still be empty. */
export interface WorkspaceBranding {
  readonly display_name: string | null;
  readonly accent: string | null;
  /** A PNG, JPEG, WebP or SVG image as a data URL. */
  readonly logo: string | null;
  readonly footer: string | null;
  readonly cta_label: string | null;
  readonly cta_url: string | null;
}

/** An agency that has picked no colour gets the prototype's report blue, never our green. */
export const DEFAULT_AGENCY_ACCENT = '#3a49b8';
/** Our accent as it reads on white (the app's `--acc-ink`). */
export const OUR_ACCENT = '#00733f';

const HEX = /^#[0-9a-f]{6}$/i;

type Channels = [red: number, green: number, blue: number];

const channels = (hex: string): Channels => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/** WCAG contrast against white of a colour: `#rrggbb`, or its channels from 0 to 255. */
export function contrastOnWhite(colour: string | Readonly<Channels>): number {
  const [r, g, b] = (typeof colour === 'string' ? channels(colour) : colour).map((value) => {
    const part = value / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as Channels;
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** The colour itself when it reads on white (4.5:1), otherwise the same hue made dark enough. */
export function readableAccent(hex: string | null, fallback = DEFAULT_AGENCY_ACCENT): string {
  if (hex === null || !HEX.test(hex)) return fallback;
  let parts = channels(hex);
  const text = () => `#${parts.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
  while (contrastOnWhite(text()) < 4.5) parts = parts.map((value) => value * 0.94) as typeof parts;
  return text();
}

/** A link a report may carry: a web address, nothing a click could run. */
export function safeLink(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const filled = (value: string | null | undefined): string | null => value?.trim() || null;

export function reportBranding(input: {
  /** The plan shows the agency's branding and none of ours. */
  readonly whiteLabel: boolean;
  readonly workspaceName: string;
  readonly branding: WorkspaceBranding | null;
  readonly product: { readonly name: string; readonly url: string };
}): ReportBranding {
  const { whiteLabel, branding, product } = input;
  if (!whiteLabel)
    return {
      owner: 'ours',
      name: product.name,
      accent: OUR_ACCENT,
      logo: null,
      footer: null,
      cta: {
        title: 'Track these questions every week',
        text: `Start a 14-day trial of ${product.name}. No card needed.`,
        label: 'Start a trial',
        url: safeLink(product.url),
      },
    };
  const name = filled(branding?.display_name) ?? input.workspaceName;
  const label = filled(branding?.cta_label);
  return {
    owner: 'agency',
    name,
    accent: readableAccent(branding?.accent ?? null),
    logo: filled(branding?.logo),
    footer: filled(branding?.footer),
    cta: {
      title: 'Want to see these numbers move?',
      text: `${name} tracks your questions every week and works through the fixes with you.`,
      label,
      url: label ? safeLink(branding?.cta_url ?? null) : null,
    },
  };
}
