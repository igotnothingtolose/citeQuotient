import { describe, expect, it } from 'vitest';
import { clientIpFrom, originFrom } from '../../lib/auth/request';

describe('clientIpFrom', () => {
  it('reads the first address Vercel forwards', () => {
    expect(clientIpFrom(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))).toBe('203.0.113.7');
  });

  it('falls back to x-real-ip, then to one shared bucket', () => {
    expect(clientIpFrom(new Headers({ 'x-real-ip': '198.51.100.2' }))).toBe('198.51.100.2');
    expect(clientIpFrom(new Headers())).toBe('unknown');
  });
});

describe('originFrom', () => {
  it('uses http for the local app and https elsewhere', () => {
    expect(originFrom(new Headers({ host: 'localhost:3000' }))).toBe('http://localhost:3000');
    expect(originFrom(new Headers({ host: '127.0.0.1:3000' }))).toBe('http://127.0.0.1:3000');
    expect(originFrom(new Headers({ host: 'staging.example.com' }))).toBe('https://staging.example.com');
  });

  it('follows the forwarded host and scheme a proxy sets', () => {
    const headers = new Headers({
      host: 'internal:3000',
      'x-forwarded-host': 'app.example.com',
      'x-forwarded-proto': 'https',
    });
    expect(originFrom(headers)).toBe('https://app.example.com');
  });
});
