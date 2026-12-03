import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signingEnvironment } from '../../scripts/release/signing.mjs';

const roots: string[] = [];
const fingerprint = 'A'.repeat(40);
function workspace(pin?: string) {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-signing-test-'));
  roots.push(root);
  if (pin !== undefined)
    writeFileSync(join(root, '.birdsql-signing.json'), JSON.stringify({ identity: pin }));
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
describe('persistent macOS signing', () => {
  it('pins every packaged update to the configured certificate', () => {
    expect(
      signingEnvironment(
        ['build', '--bundles', 'app'],
        { PATH: '/bin' },
        'darwin',
        workspace(fingerprint),
      ),
    ).toEqual({ PATH: '/bin', APPLE_SIGNING_IDENTITY: fingerprint });
  });
  it('refuses an ad-hoc fallback, missing identity, or different signer', () => {
    expect(() => signingEnvironment(['build'], {}, 'darwin', workspace())).toThrow(
      'persistent signing identity',
    );
    expect(() =>
      signingEnvironment(['build'], { APPLE_SIGNING_IDENTITY: '-' }, 'darwin', workspace()),
    ).toThrow('persistent signing identity');
    expect(() =>
      signingEnvironment(
        ['build'],
        { APPLE_SIGNING_IDENTITY: 'other' },
        'darwin',
        workspace(fingerprint),
      ),
    ).toThrow('differs');
    expect(() => signingEnvironment(['build'], {}, 'darwin', workspace('-'))).toThrow('Invalid');
  });
  it('rejects configuration overrides that could replace the pinned identity', () => {
    const root = workspace(fingerprint);
    for (const args of [
      ['build', '-c', '{}'],
      ['build', '--config={}'],
      ['build', '-c{}'],
      ['build', '-vc{}'],
    ])
      expect(() => signingEnvironment(args, {}, 'darwin', root)).toThrow('overrides');
    expect(() => signingEnvironment(['build'], { TAURI_CONFIG: '{}' }, 'darwin', root)).toThrow(
      'overrides',
    );
  });
  it('enforces signing for verbose builds and separate bundling and rejects skipped signing', () => {
    const root = workspace(fingerprint);
    for (const args of [
      ['-vv', 'build'],
      ['--verbose', 'bundle', '--bundles', 'app'],
    ])
      expect(signingEnvironment(args, {}, 'darwin', root).APPLE_SIGNING_IDENTITY).toBe(fingerprint);
    for (const args of [
      ['build', '--no-sign'],
      ['bundle', '--no-sign=true'],
    ])
      expect(() => signingEnvironment(args, {}, 'darwin', root)).toThrow('retain');
    expect(() => signingEnvironment(['-v', 'build'], {}, 'darwin', workspace())).toThrow(
      'persistent',
    );
  });
  it('supports an explicit persistent CI identity and leaves development and other platforms alone', () => {
    const env = { APPLE_SIGNING_IDENTITY: fingerprint };
    expect(signingEnvironment(['build'], env, 'darwin', workspace())).toEqual(env);
    expect(signingEnvironment(['dev'], {}, 'darwin', workspace())).toEqual({});
    expect(signingEnvironment(['dev', '--features', 'build'], {}, 'darwin', workspace())).toEqual(
      {},
    );
    expect(
      signingEnvironment(['build', '-taarch64-apple-darwin'], env, 'darwin', workspace()),
    ).toEqual(env);
    expect(signingEnvironment(['build'], {}, 'linux', workspace())).toEqual({});
  });
});
