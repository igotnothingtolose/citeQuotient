import { FIX_TYPE_LABELS } from '@cq/core';
import type { FixBrief } from '@cq/source-gaps/stored';
import { briefText } from '@cq/source-gaps/words';
import Link from 'next/link';
import { formatDate } from '../../../../../../../lib/format';
import { fixesHref, type FixView } from '../../../../../../../lib/sources/address';
import type { EvidenceView, PresenceWords, QuestionLine } from '../../../../../../../lib/sources/fixes';
import type { Asked } from '../../../../../../../lib/sources/gaps';
import { shortUrl, type FixOfList } from '../../../../../../../lib/sources/reads';
import { fixBriefAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { CopyButton } from '../../../../../shell/copy-button';
import { Drawer } from '../../../../../shell/drawer';
import { Icon } from '../../../../../shell/icons';
import { RefreshEvery } from '../../../../../shell/refresh-every';
import { PageAddress } from '../sources/gaps-tab';
import { EditFix, type EditableFix, type FixFormChoices } from './fix-form';
import { StatusButtons } from './fix-status';

/** Everything the drawer shows of one fix (F5-09 to F5-12, F5-14). */
export interface OpenFix {
  readonly fix: FixOfList;
  /** "Priya Shah · In progress · due 20 Dec 2026". */
  readonly sub: string;
  readonly brief: FixBrief | null;
  readonly briefAt: string | null;
  readonly asked: Asked;
  /** What a brief may not leave out: a likely paid placement, how to take part in a thread. */
  readonly notes: readonly string[];
  readonly questions: readonly QuestionLine[];
  readonly presence: PresenceWords | null;
  readonly evidence: EvidenceView | null;
  /** The answers that cite its page, else those of its first question. */
  readonly answers: string | null;
  readonly edit: EditableFix;
}

/** Questions shown before "and 4 more". */
const SHOWN = 6;

const TONES = { acc: 'banner acc', warn: 'banner warn', plain: 'banner' } as const;

export function FixDrawer({
  base,
  view,
  open,
  choices,
}: {
  base: string;
  view: FixView;
  open: OpenFix;
  choices: FixFormChoices;
}) {
  const { fix, brief, asked, notes, questions, presence, evidence } = open;
  const { workspaceId } = choices;
  return (
    <Drawer
      eyebrow={FIX_TYPE_LABELS[fix.type]}
      title={fix.title}
      sub={
        <>
          {open.sub}
          {fix.page_url ? (
            <>
              {' '}
              · <PageAddress url={fix.page_url} address={shortUrl(fix.page_url)} />
            </>
          ) : null}
        </>
      }
      closeHref={fixesHref(base, { view })}
    >
      <StatusButtons
        workspaceId={workspaceId}
        fixId={fix.id}
        title={fix.title}
        status={fix.status}
        supported={fix.won_supported}
      />
      {fix.finding_note ? (
        <p className="small mb12">
          <b>Found by the site check:</b> {fix.finding_note}
        </p>
      ) : null}
      <section className="callout brief" aria-label="Brief">
        <div className="row between mb8">
          <b>
            <Icon name="spark" size={16} /> Brief
          </b>
          {brief && open.briefAt ? (
            <span className="small muted">
              {brief.source === 'model'
                ? 'Written by AI from this project’s data'
                : 'Our standard wording: no AI model could write this one'}{' '}
              · updated {formatDate(open.briefAt)}
            </span>
          ) : null}
        </div>
        {asked.waiting ? (
          <p className="small muted" role="status">
            {brief ? 'A new brief is being written.' : 'The brief is being written, usually within a minute.'}
            <RefreshEvery seconds={5} />
          </p>
        ) : asked.failure ? (
          <p className="err">{asked.failure}</p>
        ) : brief ? null : (
          <p className="small muted">No brief has been written for this fix yet.</p>
        )}
        {brief ? (
          <>
            <Part title="What to do">{brief.what}</Part>
            <Part title="Why">{brief.why}</Part>
            {brief.outline.length > 0 ? (
              <>
                <h3>Outline</h3>
                <ul className="points">
                  {brief.outline.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : null}
        {questions.length > 0 ? (
          <>
            <h3>Questions it targets</h3>
            <ul className="points">
              {questions.slice(0, SHOWN).map((question) => (
                <QuestionItem key={question.id} question={question} />
              ))}
            </ul>
            {questions.length > SHOWN ? (
              <details>
                <summary className="small muted">and {questions.length - SHOWN} more</summary>
                <ul className="points">
                  {questions.slice(SHOWN).map((question) => (
                    <QuestionItem key={question.id} question={question} />
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : (
          <p className="small muted mt12">
            It has no target questions, so nothing shows whether it helped. “Edit fix” adds some.
          </p>
        )}
        {presence ? (
          <p className="small mt8 muted">
            {presence.text}
            {presence.basis ? (
              <>
                <br />
                {presence.basis}
              </>
            ) : null}
          </p>
        ) : null}
        {brief?.outreach ? (
          <>
            <h3>{fix.type === 'community' ? 'A reply to start from' : 'Outreach note'}</h3>
            <p className="small notebox asis mt8">{brief.outreach}</p>
          </>
        ) : null}
        {notes.map((note) => (
          <p key={note} className="small mt12">
            <Icon name="info" size={14} /> {note}
          </p>
        ))}
      </section>
      {evidence ? (
        <div className={`${TONES[evidence.tone]} mt16`}>
          <Icon name={evidence.icon} />
          <div className="t">
            <b>{evidence.title}</b> {evidence.text}
            {evidence.zEff ? (
              <>
                {' '}
                z<sub>eff</sub> = {evidence.zEff}.
              </>
            ) : null}
            {evidence.notes.map((note) => ` ${note}`)}
          </div>
        </div>
      ) : null}
      {fix.won_note ? (
        <p className="small asis mt12">
          <b>Marked as Won with this note:</b> {fix.won_note}
        </p>
      ) : null}
      {fix.notes ? (
        <p className="small asis mt12">
          <b>Notes:</b> {fix.notes}
        </p>
      ) : null}
      <div className="row mt16">
        {asked.waiting ? null : (
          <ActionButton
            action={fixBriefAction}
            fields={{ workspaceId, fixId: fix.id }}
            label={brief ? 'Regenerate brief' : 'Write the brief'}
            icon="refresh"
          />
        )}
        {brief ? (
          <CopyButton
            label="Copy brief"
            text={briefText(brief, {
              title: fix.title,
              questions: questions.map((question) => question.text),
              notes,
            })}
          />
        ) : null}
        {open.answers ? (
          <Link href={open.answers} className="btn">
            <Icon name="msg" size={16} />
            See answers
          </Link>
        ) : null}
        <EditFix {...choices} fix={open.edit} />
      </div>
    </Drawer>
  );
}

function Part({ title, children }: { title: string; children: string }) {
  return (
    <>
      <h3>{title}</h3>
      <p>{children}</p>
    </>
  );
}

/** A question, which opens its latest answers. */
function QuestionItem({ question }: { question: QuestionLine }) {
  return (
    <li>
      <Link href={question.href} className="rowlink">
        {question.text}
      </Link>
      {question.engines ? <span className="muted"> {question.engines}</span> : null}{' '}
      {question.branded ? <span className="tag info">Branded</span> : null}{' '}
      {question.paused ? <span className="tag">Paused</span> : null}
    </li>
  );
}
