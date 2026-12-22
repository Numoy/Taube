import { describe, expect, it } from 'vitest';
import {
  connectionEndpointError,
  detectConnectionProvider,
  readConnectionString,
} from '../../src/renderer/connections/connectionProviders';

describe('hosted PostgreSQL quick connect', () => {
  it('recognizes service hosts without matching lookalike domains', () => {
    expect(detectConnectionProvider('db.owned.supabase.co')).toBe('supabase');
    expect(detectConnectionProvider('aws-0-eu-central-1.pooler.supabase.com')).toBe('supabase');
    expect(detectConnectionProvider('ep-owned.eu-central-1.aws.neon.tech')).toBe('neon');
    expect(detectConnectionProvider('owned.proxy.rlwy.net')).toBe('railway');
    for (const host of ['db.supabase.co.example.test', 'neon.tech.example.test', 'example.test'])
      expect(detectConnectionProvider(host)).toBe('postgresql');
  });
  it('turns the Supabase password placeholder into a separate password prompt', () => {
    const result = readConnectionString(
      'postgresql://postgres:[YOUR-PASSWORD]@db.owned.supabase.co:5432/postgres',
      'postgresql',
    );
    expect(result).toMatchObject({
      provider: 'supabase',
      needsPassword: true,
      config: { name: 'Supabase · postgres', password: '', tls: 'verify' },
    });
  });
  it('preserves session-pooler routing and encoded passwords exactly', () => {
    const result = readConnectionString(
      'postgres://postgres.owned:p%40ss%3A%2F%23@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require',
      'supabase',
    );
    expect(result).toMatchObject({
      needsPassword: false,
      config: {
        user: 'postgres.owned',
        host: 'aws-0-eu-central-1.pooler.supabase.com',
        port: 5432,
        password: 'p@ss:/#',
        tls: 'require',
      },
    });
  });
  it('preserves Neon channel binding and accepts copied psql commands', () => {
    const result = readConnectionString(
      "psql 'postgresql://owned:secret@ep-owned.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require'",
      'postgresql',
    );
    expect(result).toMatchObject({
      provider: 'neon',
      config: { database: 'neondb', tls: 'require', channelBinding: 'require' },
    });
  });
  it('accepts a copied Railway variable and its nonstandard port', () => {
    const result = readConnectionString(
      'DATABASE_PUBLIC_URL="postgresql://postgres:secret@owned.proxy.rlwy.net:15678/railway"',
      'railway',
    );
    expect(result).toMatchObject({
      provider: 'railway',
      config: { port: 15678, database: 'railway', tls: 'verify' },
    });
  });
  it('allows private Railway routing through an explicitly configured SSH tunnel', () => {
    const ssh = {
      enabled: true,
      host: 'owned-bastion.example.test',
      port: 22,
      user: 'owned',
      auth: 'agent' as const,
      privateKey: null,
      password: '',
      passphrase: '',
      knownHostsPath: null,
      hostKeyFingerprint: null,
    };
    expect(
      readConnectionString('postgres://owned@postgres.railway.internal/railway', 'railway', ssh)
        .config.host,
    ).toBe('postgres.railway.internal');
    expect(() =>
      readConnectionString('postgres://owned@postgres.railway.internal/railway', 'railway', {
        ...ssh,
        enabled: false,
      }),
    ).toThrow('DATABASE_PUBLIC_URL');
  });
  it('keeps generic PostgreSQL and encoded database names available', () => {
    expect(readConnectionString('postgres://owned@localhost/my%2Fdb', 'postgresql')).toMatchObject({
      needsPassword: true,
      config: { name: 'my/db', database: 'my/db', tls: 'disable' },
    });
  });
  it('rejects incompatible managed poolers and private Railway endpoints with an actionable alternative', () => {
    for (const host of ['db.owned.supabase.co', 'aws-0-eu-central-1.pooler.supabase.com'])
      expect(connectionEndpointError({ host, port: 6543 })).toContain('Session pooler');
    expect(() =>
      readConnectionString(
        'postgres://owned:secret@ep-owned-pooler.eu-central-1.aws.neon.tech/neondb',
        'neon',
      ),
    ).toThrow('Connection pooling off');
    expect(() =>
      readConnectionString('postgres://owned:secret@postgres.railway.internal/railway', 'railway'),
    ).toThrow('DATABASE_PUBLIC_URL');
  });
  it('does not silently discard unsupported security parameters or expose pasted secrets in errors', () => {
    const mtls = readConnectionString(
      'postgres://owned:owned-secret@host/db?sslmode=verify-full&sslcert=/owned/client.crt&sslkey=/owned/client.key',
      'postgresql',
    );
    expect(mtls.config.sslClientCert).toBe('/owned/client.crt');
    expect(mtls.config.sslClientKey).toBe('/owned/client.key');
    for (const input of [
      'postgres://owned:owned-secret@host/db?channel_binding=invalid',
      'postgres://owned:owned-secret@host/db?sslcrl=/owned/crl.pem',
      'postgres://owned:owned-secret@host/db#fragment',
      'https://owned.supabase.co',
    ]) {
      expect(() => readConnectionString(input, 'postgresql')).toThrow();
      try {
        readConnectionString(input, 'postgresql');
      } catch (error) {
        expect(String(error)).not.toContain('owned-secret');
        expect(String(error)).not.toContain('/owned/crl.pem');
      }
    }
  });
});
