import type { Market } from '@cq/core';
import { MARKET_TIME_ZONES, REPORT_KIND_LABELS, REPORT_MAX_RECIPIENTS, reportLinkPath } from '@cq/core';
import type { ReactNode } from 'react';
import { DOMAIN_RECORDS, type DomainRecords } from '../../../../../../../lib/email/domain';
import { PAUSE_WORDS } from '../../../../../../../lib/reports/archive';
import type { Recipient, Schedule } from '../../../../../../../lib/reports/reads';
import { nextSend } from '../../../../../../../lib/reports/schedule';
import { zoneWords } from '../../../../../../../lib/reports/time-zones';
import { Notice } from '../../../../../shell/parts';
import type { Ids } from './parts';
import { Recipients } from './recipients';
import { ScheduleCard } from './schedule-card';

/** The two reports in the prototype's words. */
const KIND_WORDS = {
  monthly:
    'The full report: summary, trend, metrics, wins and losses, perception, branded questions, cited pages, actions, before and after, method. Link plus attached PDF.',
  weekly: 'One screen: the four metrics with verdicts, the trend and what changed. Link only.',
} as const;

/** "reports@example.com", with the name it goes under and where answers go. */
export interface Delivery {
  readonly sender: string;
  /** Null on a server that cannot send. */
  readonly address: string | null;
  /** Null until one is set: then the Owner's address stands in. */
  readonly replyTo: string | null;
  /** The part of the link's address that carries the workspace's name. */
  readonly path: string;
  readonly host: string;
  readonly records: DomainRecords | null;
  /** Where the sender's name and the reply-to are set; null for whoever cannot. */
  readonly brandingHref: string | null;
}

const RECORD_WORDS = (found: boolean | null): { tone: string; after: string } =>
  found === null
    ? { tone: 'p-dash', after: ' not checked' }
    : found
      ? { tone: 'p-up', after: '' }
      : { tone: 'p-bad', after: ' not found' };

const Card = ({ title, text, children }: { title: string; text?: string; children: ReactNode }) => (
  <section className="card">
    <div className="card-h">
      <div className="t">
        <h3>{title}</h3>
        {text ? <p>{text}</p> : null}
      </div>
    </div>
    {children}
  </section>
);

/** When the project's reports go out, to whom, and as whom (F6-06, F6-10). */
export function ScheduleTab({
  ids,
  market,
  schedules,
  recipients,
  delivery,
  canReport,
  now,
}: {
  ids: Ids;
  market: Market;
  schedules: Readonly<Record<'monthly' | 'weekly', Schedule>>;
  recipients: readonly Recipient[];
  delivery: Delivery;
  canReport: boolean;
  now: Date;
}) {
  const missing = DOMAIN_RECORDS.some((record) => delivery.records?.[record] === false);
  return (
    <>
      <div className="grid g2">
        {(['monthly', 'weekly'] as const).map((kind) => (
          <ScheduleCard
            key={kind}
            {...ids}
            schedule={schedules[kind]}
            title={REPORT_KIND_LABELS[kind]}
            text={KIND_WORDS[kind]}
            next={nextSend(schedules[kind].send_on, market, now)}
            canReport={canReport}
          />
        ))}
      </div>
      <div className="grid g2 mt16">
        <Card
          title="Recipients"
          text={`Each gets it at 9:00 in their own time zone. Up to ${REPORT_MAX_RECIPIENTS}.`}
        >
          <Recipients
            {...ids}
            timeZone={MARKET_TIME_ZONES[market]}
            recipients={recipients.map(({ paused, paused_note, paused_at: _at, ...who }) => ({
              ...who,
              zone: zoneWords(who.time_zone, now),
              paused:
                paused === null
                  ? null
                  : { ...PAUSE_WORDS[paused], note: paused_note, canResume: paused === 'bounced' },
            }))}
          />
        </Card>
        <Card title="Delivery">
          {delivery.address === null ? (
            <Notice tone="warn" icon="warn">
              Email is not set up on this server yet. Reports are made and their links work, but nobody is
              emailed.
            </Notice>
          ) : null}
          <dl className="kv" style={{ overflowWrap: 'anywhere' }}>
            <dt>From</dt>
            <dd>
              {delivery.sender}
              {delivery.address === null ? null : ` <${delivery.address}>`}
            </dd>
            <dt>Reply-to</dt>
            <dd>
              {delivery.replyTo ?? 'The workspace’s Owner'}
              {delivery.brandingHref === null ? null : (
                <div className="small">
                  <a href={delivery.brandingHref}>Change it under Branding</a>
                </div>
              )}
            </dd>
            <dt>Link</dt>
            <dd>
              {delivery.host}
              {reportLinkPath(delivery.path, '')}… (unguessable)
            </dd>
            <dt>Domain checks</dt>
            <dd>
              <span className="row" style={{ gap: 6 }}>
                {DOMAIN_RECORDS.map((record) => {
                  const { tone, after } = RECORD_WORDS(delivery.records?.[record] ?? null);
                  return (
                    <span key={record} className={`pill ${tone}`}>
                      {record}
                      {after}
                    </span>
                  );
                })}
              </span>
              {missing ? (
                <div className="small muted">
                  The domain is ours, so a missing record is ours to put right.
                </div>
              ) : null}
            </dd>
            <dt>Template</dt>
            <dd>Fixed sections in Phase 1</dd>
          </dl>
          <p className="small muted mt12">
            Numbers in a sent report can’t be edited. To explain a bad week, add a comment; it shows beside
            the number.
          </p>
        </Card>
      </div>
    </>
  );
}
