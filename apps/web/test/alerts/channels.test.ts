import { describe, expect, it, vi } from 'vitest';
import { readChannels } from '../../lib/alerts/channels';

/* How the settings ask for the Slack channels to choose from (step 14; F7-06). */

const HREF = '/api/workspaces/w1/slack/channels';
const answering = (answer: () => Response | Promise<Response>) =>
  vi.fn<typeof fetch>(() => Promise.resolve(answer()));

describe('reading the channels', () => {
  it('gives the list, and always a fresh one', async () => {
    const list = { channels: [{ id: 'C1', name: 'alerts', isPrivate: false }], complete: false };
    const get = answering(() => Response.json(list));
    expect(await readChannels(HREF, get)).toEqual(list);
    expect(get).toHaveBeenCalledWith(HREF, { cache: 'no-store' });
  });

  it('says why there is none, or that there was no answer', async () => {
    const why = 'Slack is not connected. Connect it to choose a channel.';
    expect(
      await readChannels(
        HREF,
        answering(() => Response.json({ message: why }, { status: 409 })),
      ),
    ).toEqual({ error: why });
    const nothing = { error: 'The channels could not be read. Try again in a few minutes.' };
    for (const get of [
      answering(() => Response.json({ error: 'unavailable' }, { status: 500 })),
      answering(() => new Response('<html>', { status: 502 })),
      answering(() => Promise.reject(new Error('offline'))),
    ])
      expect(await readChannels(HREF, get)).toEqual(nothing);
  });
});
