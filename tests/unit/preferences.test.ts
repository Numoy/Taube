import { describe, expect, it } from 'vitest';
import {
  defaultPreferences,
  normalizePreferences,
  preferencesKey,
  readPreferences,
} from '../../src/renderer/components/preferences';
import { sessionIdentity } from '../../src/renderer/connections/connectionIdentity';
import type { ConnectionConfig } from '../../src/shared/types';

describe('workspace preferences', () => {
  it('migrates the existing theme without changing dense workflow defaults', () => {
    const storage = { getItem: (key: string) => (key === 'taube-theme' ? 'light' : null) };
    expect(readPreferences(storage)).toEqual({ ...defaultPreferences, theme: 'light' });
  });
  it('restores supported choices and ignores malformed fields independently', () => {
    expect(
      normalizePreferences({
        theme: 'light',
        editorFontSize: 18,
        density: 'comfortable',
        defaultPageSize: 1000,
        executionBehavior: 'statement',
        mapBasemap: 'carto-light',
        mapProjection: 'globe',
      }),
    ).toEqual({
      theme: 'light',
      editorFontSize: 18,
      density: 'comfortable',
      defaultPageSize: 1000,
      executionBehavior: 'statement',
      mapBasemap: 'carto-light',
      mapProjection: 'globe',
    });
    for (const value of [
      null,
      [],
      'bad',
      {
        theme: 'sepia',
        editorFontSize: 100,
        density: 'huge',
        defaultPageSize: 1e9,
        executionBehavior: 'unsafe',
        mapBasemap: 'unknown-provider',
        mapProjection: '3d-mars',
      },
    ])
      expect(normalizePreferences(value)).toEqual(defaultPreferences);
    for (const size of [NaN, Infinity, 13.5, 9, 25, '16'])
      expect(normalizePreferences({ editorFontSize: size }).editorFontSize).toBe(13);
  });
  it('handles inaccessible and damaged storage without blocking startup', () => {
    expect(
      readPreferences({
        getItem: () => {
          throw new Error('unavailable');
        },
      }),
    ).toEqual(defaultPreferences);
    expect(readPreferences({ getItem: (key) => (key === preferencesKey ? '{' : null) })).toEqual(
      defaultPreferences,
    );
    expect(
      readPreferences({ getItem: (key) => (key === preferencesKey ? '{' : 'light') }).theme,
    ).toBe('light');
  });
  it('keeps read-only policy in the native session identity while environment is presentation metadata', () => {
    const source: ConnectionConfig = {
      name: 'Fixture',
      host: 'localhost',
      port: 5432,
      database: 'fixture',
      user: 'reader',
      password: '',
      tls: 'disable',
    };
    expect(sessionIdentity({ ...source, readOnly: false })).toBe(sessionIdentity(source));
    expect(sessionIdentity({ ...source, readOnly: true })).not.toBe(sessionIdentity(source));
    expect(sessionIdentity({ ...source, environment: 'production' })).toBe(sessionIdentity(source));
  });
});
