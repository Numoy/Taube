import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '../../src/shared/types';
import {
  matchesSessionIdentity,
  serverIdentity,
  sessionIdentity,
} from '../../src/renderer/connections/connectionIdentity';

const config: ConnectionConfig = {
  name: 'Owned source',
  host: 'localhost',
  port: 5432,
  database: 'owned',
  user: 'postgres',
  password: 'owned-password',
  tls: 'prefer',
};

describe('database session identities', () => {
  it('matches a fresh form to its Rust-serialized configuration despite key order and null defaults', () => {
    const serialized: ConnectionConfig = {
      ssh: null,
      sslRootCert: null,
      searchPath: null,
      tls: 'prefer',
      password: '',
      user: 'postgres',
      database: 'owned',
      port: 5432,
      host: 'localhost',
      name: 'Saved name',
    };
    expect(sessionIdentity(serialized)).toBe(sessionIdentity(config));
    expect(JSON.parse(sessionIdentity(config))).toMatchObject({
      host: 'localhost',
      database: 'owned',
      searchPath: null,
      sslRootCert: null,
      ssh: null,
    });
  });
  it('normalizes SSH serialization defaults while keeping its routing and security settings distinct', () => {
    const tunnel: ConnectionConfig = {
      ...config,
      ssh: {
        enabled: true,
        host: 'bastion',
        port: 22,
        user: 'tunnel',
        auth: 'key',
        privateKey: '/owned/key',
        password: 'owned-ssh-password',
        passphrase: 'owned-passphrase',
        knownHostsPath: null,
        hostKeyFingerprint: null,
      },
    };
    const serialized: ConnectionConfig = {
      ...tunnel,
      ssh: {
        agentSocketPath: null,
        hostKeyFingerprint: null,
        knownHostsPath: null,
        passphrase: '',
        password: '',
        privateKey: '/owned/key',
        auth: 'key',
        user: 'tunnel',
        port: 22,
        host: 'bastion',
        enabled: true,
      },
    };
    expect(sessionIdentity(serialized)).toBe(sessionIdentity(tunnel));
    expect(sessionIdentity({ ...tunnel, ssh: { ...tunnel.ssh!, host: 'other-bastion' } })).not.toBe(
      sessionIdentity(tunnel),
    );
    expect(
      sessionIdentity({
        ...tunnel,
        ssh: { ...tunnel.ssh!, agentSocketPath: '/owned/other-agent' },
      }),
    ).not.toBe(sessionIdentity(tunnel));
    expect(sessionIdentity({ ...tunnel, ssh: { ...tunnel.ssh!, enabled: false } })).toBe(
      sessionIdentity(config),
    );
    expect(sessionIdentity(tunnel)).not.toContain('owned-password');
    expect(sessionIdentity(tunnel)).not.toContain('owned-ssh-password');
    expect(sessionIdentity(tunnel)).not.toContain('owned-passphrase');
  });
  it('preserves meaningful database, TLS and schema changes', () => {
    for (const different of [
      { host: 'other-host' },
      { port: 5433 },
      { database: 'other-database' },
      { user: 'other-user' },
      { tls: 'require' as const },
      { channelBinding: 'require' as const },
      { sslRootCert: '/owned/root.pem' },
      { searchPath: 'other_schema' },
    ])
      expect(sessionIdentity({ ...config, ...different })).not.toBe(sessionIdentity(config));
    expect(sessionIdentity({ ...config, channelBinding: 'prefer' })).toBe(sessionIdentity(config));
    expect(serverIdentity({ ...config, searchPath: 'other_schema' })).toBe(serverIdentity(config));
  });
  it('accepts logically matching legacy offline schema-cache targets without weakening target checks', () => {
    const legacy = JSON.stringify({ ...config, name: '', password: '', ssh: null });
    expect(matchesSessionIdentity(legacy, { ...config, searchPath: null, sslRootCert: null })).toBe(
      true,
    );
    expect(matchesSessionIdentity(legacy, { ...config, host: 'other-host' })).toBe(false);
    expect(matchesSessionIdentity(legacy, { ...config, searchPath: 'other_schema' })).toBe(false);
    for (const malformed of [undefined, '', '{', 'null', '[]'])
      expect(matchesSessionIdentity(malformed, config)).toBe(false);
  });
});

it('changing credential providers invalidates connection identity without including secrets', () => {
  const linked: ConnectionConfig = {
    ...config,
    credentialSources: {
      databasePassword: {
        provider: 'onepassword',
        reference: 'op://owned/item/password',
        account: 'Work',
      },
    },
  };
  expect(sessionIdentity(linked)).not.toBe(sessionIdentity(config));
  expect(sessionIdentity({ ...linked, password: 'different secret' })).toBe(
    sessionIdentity(linked),
  );
  expect(
    sessionIdentity({
      ...linked,
      credentialSources: {
        databasePassword: {
          provider: 'onepassword',
          reference: 'op://owned/other/password',
          account: 'Work',
        },
      },
    }),
  ).not.toBe(sessionIdentity(linked));
  expect(sessionIdentity({ ...config, credentialSources: {} })).toBe(sessionIdentity(config));
});
