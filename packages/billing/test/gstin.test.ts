import { describe, expect, it } from 'vitest';
import {
  GST_STATES,
  checkGstin,
  gstinCheckCharacter,
  gstinFault,
  gstinProblem,
  isGstState,
  stateName,
} from '../src/index';

describe('GSTINs (F8-09, F8-17)', () => {
  it('takes well-formed numbers, however they are typed, and tells their state', () => {
    // Both are printed as examples in public GST documentation.
    expect(checkGstin('27AAPFU0939F1ZV')).toEqual({ ok: true, gstin: '27AAPFU0939F1ZV', stateCode: '27' });
    expect(checkGstin(' 29aagcb7383j1z4 ')).toEqual({ ok: true, gstin: '29AAGCB7383J1Z4', stateCode: '29' });
    expect(checkGstin('27 AAPFU 0939 F1ZV')).toMatchObject({ ok: true, gstin: '27AAPFU0939F1ZV' });
  });

  it('works out the check character from the other 14', () => {
    expect(gstinCheckCharacter('27AAPFU0939F1Z')).toBe('V');
    expect(gstinCheckCharacter('29AAGCB7383J1Z')).toBe('4');
  });

  it('finds what is wrong with one', () => {
    expect(checkGstin('')).toEqual({ ok: false, reason: 'format' });
    expect(checkGstin('27AAPFU0939F1Z')).toEqual({ ok: false, reason: 'format' });
    expect(checkGstin('27AAPFU0939F1XV')).toEqual({ ok: false, reason: 'format' });
    expect(checkGstin('99AAPFU0939F1ZV')).toEqual({ ok: false, reason: 'state' });
    // Two digits swapped, and one letter wrong.
    expect(checkGstin('27AAPFU0993F1ZV')).toEqual({ ok: false, reason: 'check' });
    expect(checkGstin('27AAPFV0939F1ZV')).toEqual({ ok: false, reason: 'check' });
  });

  it('says so in words, and what it means for the invoices', () => {
    expect(gstinProblem('format')).toBe(
      'Doesn’t match the 15-character GSTIN format. Without a valid GSTIN, invoices are issued business-to-consumer.',
    );
    expect(gstinProblem('state')).toMatch(/^Its first two digits are no state’s code\. Without/);
    expect(gstinProblem('check')).toMatch(/^One of its characters is mistyped/);
    // Our own is needed, so there is no doing without it.
    expect(gstinFault('check')).toBe('One of its characters is mistyped: they don’t fit together.');
  });

  it('knows the states by the codes that invoices use', () => {
    expect(stateName('09')).toBe('Uttar Pradesh');
    expect(stateName('27')).toBe('Maharashtra');
    expect(Object.keys(GST_STATES)).toHaveLength(37);
    expect(isGstState('28')).toBe(false); // Andhra Pradesh before it was divided
    expect(isGstState('constructor')).toBe(false);
  });
});
