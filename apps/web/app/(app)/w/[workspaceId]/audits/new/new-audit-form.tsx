'use client';

import {
  AUDIT_MAX_RIVALS,
  LANGUAGES,
  LANGUAGE_LABELS,
  MARKETS,
  MARKET_LABELS,
  type Language,
  type LimitKind,
  type Market,
} from '@cq/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  AUDIT_STAGES,
  brandGuess,
  checkSite,
  formErrors,
  isAccepted,
  rivalFields,
  sitesToCheck,
  type FormErrors,
  type NewAuditValues,
  type SiteCheck,
} from '../../../../../../lib/audits/new-audit';
import { MAX_DOMAINS, UNREACHABLE } from '../../../../../../lib/workspaces/wizard';
import { createAuditAction, fileSiteCheckAction, readSetupAction } from '../../../../actions';
import { Icon } from '../../../../shell/icons';
import { CheckResult, Steps } from '../../../../shell/site-check';

const IN_THE_REPORT = [
  'The one finding that matters, with its number',
  'Share of voice, overall and per engine',
  'Questions they lose, with the exact answer',
  'Sources AI cited, by type and by who they help',
  'Pages that list rivals but not them, with proof',
  'Wrong facts and AI crawler access',
  'How AI describes each brand',
  'Questions they nearly win, and the branded question',
  'Five ranked fixes, and the method',
];

/** The ends of the ids of the fields that can be wrong. */
const FIELDS = { domain: 'domain', brandName: 'brand', category: 'category' } as const;

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * The prototype's first step: who to audit. Sending it checks the domain, then starts the audit at
 * once, or drafts its questions for the person to check first (F1-01, F1-02).
 */
export function NewAuditForm({
  workspaceId,
  agency,
  branding,
  brandingHref,
  start,
  billingHref,
}: {
  workspaceId: string;
  agency: boolean;
  /** The agency whose branding the report carries; null where it carries ours (F1-14). */
  branding: string | null;
  /** Where to set that branding, for somebody who may while nothing is set yet. */
  brandingHref: string | null;
  start: NewAuditValues;
  billingHref: string | null;
}) {
  const router = useRouter();
  const ids = useId();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const [domain, setDomain] = useState(start.domain);
  const [others, setOthers] = useState(start.others);
  /** Null until it is typed: the domain's own name stands in. */
  const [brandName, setBrandName] = useState<string | null>(start.brandName || null);
  const [category, setCategory] = useState(start.category);
  const [market, setMarket] = useState<Market>(start.market);
  const [language, setLanguage] = useState<Language>(start.language);
  const [rivals, setRivals] = useState<readonly string[]>(() => rivalFields(start.rivals));
  const [editFirst, setEditFirst] = useState(start.editFirst);
  const [errors, setErrors] = useState<FormErrors>({});
  const [checks, setChecks] = useState<readonly SiteCheck[]>([]);
  const [busy, setBusy] = useState<'checking' | 'starting' | null>(null);
  const [refusal, setRefusal] = useState<{ error: string; limit?: LimitKind | undefined } | null>(null);
  const brand = brandName ?? brandGuess(domain);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setRefusal(null);
    const wrong = formErrors({ domain, brandName: brand, category });
    setErrors(wrong);
    const [first] = Object.keys(wrong) as (keyof FormErrors)[];
    if (first) {
      document.getElementById(`${ids}-${FIELDS[first]}`)?.focus();
      return;
    }

    setBusy('checking');
    const sites = sitesToCheck(domain, others);
    setChecks([]);
    const answers = await Promise.all(
      sites.map((site, index) =>
        checkSite(
          site,
          {
            file: (typed) => fileSiteCheckAction(workspaceId, 'domain', typed),
            read: (waiting) => readSetupAction(workspaceId, waiting),
            wait: pause,
            live: () => live.current,
          },
          (check) =>
            setChecks((shown) => {
              const next = [...shown];
              next[index] = check;
              return next;
            }),
        ),
      ),
    );
    if (!live.current) return;
    const accepted = answers.flatMap((check) => (check && isAccepted(check) ? [check.filed.id!] : []));
    if (accepted.length < sites.length) {
      setBusy(null);
      return;
    }

    setBusy('starting');
    const started = await createAuditAction(workspaceId, {
      domains: accepted,
      brandName: brand,
      category,
      market,
      language,
      rivals,
      atOnce: !editFirst,
    }).catch(() => ({ error: UNREACHABLE, auditId: undefined, reused: false, limit: undefined }));
    if (!live.current) return;
    if (!started.auditId) {
      setRefusal({ error: started.error ?? UNREACHABLE, limit: started.limit });
      setBusy(null);
      return;
    }
    router.push(`/w/${workspaceId}/audits/${started.auditId}${started.reused ? '?reused' : ''}`);
  };

  const label =
    busy === 'checking'
      ? 'Checking the site…'
      : busy === 'starting'
        ? editFirst
          ? 'Starting the draft…'
          : 'Starting the audit…'
        : editFirst
          ? 'Check site and draft questions'
          : 'Check site and run audit';
  return (
    <>
      <Steps label="New audit" stages={AUDIT_STAGES} stage={1} />
      <div className="grid g21">
        <form className="card" onSubmit={(event) => void send(event)} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-domain`}>{agency ? 'Prospect’s domain' : 'Domain to audit'}</label>
            <input
              id={`${ids}-domain`}
              type="text"
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              placeholder="tarangotravels.in"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={300}
              aria-invalid={errors.domain ? true : undefined}
              aria-describedby={`${ids}-domain-hint`}
            />
            {errors.domain ? (
              <span className="err" id={`${ids}-domain-hint`} role="alert">
                {errors.domain}
              </span>
            ) : (
              <span className="hint" id={`${ids}-domain-hint`}>
                We check that it resolves, loads over HTTPS and isn’t a parked page.
              </span>
            )}
          </div>
          {others.map((other, index) => (
            <div className="row nowrap mb8" key={index}>
              <input
                type="text"
                value={other}
                onChange={(event) =>
                  setOthers(others.map((kept, at) => (at === index ? event.target.value : kept)))
                }
                placeholder="tarangotravels.com"
                aria-label={`Another domain of theirs, ${index + 2}`}
                autoCapitalize="none"
                spellCheck={false}
                maxLength={300}
              />
              <button
                type="button"
                className="iconbtn"
                aria-label={`Remove domain ${index + 2}`}
                onClick={() => setOthers(others.filter((_, at) => at !== index))}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          ))}
          {others.length < MAX_DOMAINS - 1 ? (
            <p className="small mb16">
              <button type="button" className="linkbtn" onClick={() => setOthers([...others, ''])}>
                Add another of their domains
              </button>{' '}
              <span className="muted">
                · a country site or an app domain counts as theirs, not as a rival
              </span>
            </p>
          ) : null}
          <div className="grid g2">
            <div className="field">
              <label htmlFor={`${ids}-brand`}>Brand name</label>
              <input
                id={`${ids}-brand`}
                type="text"
                value={brand}
                onChange={(event) => setBrandName(event.target.value)}
                placeholder="Tarango Travels"
                maxLength={120}
                aria-invalid={errors.brandName ? true : undefined}
                aria-describedby={errors.brandName ? `${ids}-brand-error` : undefined}
              />
              {errors.brandName ? (
                <span className="err" id={`${ids}-brand-error`} role="alert">
                  {errors.brandName}
                </span>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor={`${ids}-category`}>Category</label>
              <input
                id={`${ids}-category`}
                type="text"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                placeholder="Holiday packages"
                maxLength={120}
                aria-invalid={errors.category ? true : undefined}
                aria-describedby={errors.category ? `${ids}-category-error` : undefined}
              />
              {errors.category ? (
                <span className="err" id={`${ids}-category-error`} role="alert">
                  {errors.category}
                </span>
              ) : null}
            </div>
          </div>
          <div className="grid g2">
            <div className="field">
              <label htmlFor={`${ids}-market`}>Market</label>
              <select
                id={`${ids}-market`}
                value={market}
                onChange={(event) => setMarket(event.target.value as Market)}
              >
                {MARKETS.map((option) => (
                  <option key={option} value={option}>
                    {MARKET_LABELS[option]}
                  </option>
                ))}
              </select>
              <span className="hint">Country level. A city in a question still works through its words.</span>
            </div>
            <div className="field">
              <label htmlFor={`${ids}-language`}>Language</label>
              <select
                id={`${ids}-language`}
                value={language}
                onChange={(event) => setLanguage(event.target.value as Language)}
              >
                {LANGUAGES.map((option) => (
                  <option key={option} value={option}>
                    {LANGUAGE_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="lbl mb8">
            Rivals{' '}
            <span className="muted" style={{ fontWeight: 400 }}>
              · up to {AUDIT_MAX_RIVALS}, optional
            </span>
          </div>
          {rivals.map((rival, index) => (
            <input
              key={index}
              type="text"
              className="mb8"
              value={rival}
              onChange={(event) =>
                setRivals(rivals.map((kept, at) => (at === index ? event.target.value : kept)))
              }
              placeholder={`Rival brand ${index + 1}`}
              aria-label={`Rival ${index + 1}`}
              maxLength={120}
            />
          ))}
          {rivals.length < AUDIT_MAX_RIVALS ? (
            <button type="button" className="linkbtn small" onClick={() => setRivals([...rivals, ''])}>
              Add another rival
            </button>
          ) : null}
          <p className="small muted mt8">
            Left empty, the five brands named most in the answers become rivals, marked “found in answers”.
          </p>
          <label className="check mt12">
            <input
              type="checkbox"
              checked={editFirst}
              onChange={(event) => setEditFirst(event.target.checked)}
            />
            <span>
              <b>Let me check the questions before it runs</b>
              <br />
              <span className="small muted">
                20 buyer questions are drafted from the site. Left unticked, they run as drafted.
              </span>
            </span>
          </label>
          {checks.map((check) =>
            check ? (
              <CheckResult
                key={check.input}
                status={check.status}
                filed={check.filed}
                site={check.site}
                input={check.input}
              />
            ) : null,
          )}
          {refusal ? (
            <div className="banner bad mt16" role="alert">
              <Icon name="warn" />
              <div className="t">{refusal.error}</div>
              {refusal.limit && billingHref ? (
                <Link href={billingHref} className="btn sm">
                  See plans
                </Link>
              ) : null}
            </div>
          ) : null}
          <div className="row mt16" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn pri" disabled={busy !== null}>
              <Icon name="spark" size={16} />
              {label}
            </button>
          </div>
        </form>
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>{agency ? 'What the prospect gets' : 'What the report holds'}</h3>
            </div>
          </div>
          <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            {IN_THE_REPORT.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="small muted mt12">
            A web link that needs no login, and the same page as a PDF, in{' '}
            {branding ? `${branding}’s` : 'our'} branding.
            {brandingHref ? (
              <>
                {' '}
                <Link href={brandingHref}>Add your logo and colour first</Link>.
              </>
            ) : null}
          </p>
        </section>
      </div>
    </>
  );
}
