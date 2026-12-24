import { describe, expect, it } from 'vitest';
import { isFromSlack, readSlackEvent, SIGNED_WITHIN_MS } from '../src/slack-events';
import { SIGNING_SECRET, slackMessage, slackSignature, TEAM } from './slack';

// What Slack says of our app (step 14, section 4.7), before the worker hears of it.

const RECEIVED = new Date('2026-12-01T03:31:09Z');

describe('the signature', () => {
  it('is checked as Slack documents it: its own example passes', () => {
    // From https://docs.slack.dev/authentication/verifying-requests-from-slack, its made-up secret included.
    const headers = {
      timestamp: '1531420618',
      signature: 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503',
    };
    const body =
      'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
    const then = new Date(1531420618 * 1000);
    expect(isFromSlack('8f742231b10e8888abcd99yyyzzz85a5', headers, body, then)).toBe(true);
    expect(isFromSlack('8f742231b10e8888abcd99yyyzzz85a6', headers, body, then)).toBe(false);
    expect(isFromSlack('8f742231b10e8888abcd99yyyzzz85a5', headers, `${body} `, then)).toBe(false);
  });

  const body = slackMessage({ type: 'app_uninstalled' });
  const seconds = RECEIVED.getTime() / 1000;
  const signed = (over: { timestamp?: string; signature?: string } = {}) =>
    isFromSlack(
      SIGNING_SECRET,
      {
        timestamp: String(seconds),
        signature: slackSignature(SIGNING_SECRET, seconds, body),
        ...over,
      },
      body,
      RECEIVED,
    );

  it('covers the time, and is refused when it is missing, malformed or of another version', () => {
    expect(signed()).toBe(true);
    expect(signed({ timestamp: String(seconds + 1) })).toBe(false);
    const good = slackSignature(SIGNING_SECRET, seconds, body);
    for (const signature of ['', 'v0', 'v0=', 'v0=abc', good.replace('v0', 'v1'), good.slice(3)])
      expect(signed({ signature }), signature).toBe(false);
    for (const timestamp of ['', '1e9', '-1']) expect(signed({ timestamp }), timestamp).toBe(false);
    expect(isFromSlack(SIGNING_SECRET, { timestamp: undefined, signature: undefined }, body, RECEIVED)).toBe(
      false,
    );
  });

  it('refuses an old message sent again', () => {
    const at = (offsetMs: number) => {
      const when = Math.floor((RECEIVED.getTime() + offsetMs) / 1000);
      return signed({ timestamp: String(when), signature: slackSignature(SIGNING_SECRET, when, body) });
    };
    expect(at(-SIGNED_WITHIN_MS)).toBe(true);
    expect(at(-SIGNED_WITHIN_MS - 1000)).toBe(false);
    expect(at(SIGNED_WITHIN_MS + 1000)).toBe(false);
  });
});

describe('what a message says', () => {
  const read = (body: string) => readSlackEvent(body, RECEIVED);

  it('is that a workspace removed our app, or took its token back', () => {
    const lost = { team: TEAM, at: '2025-12-01T03:31:07.000Z' };
    expect(read(slackMessage({ type: 'app_uninstalled' }))).toEqual({
      id: 'Ev0UNINSTALL',
      lost: { ...lost, reason: 'app_uninstalled' },
    });
    expect(read(slackMessage({ type: 'tokens_revoked', tokens: { oauth: [], bot: ['U0BOT'] } }))).toEqual({
      id: 'Ev0UNINSTALL',
      lost: { ...lost, reason: 'tokens_revoked' },
    });
    // Without a time of its own it is as old as its arrival.
    expect(read(slackMessage({ type: 'app_uninstalled' }, { event_time: 'soon' }))).toMatchObject({
      lost: { at: RECEIVED.toISOString() },
    });
  });

  it('is the word Slack wants back when the address is entered', () => {
    const asked = {
      type: 'url_verification',
      token: 'x',
      challenge: '3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P',
    };
    expect(read(JSON.stringify(asked))).toEqual({ challenge: asked.challenge });
    // Never something a browser could take for a page.
    expect(read(JSON.stringify({ ...asked, challenge: '<b>hello</b> there' }))).toBeNull();
    expect(read(JSON.stringify({ ...asked, challenge: undefined }))).toBeNull();
  });

  it('is ignored when it is about anything else, a person’s own token included', () => {
    for (const body of [
      slackMessage({ type: 'message', text: 'hello' }),
      slackMessage({ type: 'tokens_revoked', tokens: { oauth: ['U0PRIYA'], bot: [] } }),
      slackMessage({ type: 'tokens_revoked' }),
      JSON.stringify({ type: 'app_rate_limited', team_id: TEAM, minute_rate_limited: 1764559867 }),
    ])
      expect(read(body)).toBe('ignored');
  });

  it('is nothing when it cannot be read', () => {
    for (const body of [
      'not json',
      '[]',
      '{}',
      slackMessage({ type: 'app_uninstalled' }, { team_id: 'T0:north' }),
      slackMessage({ type: 'app_uninstalled' }, { team_id: undefined }),
      slackMessage({ type: 'app_uninstalled' }, { event_id: 'Ev:1' }),
    ])
      expect(read(body)).toBeNull();
  });
});
