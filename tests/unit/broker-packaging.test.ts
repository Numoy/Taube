import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  packagedAppPath,
  prepareCredentialBroker,
} from '../../scripts/release/credential-broker.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));
const roots: string[] = [];
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-broker-packaging-'));
  roots.push(root);
  const dir = join(root, '.tools/birdsql-credentials');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'src-tauri/broker'), { recursive: true });
  writeFileSync(join(root, 'src-tauri/broker/BirdSQLCredentials.swift'), 'fixture source');
  writeFileSync(
    join(root, '.birdsql-signing.json'),
    JSON.stringify({ identity: 'A'.repeat(40), brokerHash: digest('fixture binary') }),
  );
  writeFileSync(
    join(dir, 'metadata.json'),
    JSON.stringify({ identity: 'A'.repeat(40), sourceHash: digest('fixture source') }),
  );
  return { root, binary: join(dir, 'birdsql-credentials') };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
describe('frozen credential helper packaging', () => {
  it('reuses the pinned helper and exposes its hash to the final packaging check', () => {
    const { root, binary } = workspace();
    writeFileSync(binary, 'fixture binary');
    expect(prepareCredentialBroker({}, root)).toEqual({
      BIRDSQL_CREDENTIAL_BROKER: binary,
      BIRDSQL_CREDENTIAL_BROKER_SHA256: digest('fixture binary'),
    });
  });
  it('refuses to regenerate a missing or modified pinned helper', () => {
    const { root, binary } = workspace();
    expect(() => prepareCredentialBroker({}, root)).toThrow('Restore');
    writeFileSync(binary, 'changed binary');
    expect(() => prepareCredentialBroker({}, root)).toThrow('Restore');
  });
  it('requires a deliberate migration when helper code changes', () => {
    const { root, binary } = workspace();
    writeFileSync(binary, 'fixture binary');
    writeFileSync(join(root, 'src-tauri/broker/BirdSQLCredentials.swift'), 'changed source');
    expect(() => prepareCredentialBroker({}, root)).toThrow('migration');
  });
  it('locates debug and targeted app bundles and rejects installer formats that omit the final helper', () => {
    expect(packagedAppPath(['build', '--bundles', 'app'], {}, '/fixture')).toBe(
      '/fixture/src-tauri/target/release/bundle/macos/BirdSQL.app',
    );
    expect(
      packagedAppPath(
        ['build', '-vd', '-taarch64-apple-darwin'],
        { CARGO_TARGET_DIR: '/cache' },
        '/fixture',
        'arm64',
      ),
    ).toBe('/cache/aarch64-apple-darwin/debug/bundle/macos/BirdSQL.app');
    expect(() =>
      packagedAppPath(['build', '-vtaarch64-apple-darwin'], {}, '/fixture', 'arm64'),
    ).toThrow('separate short');
    expect(() =>
      packagedAppPath(['build', '-dvtaarch64-apple-darwin'], {}, '/fixture', 'arm64'),
    ).toThrow('separate short');
    expect(() =>
      packagedAppPath(['build', '--target', 'x86_64-apple-darwin'], {}, '/fixture', 'arm64'),
    ).toThrow('matching host');
    expect(() =>
      packagedAppPath(['build', '--target', 'universal-apple-darwin'], {}, '/fixture', 'arm64'),
    ).toThrow('matching host');
    expect(() => packagedAppPath(['build', '--bundles', 'app,dmg'], {}, '/fixture')).toThrow(
      '--bundles app',
    );
    expect(() => packagedAppPath(['build', '--bundles', 'app', 'dmg'], {}, '/fixture')).toThrow(
      'only one',
    );
    expect(() => packagedAppPath(['build', '--bundles=app', 'dmg'], {}, '/fixture')).toThrow(
      'only one',
    );
  });
});
