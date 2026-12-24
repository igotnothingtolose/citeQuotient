'use client';

import { useEffect, useState } from 'react';
import { readChannels, type ChannelAnswer } from '../../../../../lib/alerts/channels';
import { Said, useSetting, type Ids } from './settings';

/** A channel by its id and its name without the "#". */
export interface Channel {
  readonly id: string;
  readonly name: string;
}

function Choice({
  ids,
  current,
  others,
  canChange,
}: {
  ids: Ids;
  current: Channel | null;
  others: readonly (Channel & { readonly isPrivate: boolean })[];
  canChange: boolean;
}) {
  const nameOf = (id: string) => (id === current?.id ? current : others.find((each) => each.id === id))?.name;
  const { shown, change, state } = useSetting(current?.id ?? '', (channel) => ({
    ...ids,
    intent: 'channel',
    channel,
    name: nameOf(channel) ?? '',
  }));
  return (
    <>
      <select
        aria-label="Slack channel"
        style={{ maxWidth: '100%' }}
        value={shown}
        disabled={!canChange}
        onChange={(event) => change(event.target.value)}
      >
        <option value="">Off (email only)</option>
        {current && !others.some(({ id }) => id === current.id) ? (
          <option value={current.id}>#{current.name}</option>
        ) : null}
        {others.map(({ id, name, isPrivate }) => (
          <option key={id} value={id}>
            #{name}
            {isPrivate ? ' (private)' : ''}
          </option>
        ))}
      </select>
      <Said state={state} />
    </>
  );
}

/**
 * The Slack channel of a project's alerts, out of those our app can post in, or none. The page asks Slack
 * for the list once, also when another project is shown.
 */
export function SlackSelect({
  ids,
  current,
  canChange,
  channelsHref,
}: {
  ids: Ids;
  current: Channel | null;
  canChange: boolean;
  /** Where the list is read; null when there is none to choose from. */
  channelsHref: string | null;
}) {
  const [answer, setAnswer] = useState<ChannelAnswer | null>(null);
  const [reading, setReading] = useState(true);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (channelsHref === null) return;
    let live = true;
    void readChannels(channelsHref).then((read) => {
      if (!live) return;
      setAnswer(read);
      setReading(false);
    });
    return () => {
      live = false;
    };
  }, [channelsHref, asked]);
  const list = answer && 'channels' in answer ? answer : null;
  return (
    <>
      <Choice
        key={ids.projectId}
        ids={ids}
        current={current}
        others={list?.channels ?? []}
        canChange={canChange}
      />
      {channelsHref === null ? null : (
        <div className="row nowrap mt8" style={{ gap: 6 }}>
          <span
            className={answer && !list && !reading ? 'err' : 'small muted'}
            style={{ flex: 1 }}
            role="status"
          >
            {reading || answer === null
              ? 'Asking your Slack for its channels…'
              : 'error' in answer
                ? answer.error
                : answer.complete
                  ? 'A private channel is listed once somebody has invited our app to it.'
                  : 'Your Slack has more channels than this list can hold.'}
          </span>
          <button
            type="button"
            className="btn sm ghost"
            style={{ flex: 'none' }}
            disabled={reading}
            onClick={() => {
              setReading(true);
              setAsked(asked + 1);
            }}
          >
            Look again
          </button>
        </div>
      )}
    </>
  );
}
