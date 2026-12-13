import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvRecords } from '../src';

describe('parseCsv', () => {
  it('drops the byte-order mark and reads CRLF line ends, as run_test.py writes them', () => {
    expect(parseCsv('﻿surface,tasks\r\nchatgpt,90\r\n')).toEqual([
      ['surface', 'tasks'],
      ['chatgpt', '90'],
    ]);
  });

  it('reads LF line ends and a last line without one', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('keeps commas, line breaks and doubled quotes inside quoted fields', () => {
    expect(parseCsv('id,prompt\r\nA01,"best crm, under ""₹1,000""\r\nper user"\r\n')).toEqual([
      ['id', 'prompt'],
      ['A01', 'best crm, under "₹1,000"\r\nper user'],
    ]);
  });

  it('keeps empty fields, including a trailing one', () => {
    expect(parseCsv('a,,c,\n')).toEqual([['a', '', 'c', '']]);
  });

  it('reads Devanagari text unchanged', () => {
    expect(parseCsv('id,prompt\nA10,नोएडा में सबसे अच्छी मार्केटिंग एजेंसी\n')[1]).toEqual([
      'A10',
      'नोएडा में सबसे अच्छी मार्केटिंग एजेंसी',
    ]);
  });
});

describe('parseCsvRecords', () => {
  it('keys each row by the header, reading a missing cell as empty', () => {
    expect(parseCsvRecords('﻿surface,models_seen\r\nchatgpt,gpt-6\r\nai_mode\r\n')).toEqual([
      { surface: 'chatgpt', models_seen: 'gpt-6' },
      { surface: 'ai_mode', models_seen: '' },
    ]);
  });

  it('returns no records for empty text', () => {
    expect(parseCsvRecords('')).toEqual([]);
  });
});
