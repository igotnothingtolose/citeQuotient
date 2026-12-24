'use client';

import '@cq/audit/report.css';
import { CallToAction, DEFAULT_AGENCY_ACCENT, ReportMark, accentStyle } from '@cq/audit/branding';
import { agencyPath } from '@cq/core';
import { clientReportBranding, type ClientReportBranding } from '@cq/reports/branding';
import { startTransition, useActionState, useId, useRef, useState, type FormEvent } from 'react';
import {
  LOGO_CHARS,
  LOGO_TYPES,
  LOGO_WORDS,
  accentWords,
  canShrink,
  keepsFile,
  logoAdvice,
  logoFileProblem,
  logoSizes,
  readBranding,
  showsOnPaper,
  type BrandingField,
  type BrandingValues,
  type LogoSize,
} from '../../../../../lib/workspaces/branding-rules';
import { saveBrandingAction } from '../../../actions';
import { Icon } from '../../../shell/icons';
import type { FormState } from '../../../states';

const NOTHING_YET: FormState = {};

interface LogoNote {
  readonly good: boolean;
  readonly words: string;
}

const asDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    const unreadable = () => reject(new Error('unreadable'));
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : unreadable());
    reader.onerror = unreadable;
    reader.readAsDataURL(file);
  });

const opened = (dataUrl: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('unreadable'));
    image.src = dataUrl;
  });

function drawn(image: HTMLImageElement, { width, height }: LogoSize): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')?.drawImage(image, 0, 0, width, height);
  return canvas;
}

/**
 * Whether white paper shows the image, looked at in the size a report gets it. Null when that cannot be
 * told: a drawing may not say how large it is, and a browser may keep an image's pixels to itself.
 */
function seenOnPaper(image: HTMLImageElement, size: LogoSize): boolean | null {
  const [largest] = logoSizes(size);
  if (!largest || size.width === 0 || size.height === 0) return null;
  try {
    const pixels = drawn(image, largest).getContext('2d')?.getImageData(0, 0, largest.width, largest.height);
    return pixels ? showsOnPaper(pixels.data, largest) : null;
  } catch {
    return null;
  }
}

/** The chosen file as the workspace keeps it: as it is when it is small, otherwise made smaller. */
async function readLogo(file: File): Promise<{ logo: string | null; note: LogoNote }> {
  const refused = (words: string) => ({ logo: null, note: { good: false, words } });
  const problem = logoFileProblem(file);
  if (problem) return refused(problem);
  let original: string;
  let image: HTMLImageElement;
  try {
    original = await asDataUrl(file);
    image = await opened(original);
  } catch {
    return refused(LOGO_WORDS.unreadable);
  }
  const size = { width: image.naturalWidth, height: image.naturalHeight };
  const note = logoAdvice(file.type, size, seenOnPaper(image, size));
  if (keepsFile(file.type, size, original)) return { logo: original, note };
  if (canShrink(file.type)) {
    for (const smallerSize of logoSizes(size)) {
      const canvas = drawn(image, smallerSize);
      for (const type of ['image/png', 'image/webp']) {
        const smaller = canvas.toDataURL(type, 0.92);
        if (smaller.length <= LOGO_CHARS) return { logo: smaller, note };
      }
    }
  }
  return refused(LOGO_WORDS.detailed);
}

/** The words of a report that is not anybody's, to show the look on. */
export interface BrandingSample {
  readonly client: string;
  readonly eyebrow: string;
  readonly headline: string;
  readonly email: { readonly subject: string; readonly text: string };
}

/**
 * The prototype's Branding form (F6-01): what every report, audit, PDF, email and client view link of the
 * workspace carries. The previews are drawn by the report's own parts, so they show what a client will.
 */
export function BrandingForm({
  workspaceId,
  workspaceName,
  ownerEmail,
  address,
  host,
  sample,
  start,
}: {
  workspaceId: string;
  workspaceName: string;
  /** Where answers go until a reply-to is set. */
  ownerEmail: string | null;
  /** The address report emails come from; null on a server that sends none. */
  address: string | null;
  /** Where reports live: `app.example.com`. */
  host: string;
  sample: BrandingSample;
  start: BrandingValues;
}) {
  const ids = useId();
  const [values, setValues] = useState(start);
  const [note, setNote] = useState<LogoNote | null>(null);
  const [tried, setTried] = useState(false);
  const [sent, setSent] = useState<BrandingValues | null>(null);
  const [state, formAction, pending] = useActionState(saveBrandingAction, NOTHING_YET);
  const chosen = useRef(0);

  const { branding, problems } = readBranding(values);
  const shown = tried ? problems : {};
  const accent = branding.accent ?? DEFAULT_AGENCY_ACCENT;
  const reads = accentWords(accent);
  const look = clientReportBranding({
    whiteLabel: true,
    workspaceName,
    branding,
    ownerEmail,
    product: { name: workspaceName, url: '' },
  });
  const set = (field: BrandingField, value: string) =>
    setValues((current) => ({ ...current, [field]: value }));

  const chooseLogo = async (file: File | undefined) => {
    if (!file) return;
    const turn = (chosen.current += 1);
    const read = await readLogo(file);
    // A later choice, or "Remove", wins over a slower file.
    if (turn !== chosen.current) return;
    setNote(read.note);
    if (read.logo !== null) set('logo', read.logo);
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTried(true);
    if (Object.keys(problems).length > 0) return;
    setSent(values);
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };

  const line = (
    field: 'displayName' | 'senderName' | 'replyTo' | 'footer' | 'ctaLabel' | 'ctaUrl',
    label: string,
    placeholder: string,
  ) => (
    <div className="field">
      <label htmlFor={`${ids}-${field}`}>{label}</label>
      <input
        id={`${ids}-${field}`}
        name={field}
        type={field === 'replyTo' ? 'email' : 'text'}
        value={values[field]}
        onChange={(event) => set(field, event.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        aria-invalid={shown[field] ? true : undefined}
        aria-describedby={shown[field] ? `${ids}-${field}-problem` : undefined}
      />
      {shown[field] ? (
        <span className="err" id={`${ids}-${field}-problem`}>
          {shown[field]}
        </span>
      ) : null}
    </div>
  );

  return (
    <div className="grid g2">
      <form className="card" onSubmit={save} noValidate>
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="logo" value={values.logo} />
        {line('displayName', 'Display name', workspaceName)}
        <div className="field" role="group" aria-labelledby={`${ids}-logo`}>
          <span className="lbl" id={`${ids}-logo`}>
            Logo
          </span>
          <div className="logoprev">
            {branding.logo ? (
              // The person's own file, as a data URL: there is nothing to fetch or optimise.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={branding.logo} alt="Your logo" />
            ) : (
              <span className="small">Using the default mark. Upload a PNG or SVG at least 200 px wide.</span>
            )}
          </div>
          <div className="row">
            <label className="btn sm">
              <Icon name="upload" size={15} />
              Upload logo
              <input
                type="file"
                className="sr"
                accept={LOGO_TYPES.join(',')}
                onChange={(event) => {
                  void chooseLogo(event.target.files?.[0]);
                  // The same file can be chosen again after "Remove".
                  event.target.value = '';
                }}
              />
            </label>
            {values.logo ? (
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => {
                  chosen.current += 1;
                  setNote(null);
                  set('logo', '');
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
          <span
            className="small"
            role="status"
            style={{ color: note && !note.good ? 'var(--warn)' : 'var(--acc-ink)' }}
          >
            {shown.logo ?? note?.words}
          </span>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-accent`}>Accent colour</label>
          <div className="row">
            <input
              type="color"
              className="swatch"
              value={accent}
              onChange={(event) => set('accent', event.target.value)}
              aria-label="Pick the accent colour"
            />
            <input
              id={`${ids}-accent`}
              name="accent"
              type="text"
              className="mono"
              value={values.accent}
              onChange={(event) => set('accent', event.target.value)}
              placeholder={DEFAULT_AGENCY_ACCENT}
              autoComplete="off"
              spellCheck={false}
              style={{ width: 130 }}
              aria-invalid={shown.accent ? true : undefined}
              aria-describedby={`${ids}-accent-hint`}
            />
            <span className={`pill ${reads.readable ? 'p-up' : 'p-down'}`}>{reads.ratio}</span>
          </div>
          <span className={shown.accent ? 'err' : 'hint'} id={`${ids}-accent-hint`}>
            {shown.accent ?? reads.words}
          </span>
        </div>
        <div className="grid g2">
          {line('senderName', 'Email sender name', look.name)}
          {line('replyTo', 'Reply-to', ownerEmail ?? 'hello@example.com')}
        </div>
        {line('footer', 'Footer', `${workspaceName} · Bengaluru`)}
        <div className="grid g2">
          {line('ctaLabel', 'Call to action', 'Book a call')}
          {line('ctaUrl', 'Link', 'https://example.com/call')}
        </div>
        <p className="small muted">
          Reports live at {host}/r/{agencyPath(look.name)}. Custom report domains come later, with the Scale
          plan.
        </p>
        <div className="row mt16">
          <button type="submit" className="btn pri" disabled={pending}>
            {pending ? 'Saving…' : 'Save branding'}
          </button>
          <span className="small" role="status">
            {values === sent && !pending ? (state.notice ?? '') : ''}
          </span>
        </div>
        {Object.keys(shown).length > 0 ? (
          <p className="err mt8" role="alert">
            Nothing was saved yet: correct the fields marked above.
          </p>
        ) : values === sent && !pending && state.error ? (
          <p className="err mt8" role="alert">
            {state.error}
          </p>
        ) : null}
      </form>
      <div>
        <p className="lbl mb8">Report header and call to action</p>
        <ReportPreview look={look} sample={sample} />
        <p className="lbl mt16 mb8">Email</p>
        <EmailPreview look={look} address={address} sample={sample} />
        <p className="small muted mt8">
          An invented client, to show the look. A report that is already out keeps the branding it went out
          with.
        </p>
      </div>
    </div>
  );
}

const ReportPreview = ({ look, sample }: { look: ClientReportBranding; sample: BrandingSample }) => (
  <div className="paperwrap" style={{ ...accentStyle(look), padding: 14 }}>
    <div className="paper" style={{ padding: '26px 28px' }}>
      <div className="phd">
        <div className="pmark">
          <ReportMark branding={look} />
        </div>
        <span className="pmeta">Monthly AI visibility report · {sample.client}</span>
      </div>
      <div className="peb">{sample.eyebrow}</div>
      <p style={{ font: '600 24px/1.15 var(--fd)' }}>{sample.headline}</p>
      <CallToAction branding={look} />
      <div className="pfoot">
        <span>{look.footer ?? look.name}</span>
        <span>Page 1 of 4</span>
      </div>
    </div>
  </div>
);

/** What arrives in a client's mailbox: from the agency's name, at an address of ours (S13-21). */
const EmailPreview = ({
  look,
  address,
  sample: { email },
}: {
  look: ClientReportBranding;
  address: string | null;
  sample: BrandingSample;
}) => (
  <div className="card small">
    <p className="muted">
      From: <b style={{ color: 'var(--ink)' }}>{look.sender}</b>
      {address ? ` <${address}>` : ''}
      {look.replyTo ? ` · Reply-to: ${look.replyTo}` : ''}
    </p>
    <p className="strong mt8">{email.subject}</p>
    <hr />
    <p>{email.text}</p>
    <p className="mt12">
      <span
        className="btn sm"
        style={{ background: look.accent, borderColor: look.accent, color: '#fff', pointerEvents: 'none' }}
      >
        Open the report
      </span>
    </p>
    <p className="muted mt12">{look.footer ?? look.name}</p>
  </div>
);
