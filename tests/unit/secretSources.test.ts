import { describe, expect, test } from 'vitest';
import { secretSourceError } from '../../src/renderer/connections/SecretInput';

describe('external credential source validation', () => {
  test('accepts documented references and process environment names', () => {
    expect(
      secretSourceError({
        provider: 'onepassword',
        reference: 'op://Work Vault/Database/password',
        account: 'Work',
      }),
    ).toBeNull();
    expect(
      secretSourceError({ provider: 'environment', variable: 'BIRDSQL_DB_PASSWORD_2' }),
    ).toBeNull();
  });
  test('rejects malformed references, option queries and shell expressions', () => {
    for (const reference of [
      'op://v/i',
      'https://v/i/field',
      'op://v/i/field?attribute=otp',
      'op://v//field',
    ])
      expect(secretSourceError({ provider: 'onepassword', reference, account: '' })).not.toBeNull();
    for (const variable of ['$(env)', '1PASSWORD', 'DB PASSWORD', ''])
      expect(secretSourceError({ provider: 'environment', variable })).not.toBeNull();
  });
});
