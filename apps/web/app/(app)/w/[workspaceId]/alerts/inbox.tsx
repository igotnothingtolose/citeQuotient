'use client';

import type { AlertRule } from '@cq/core';
import Link from 'next/link';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { AlertCard } from '../../../../../lib/alerts/inbox';
import { MAX_RIVALS } from '../../../../../lib/workspaces/wizard';
import { alertSettingsAction, mergeNameAction } from '../../../actions';
import { ActionButton } from '../../../shell/action-button';
import { Icon, type IconName } from '../../../shell/icons';
import { LocalTime } from '../../../shell/local-time';
import { RivalDialog, useNewRival } from '../../../shell/new-rival';
import { Outcome } from '../../../shell/parts';
import type { FormState } from '../../../states';

/** What deciding on a new brand of a project needs. */
export interface BrandChoices {
  readonly client: { readonly id: string; readonly name: string } | null;
  /** Websites a rival cannot be given, with why. */
  readonly taken: Readonly<Record<string, string>>;
  /** Whether answers may be in Hindi, so Devanagari spellings are suggested. */
  readonly devanagari: boolean;
  /** The project tracks as many rivals as it can. */
  readonly full: boolean;
}

const LOOKS: Readonly<Record<AlertRule, readonly [IconName, string]>> = {
  sov_drop: ['trenddown', 'p-down'],
  new_rival: ['users', 'p-info'],
  wrong_fact: ['warn', 'p-down'],
  engine_changed: ['info', 'p-flat'],
};

type Say = (state: FormState) => void;

/** A Server Action whose answer the card shows: its button is gone once the alert is closed. */
const telling =
  (action: (previous: FormState, form: FormData) => Promise<FormState>, say: Say) =>
  async (previous: FormState, form: FormData): Promise<FormState> => {
    say(await action(previous, form));
    return {};
  };

/**
 * The two ways to settle a new brand from its alert (section 4.7, F7-11): it becomes a rival, or with one
 * click another name of the brand it is a part of. Either closes the alert.
 */
function DecideBrand({
  workspaceId,
  projectId,
  brand,
  choices,
  say,
}: {
  workspaceId: string;
  projectId: string;
  brand: NonNullable<AlertCard['brand']>;
  choices: BrandChoices;
  say: Say;
}) {
  const [adding, setAdding] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (adding && dialogRef.current?.open === false) dialogRef.current.showModal();
  }, [adding]);
  const rival = useNewRival({
    workspaceId,
    projectId,
    devanagari: choices.devanagari,
    onAdded: (notice) => {
      say({ notice });
      dialogRef.current?.close();
    },
  });
  const whole = brand.partOf ?? choices.client;
  return (
    <>
      <button
        type="button"
        className="btn sm pri"
        disabled={choices.full}
        onClick={() => {
          rival.begin({ name: brand.name, checked: null });
          setAdding(true);
        }}
      >
        Add as rival
      </button>
      {whole ? (
        <ActionButton
          action={telling(mergeNameAction, say)}
          fields={{ workspaceId, projectId, brandId: whole.id, name: brand.name, as: 'alias' }}
          label={
            brand.partOf && brand.partOf.id !== choices.client?.id
              ? `It’s part of ${whole.name}: make it an alias`
              : 'It’s a sub-brand: make it an alias'
          }
          className="btn sm"
        />
      ) : null}
      {adding ? (
        <RivalDialog
          dialogRef={dialogRef}
          workspaceId={workspaceId}
          name={brand.name}
          taken={choices.taken}
          rival={rival}
          onClose={() => {
            rival.cancel();
            setAdding(false);
          }}
        />
      ) : null}
    </>
  );
}

function AlertItem({
  workspaceId,
  card,
  choices,
  setupHref,
  canMute,
  said,
  say,
}: {
  workspaceId: string;
  card: AlertCard;
  choices: BrandChoices | undefined;
  setupHref: string | null;
  canMute: boolean;
  said: FormState | null;
  say: Say;
}) {
  const [icon, tone] = LOOKS[card.rule];
  const { project } = card;
  const deciding = project && card.brand && choices ? { project, brand: card.brand, choices } : null;
  const muting = card.open && project !== null;
  return (
    <article className={card.open ? 'card' : 'card closed'} aria-label={`${card.title}, ${card.whose}`}>
      <div className="row between nowrap" style={{ alignItems: 'flex-start' }}>
        <div className="row nowrap" style={{ alignItems: 'flex-start' }}>
          <span className={`pill ${tone}`} style={{ flex: 'none', padding: 6 }}>
            <Icon name={icon} size={16} />
          </span>
          <div>
            <b>{card.title}</b>{' '}
            <span className="muted small">
              · {card.whose} · <LocalTime iso={card.openedAt} />
              {card.seenAgain ? ` · found again on ${card.seenAgain}` : null}
            </span>
            <p className="mt8">
              {card.text} {card.ask ? <b>{card.ask}</b> : null}
            </p>
            <p className="small muted mt8 told">
              <Icon name="mail" size={13} />{' '}
              {card.told.map((part, index) => (
                <Fragment key={part.text}>
                  {index > 0 ? ' · ' : null}
                  {part.text}
                  {part.at ? (
                    <>
                      {' '}
                      <LocalTime iso={part.at} />
                    </>
                  ) : null}
                </Fragment>
              ))}
              {card.closed ? ` · ${card.closed}` : null}
            </p>
          </div>
        </div>
        <span className={`pill ${card.open ? 'p-down' : 'p-flat'}`} style={{ flex: 'none' }}>
          {card.open ? 'Open' : 'Closed'}
        </span>
      </div>
      {deciding || card.links.length > 0 || muting ? (
        <div className="row mt12 alert-acts">
          {deciding ? (
            <DecideBrand
              workspaceId={workspaceId}
              projectId={deciding.project.id}
              brand={deciding.brand}
              choices={deciding.choices}
              say={say}
            />
          ) : null}
          {card.links.map((link) => (
            <Link key={link.path} href={link.path} className={link.quiet ? 'btn sm ghost' : 'btn sm'}>
              {link.label}
            </Link>
          ))}
          {muting && project.mutedUntil ? (
            <span className="small muted">
              Project muted until <LocalTime iso={project.mutedUntil} day />
            </span>
          ) : muting && canMute ? (
            <ActionButton
              action={telling(alertSettingsAction, say)}
              fields={{ workspaceId, projectId: project.id, intent: 'mute', on: 'on' }}
              label="Mute project for 7 days"
              className="btn sm ghost"
            />
          ) : null}
        </div>
      ) : null}
      {deciding?.choices.full && setupHref ? (
        <p className="small mt8 alert-acts">
          Projects track up to {MAX_RIVALS} rivals.{' '}
          <Link href={`${setupHref}#rivals`}>Remove one on Project setup</Link> to add another.
        </p>
      ) : null}
      {said ? <Outcome state={said} /> : null}
    </article>
  );
}

/** The alerts, open ones first. What was done about one is said in its card, also once it is closed. */
export function Inbox({
  workspaceId,
  cards,
  choices,
  canMute,
}: {
  workspaceId: string;
  cards: readonly AlertCard[];
  /** By project, for those with a new brand to decide on. */
  choices: Readonly<Record<string, BrandChoices>>;
  /** The Owner and the Admins. */
  canMute: boolean;
}) {
  const [said, setSaid] = useState<Readonly<Record<string, FormState>>>({});
  return (
    <div className="stack">
      {cards.map((card) => (
        <AlertItem
          key={card.id}
          workspaceId={workspaceId}
          card={card}
          choices={card.project ? choices[card.project.id] : undefined}
          setupHref={card.project ? `/w/${workspaceId}/projects/${card.project.id}/setup` : null}
          canMute={canMute}
          said={said[card.id] ?? null}
          say={(state) => setSaid((all) => ({ ...all, [card.id]: state }))}
        />
      ))}
    </div>
  );
}
