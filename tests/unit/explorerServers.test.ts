import { describe, expect, it } from 'vitest';
import { groupSourcesByServer } from '../../src/renderer/explorer/explorerServers';
import type { ImportedSource } from '../../src/shared/types';

function source(
  id: string,
  name: string,
  database: string,
  user: string,
  host = '10.0.0.1',
  sshHost?: string,
): ImportedSource {
  return {
    id,
    config: {
      name,
      host,
      port: 5432,
      database,
      user,
      password: '',
      tls: 'prefer',
      ssh: sshHost
        ? {
            enabled: true,
            host: sshHost,
            port: 22,
            user: 'root',
            auth: 'agent',
            privateKey: null,
            password: '',
            passphrase: '',
            knownHostsPath: null,
            hostKeyFingerprint: null,
          }
        : null,
    },
  } as ImportedSource;
}

describe('database explorer server groups', () => {
  it('groups data sources of one server under their shared name and labels them by database', () => {
    const members = groupSourcesByServer([
      source('a', 'Sample Develop', 'api', 'api'),
      source('b', 'Sample Develop keycloak', 'keycloak', 'keycloak'),
      source('c', 'Other', 'api', 'api', '10.0.0.2'),
    ]);
    expect(members.get('a')).toEqual({
      serverId: '10.0.0.1:5432',
      serverName: 'Sample Develop',
      host: '10.0.0.1',
      label: 'api',
    });
    expect(members.get('b')?.label).toBe('keycloak');
    expect(members.has('c')).toBe(false);
  });

  it('adds the user when one database appears twice and falls back to the host without a shared name', () => {
    const members = groupSourcesByServer([
      source('a', 'Staging', 'api', 'api'),
      source('b', 'Root access', 'api', 'root'),
    ]);
    expect([members.get('a')?.label, members.get('b')?.label]).toEqual(['api (api)', 'api (root)']);
    expect(members.get('a')?.serverName).toBe('10.0.0.1');
  });

  it('keeps the data source name when database and user are both the same', () => {
    const members = groupSourcesByServer([
      source('a', 'Sample', 'api', 'api'),
      source('b', 'Sample copy', 'api', 'api'),
    ]);
    expect([members.get('a')?.label, members.get('b')?.label]).toEqual(['Sample', 'Sample copy']);
  });

  it('keeps tunnels to different servers apart although both use localhost', () => {
    const members = groupSourcesByServer([
      source('a', 'Dev', 'api', 'root', 'localhost', '10.1.0.1'),
      source('b', 'Staging', 'api', 'root', 'localhost', '10.1.0.2'),
      source('c', 'Dev reports', 'api', 'reports', 'localhost', '10.1.0.1'),
    ]);
    expect(members.has('b')).toBe(false);
    expect(members.get('c')).toEqual({
      serverId: 'localhost:5432@10.1.0.1:22',
      serverName: 'Dev',
      host: '10.1.0.1',
      label: 'api (reports)',
    });
  });
});
