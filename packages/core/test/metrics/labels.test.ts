import { describe, expect, it } from 'vitest';
import { designEffect, modelShift } from '../../src/index';

/* When an engine counts as changed (step 14, F7-09; S14-08). */

const DEFF = designEffect();
const [FLASH, HYDROGEN] = ['3.5 Flash-Lite', '4 Hydrogen'];
const mix = (flash: number, hydrogen: number): Map<string, number> =>
  new Map([
    ...(flash > 0 ? [[FLASH, flash] as const] : []),
    ...(hydrogen > 0 ? [[HYDROGEN, hydrogen] as const] : []),
  ]);

describe('an engine that changes its model (F7-09)', () => {
  it('has changed when every answer comes from another model, however few there are', () => {
    expect(modelShift(mix(0, 90), mix(90, 0), DEFF)).toEqual({
      label: HYDROGEN,
      now: 1,
      before: 0,
      previous: FLASH,
    });
    expect(modelShift(mix(0, 3), mix(3, 0), DEFF)).not.toBeNull();
  });

  it('has not when it goes on answering from two, in about the same parts', () => {
    // 4 December 2026: 11 of one client's 30 Gemini answers came from Flash-Lite, the others from Hydrogen.
    expect(modelShift(mix(11, 19), mix(11, 19), DEFF)).toBeNull();
    expect(modelShift(mix(7, 23), mix(11, 19), DEFF)).toBeNull();
    // One stray answer from a label that was not there the week before.
    expect(modelShift(mix(1, 89), mix(0, 90), DEFF)).toBeNull();
  });

  it('has when a model takes over a part of the answers that chance does not explain', () => {
    const shift = modelShift(mix(54, 36), mix(90, 0), DEFF);
    expect(shift).toMatchObject({ label: HYDROGEN, before: 0, previous: FLASH });
    expect(shift?.now).toBeCloseTo(0.4);
    // The other way round: the older model is all that is left of a mix.
    expect(modelShift(mix(90, 0), mix(54, 36), DEFF)).toMatchObject({
      label: FLASH,
      now: 1,
      previous: FLASH,
    });
  });

  it('needs a tenth of the answers, even when a smaller part is beyond chance', () => {
    expect(modelShift(mix(1840, 160), mix(2000, 0), DEFF)).toBeNull();
    expect(modelShift(mix(1780, 220), mix(2000, 0), DEFF)).not.toBeNull();
  });

  it('says nothing of an engine that shows no label, or had no answer to compare with', () => {
    expect(modelShift(new Map(), new Map(), DEFF)).toBeNull();
    expect(modelShift(mix(0, 90), new Map(), DEFF)).toBeNull();
    expect(modelShift(new Map(), mix(0, 90), DEFF)).toBeNull();
  });
});
