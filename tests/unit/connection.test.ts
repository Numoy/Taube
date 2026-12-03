import { describe, expect, it } from 'vitest';
import { parseConnectionUrl } from '../../src/renderer/connections/connection';
import { toCsv } from '../../src/renderer/grid/results';
describe('connection URL intake', () => {
  it('decodes credentials and database without losing encoded punctuation', () => {
    expect(
      parseConnectionUrl(
        'postgresql://marv:p%40ss%3Aword@db.example.com:6543/my%20db?sslmode=require',
      ),
    ).toEqual({
      name: 'my db',
      host: 'db.example.com',
      port: 6543,
      database: 'my db',
      user: 'marv',
      password: 'p@ss:word',
      tls: 'require',
    });
  });
  it('preserves imported TLS semantics, currentSchema, and root certificates', () => {
    expect(
      parseConnectionUrl(
        'postgres://me@db.example.com/postgres?sslmode=verify-ca&currentSchema=analytics%2Cpublic&sslrootcert=%2Ftmp%2Fca.pem',
      ),
    ).toMatchObject({
      tls: 'verifyca',
      searchPath: 'analytics,public',
      sslRootCert: '/tmp/ca.pem',
    });
    expect(parseConnectionUrl('postgres://me@db.example.com/postgres?sslmode=prefer').tls).toBe(
      'prefer',
    );
    expect(() => parseConnectionUrl('postgres://me@db.example.com/postgres?sslmode=allow')).toThrow(
      'sslmode',
    );
  });
  it('defaults remote connections to verified TLS and recognizes local IPv6', () => {
    expect(parseConnectionUrl('postgres://me@db.example.com/postgres').tls).toBe('verify');
    expect(parseConnectionUrl('postgres://me@[::1]/postgres')).toMatchObject({
      host: '::1',
      tls: 'disable',
    });
    expect(() => parseConnectionUrl('https://me@db.example.com/postgres')).toThrow('postgres://');
  });
});
it('exports duplicate column names, nulls, quotes, and newlines without corrupting CSV', () => {
  expect(
    toCsv({
      command: 'SELECT',
      columns: [
        { name: 'a', dataTypeId: 25 },
        { name: 'a', dataTypeId: 25 },
      ],
      rows: [['quote"\nvalue', null]],
      rowCount: 1,
      truncated: false,
    }),
  ).toBe('"a","a"\r\n"quote""\nvalue",""');
});
