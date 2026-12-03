import { describe, expect, it } from 'vitest';
import type { ProjectWorkspace } from '../../src/shared/types';
import {
  availableProjectName,
  importedProject,
  portableProject,
} from '../../src/renderer/projects/portableProjects';

const project = (): ProjectWorkspace => ({
  id: 'project',
  name: 'Work',
  profiles: [
    {
      id: 'source',
      config: {
        name: 'Database',
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        user: 'tester',
        password: 'secret',
        tls: 'disable',
        credentialSources: {
          databasePassword: { provider: 'environment', variable: 'DB_PASSWORD' },
        },
      },
      sourcePath: '/private/settings.xml',
      sourceId: 'datagrip-source',
      warnings: [],
      requiresPassword: true,
    },
  ],
  tabs: [
    {
      id: 'one',
      name: 'One',
      sql: 'SELECT 1;',
      savedSql: '',
      path: '/private/one.sql',
      dataSourceId: 'source',
      databaseSessionId: 'session',
    },
    {
      id: 'two',
      name: 'Two',
      sql: 'SELECT 2;',
      savedSql: 'SELECT 2;',
      path: null,
      dataSourceId: 'source',
      databaseSessionId: 'session',
    },
  ],
  activeTabId: 'two',
  history: [{ sql: 'private history', time: 'now', duration: 1 }],
  sidebarWidth: 300,
});

describe('portable projects', () => {
  it('excludes secrets, local file identities, history and live result state while keeping current drafts', () => {
    const original = project();
    const packageValue = portableProject(original, { theme: 'dark' }, [
      { path: '/private/one.sql', name: 'one.sql', sql: 'stale disk version' },
      { path: '/private/extra.sql', name: 'extra.sql', sql: 'SELECT 3;' },
    ]);
    const text = JSON.stringify(packageValue);
    expect(text).not.toContain('"secret"');
    expect(text).not.toContain('/private/');
    expect(text).not.toContain('private history');
    expect(text).not.toContain('stale disk version');
    expect(packageValue.project.tabs.map((tab) => tab.sql)).toEqual([
      'SELECT 1;',
      'SELECT 2;',
      'SELECT 3;',
    ]);
    expect(packageValue.project.profiles[0].config.credentialSources?.databasePassword).toEqual({
      provider: 'environment',
      variable: 'DB_PASSWORD',
    });
    expect(original.profiles[0].config.password).toBe('secret');
  });
  it('remaps all identities consistently without attaching to existing credentials or sessions', () => {
    const original = project();
    const imported = importedProject(portableProject(original, {}), 'New work');
    expect(imported.name).toBe('New work');
    expect(imported.id).not.toBe(original.id);
    expect(imported.profiles[0].id).not.toBe('source');
    expect(imported.tabs.every((tab) => tab.dataSourceId === imported.profiles[0].id)).toBe(true);
    expect(imported.tabs[0].databaseSessionId).toBe(imported.tabs[1].databaseSessionId);
    expect(imported.tabs[0].databaseSessionId).not.toBe('session');
    expect(imported.activeTabId).toBe(imported.tabs[1].id);
    expect(imported.tabs.every((tab) => tab.path === null && !tab.recoveredEdits?.length)).toBe(
      true,
    );
  });
  it('previews a nonconflicting name and refuses oversized document sets', () => {
    expect(
      availableProjectName('Work', [project(), { ...project(), id: 'second', name: 'Work (2)' }]),
    ).toBe('Work (3)');
    const large = project();
    large.tabs = Array.from({ length: 256 }, (_, index) => ({ ...large.tabs[0], id: `${index}` }));
    expect(() =>
      portableProject(large, {}, [{ path: '/extra.sql', name: 'extra.sql', sql: '' }]),
    ).toThrow('256');
  });
  it('rejects corrupt identity mappings instead of silently attaching drafts to another connection', () => {
    const duplicate = project();
    duplicate.profiles.push({
      ...duplicate.profiles[0],
      config: { ...duplicate.profiles[0].config, host: 'other.invalid' },
    });
    expect(() =>
      importedProject(
        { format: 'birdsql-project', version: 1, preferences: {}, project: duplicate },
        'Imported',
      ),
    ).toThrow('duplicate');
    const missing = project();
    missing.tabs[0].dataSourceId = 'missing';
    expect(() => portableProject(missing, {})).toThrow('missing');
    const tabs = project();
    tabs.tabs[1].id = tabs.tabs[0].id;
    expect(() => portableProject(tabs, {})).toThrow('duplicate');
    const active = project();
    active.activeTabId = 'missing';
    expect(() => portableProject(active, {})).toThrow('active SQL document');
  });
  it('preserves unsaved open SQL when project folder paths use a different canonical identity', () => {
    const original = project();
    const value = portableProject(
      original,
      {},
      [{ path: '/canonical/one.sql', name: 'one.sql', sql: 'stale disk content' }],
      { '/private/one.sql': '/canonical/one.sql' },
    );
    expect(value.project.tabs.map((tab) => tab.sql)).toEqual(['SELECT 1;', 'SELECT 2;']);
    expect(JSON.stringify(value)).not.toContain('stale disk content');
  });
});
