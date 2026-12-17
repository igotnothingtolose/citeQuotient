import { describe, expect, it } from 'vitest';
import { exposedSchemas } from '../src';
import { readConfigToml } from './paths';

describe('exposedSchemas', () => {
  it('reads the schemas the Data API serves from supabase/config.toml', () => {
    expect(exposedSchemas(readConfigToml())).toEqual(['public', 'graphql_public']);
  });

  it('ignores a schemas list outside the [api] section', () => {
    const toml = [
      '[db]',
      'schemas = ["private"]',
      '[api]',
      'port = 24321',
      'schemas = ["public"]',
      '[auth]',
    ].join('\n');
    expect(exposedSchemas(toml)).toEqual(['public']);
  });

  it('reads the list when [api] is the last section', () => {
    expect(exposedSchemas('[api]\nschemas = ["public", "reports"]\n')).toEqual(['public', 'reports']);
  });

  it('fails loudly rather than check no schema at all', () => {
    expect(() => exposedSchemas('[api]\nport = 24321\n[db]\nschemas = ["public"]')).toThrow(
      /no schemas list/,
    );
  });
});
