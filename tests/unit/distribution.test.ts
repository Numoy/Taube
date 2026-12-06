import { describe, expect, it, vi, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import {
  assertAccepted,
  distributionEnvironment,
  distributionHelper,
  loadDistribution,
  thirdPartyNotices,
  validateDistributionConfig,
  verifyDistributionSignature,
} from '../../scripts/release/distribution.mjs';
import { execFileSync, spawnSync } from 'node:child_process';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const config = {
  channel: 'developer-id',
  identity: 'A'.repeat(40),
  teamId: 'ABCDEFGHIJ',
  notaryProfile: 'BirdSQL-Distribution',
  arch: 'arm64',
  identifier: 'local.fieldwork.postgres',
  helper: distributionHelper,
  sourceHash: digest('source'),
  brokerHash: digest('helper'),
};
const roots: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('public macOS release boundary', () => {
  it('isolates production signing and helper output from local updates and automatic early notarization', () => {
    const env = distributionEnvironment(
      config,
      {
        APPLE_SIGNING_IDENTITY: 'local',
        APPLE_PASSWORD: 'secret',
        APPLE_API_KEY: 'key',
        CARGO_TARGET_DIR: '/local',
        PATH: '/bin',
      },
      '/fixture',
    );
    expect(env.APPLE_SIGNING_IDENTITY).toBe(config.identity);
    expect(env.APPLE_PASSWORD).toBeUndefined();
    expect(env.APPLE_API_KEY).toBeUndefined();
    expect(env.CARGO_TARGET_DIR).toBe('/fixture/.tools/birdsql-distribution/target');
    expect(env.BIRDSQL_CREDENTIAL_BROKER).toBe(`/fixture/${distributionHelper}`);
    expect(env.CARGO_BUILD_JOBS).toBe('2');
  });
  it('rejects signer/path/architecture changes and local build overrides', () => {
    for (const change of [
      { channel: 'local' },
      { identity: '-' },
      { teamId: 'bad' },
      { identifier: 'other.app' },
      { helper: '../helper' },
      { arch: 'x64' },
      { brokerHash: '' },
      { notaryProfile: '' },
    ])
      expect(() => validateDistributionConfig({ ...config, ...change }, 'arm64')).toThrow();
    expect(() => validateDistributionConfig(config, 'x64')).toThrow('Apple Silicon');
    for (const name of [
      'TAURI_CONFIG',
      'BIRDSQL_CREDENTIAL_BROKER',
      'BIRDSQL_CREDENTIAL_BROKER_SHA256',
    ])
      expect(() => distributionEnvironment(config, { [name]: 'override' })).toThrow('overrides');
  });
  it('never regenerates a missing/changed frozen public helper or changed helper source', () => {
    const root = mkdtempSync(join(tmpdir(), 'birdsql-distribution-'));
    roots.push(root);
    mkdirSync(join(root, 'src-tauri/broker'), { recursive: true });
    mkdirSync(join(root, '.tools/birdsql-distribution/credentials'), { recursive: true });
    writeFileSync(join(root, '.birdsql-distribution.json'), JSON.stringify(config));
    writeFileSync(join(root, 'src-tauri/broker/BirdSQLCredentials.swift'), 'source');
    expect(() => loadDistribution(root)).toThrow('Restore');
    writeFileSync(join(root, distributionHelper), 'modified');
    expect(() => loadDistribution(root)).toThrow('Restore');
    writeFileSync(join(root, distributionHelper), 'helper');
    writeFileSync(join(root, 'src-tauri/broker/BirdSQLCredentials.swift'), 'changed source');
    expect(() => loadDistribution(root)).toThrow('migration');
    expect(execFileSync).not.toHaveBeenCalled();
  });
  it('requires a Developer ID timestamp, hardened runtime, matching team and pinned certificate', () => {
    const info = `Authority=Developer ID Application: Example (${config.teamId})\nTeamIdentifier=${config.teamId}\nTimestamp=21 Oct 2026\nCodeDirectory flags=0x10000(runtime)\n`;
    for (const invalid of [
      info.replace('Timestamp=', 'Signed Time='),
      info.replace('runtime', 'none'),
      info.replace(`TeamIdentifier=${config.teamId}`, 'TeamIdentifier=OTHER'),
      info.replace('Developer ID Application:', 'Apple Development:'),
    ]) {
      vi.mocked(spawnSync).mockReturnValue({ status: 0, stderr: invalid } as ReturnType<
        typeof spawnSync
      >);
      expect(() => verifyDistributionSignature('/fixture', config)).toThrow('timestamped');
    }
    vi.mocked(spawnSync).mockReturnValue({ status: 0, stderr: info } as ReturnType<
      typeof spawnSync
    >);
    verifyDistributionSignature('/fixture', config);
    expect(execFileSync).toHaveBeenLastCalledWith(
      '/usr/bin/codesign',
      [
        '--verify',
        '--strict',
        '-R',
        `=anchor apple generic and certificate leaf = H"${config.identity}"`,
        '/fixture',
      ],
      expect.anything(),
    );
  });
  it('ships upstream credits, nested native notices and the exact source archive for a crate', () => {
    const root = mkdtempSync(join(tmpdir(), 'birdsql-notices-'));
    roots.push(root);
    function write(path: string, value: string) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), value);
    }
    write('package.json', JSON.stringify({ dependencies: { icons: '1.0.0' } }));
    const applicationLicense = 'MIT License\n\nCopyright (c) BirdSQL contributors\n';
    write('LICENSE', applicationLicense);
    write('THIRD_PARTY_NOTICES.md', 'BirdSQL third-party notices');
    write('src-tauri/models/LICENSE-QWEN.txt', 'Optional model license');
    write('third-party/bindings/LICENSE', 'Binding author credit');
    write('patches/appdmg-LICENSE.txt', 'Installer tool credit');
    write('patches/node-gyp-LICENSE.txt', 'Build tool patch credit');
    write(
      'node_modules/icons/package.json',
      JSON.stringify({
        name: 'icons',
        version: '1.0.0',
        license: 'ISC',
        dependencies: { subicon: '1.0.0' },
      }),
    );
    write('node_modules/icons/LICENSE', 'Icon author credit');
    write(
      'node_modules/subicon/package.json',
      JSON.stringify({ name: 'subicon', version: '1.0.0', license: 'MIT' }),
    );
    write('node_modules/subicon/LICENSE', 'Subicon author credit');
    write('native/packed/vendor/crypto/NOTICE.txt', 'Bundled native author credit');
    write('native/TERMS', 'Declared license file');
    write('native/src/copying.rs', 'Application source');
    const crate = {
      name: 'native',
      version: '1.2.3',
      license_file: 'TERMS',
      manifest_path: join(root, 'native/Cargo.toml'),
      source: 'registry+https://github.com/rust-lang/crates.io-index',
    };
    const newerCrate = { ...crate, version: '2.0.0' };
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify({ packages: [newerCrate, crate] }));
    const notices = thirdPartyNotices(root, {});
    expect(notices.startsWith(`BirdSQL application code license\n\n${applicationLicense}`)).toBe(
      true,
    );
    for (const credit of [
      'Icon author credit',
      'Binding author credit',
      'Bundled native author credit',
      'Declared license file',
      'Optional model license',
      'Installer tool credit',
      'Build tool patch credit',
      'Subicon author credit',
    ])
      expect(notices).toContain(credit);
    expect(notices.indexOf('native 1.2.3')).toBeLessThan(notices.indexOf('native 2.0.0'));
    expect(notices).toContain('https://crates.io/api/v1/crates/native/1.2.3/download');
    expect(notices).not.toContain('Application source');
    expect(notices).not.toContain(root);

    write('outside/LEAK', 'Outside notice');
    vi.mocked(execFileSync).mockReturnValue(
      JSON.stringify({ packages: [{ ...crate, license_file: '../outside/LEAK' }] }),
    );
    expect(() => thirdPartyNotices(root, {})).toThrow('outside its dependency package');

    mkdirSync(join(root, 'llama'), { recursive: true });
    write('llama/LICENSE', 'MIT');
    vi.mocked(execFileSync).mockReturnValue(
      JSON.stringify({
        packages: [
          {
            name: 'llama-cpp-sys-2',
            version: '0.1.0',
            manifest_path: join(root, 'llama/Cargo.toml'),
            source: 'registry+https://github.com/rust-lang/crates.io-index',
          },
        ],
      }),
    );
    expect(() => thirdPartyNotices(root, {})).toThrow('bundled llama.cpp license is missing');

    const emptyRoot = mkdtempSync(join(tmpdir(), 'birdsql-dist-missing-'));
    roots.push(emptyRoot);
    expect(() => loadDistribution(emptyRoot)).toThrow('distribution:setup');
  });
  it('accepts only completed Apple notarization submissions', () => {
    const id = '12345678-1234-1234-1234-123456789abc';
    expect(assertAccepted({ status: 'Accepted', id })).toBe(id);
    for (const response of [
      { status: 'In Progress', id },
      { status: 'Invalid', id },
      { status: 'Accepted', id: '' },
      {},
    ])
      expect(() => assertAccepted(response)).toThrow('not accepted');
  });
});
