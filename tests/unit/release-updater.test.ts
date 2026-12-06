import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../../scripts/release/distribution.mjs';
import {
  createUpdaterAssets,
  updateManifest,
  verifyUpdaterAssets,
  type UpdaterRelease,
} from '../../scripts/release/updater.mjs';

type ProcessCall = (
  command: string,
  args: string[],
  options?: { env: NodeJS.ProcessEnv },
) => string;
const { run, capture } = vi.hoisted(() => ({
  run: vi.fn<ProcessCall>(),
  capture: vi.fn<ProcessCall>(),
}));
vi.mock('../../scripts/release/distribution.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../scripts/release/distribution.mjs')>()),
  run,
  capture,
}));

const roots: string[] = [];
const bytes = Buffer.from('Synthetic archive fixture. No application is bundled.');
const version = '1.2.3',
  filename = 'BirdSQL-1.2.3-macos-arm64.dmg',
  archive = 'BirdSQL-1.2.3-macos-arm64.app.tar.gz';
const endpoint = 'https://updates.example.test/birdsql/latest.json';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-update-assets-'));
  roots.push(root);
  const output = join(root, 'release');
  mkdirSync(output);
  mkdirSync(join(root, 'src-tauri'));
  const pair = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('testonly');
  const rawPublicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const publicKey = Buffer.from(
    'untrusted comment: test\n' +
      Buffer.concat([Buffer.from('Ed'), keyId, rawPublicKey]).toString('base64'),
  ).toString('base64');
  const primary = sign(null, createHash('blake2b512').update(bytes).digest(), pair.privateKey);
  const comment = 'version:' + version;
  const signature = Buffer.from(
    [
      'untrusted comment: test',
      Buffer.concat([Buffer.from('ED'), keyId, primary]).toString('base64'),
      'trusted comment: ' + comment,
      sign(null, Buffer.concat([primary, Buffer.from(comment)]), pair.privateKey).toString(
        'base64',
      ),
    ].join('\n'),
  ).toString('base64');
  writeFileSync(join(output, filename), 'Synthetic installer');
  writeFileSync(join(output, 'THIRD-PARTY-NOTICES.txt'), 'Fixture credits');
  writeFileSync(join(root, 'src-tauri/updater-public-key.txt'), publicKey);
  const keyPath = join(root, 'signer.stub');
  writeFileSync(keyPath, 'Placeholder for a simulated signer');
  writeFileSync(
    join(root, '.birdsql-updater.json'),
    JSON.stringify({
      privateKey: keyPath,
      publicKey,
      service: 'local.fieldwork.postgres.build.updater-signing',
      account: 'stable',
    }),
  );
  const release: UpdaterRelease = {
    version,
    filename,
    sha256: sha256(join(output, filename)),
    notarizedAt: '2026-01-01T00:00:00Z',
  };
  const config = {
    plugins: { updater: { endpoints: [endpoint], requireSignedVersion: true, pubkey: publicKey } },
  };
  run.mockImplementation((command, args) => {
    if (command !== '/usr/bin/tar' || args[3] !== join(output, archive))
      throw new Error('Unexpected archive command');
    writeFileSync(args[3], bytes);
    return '';
  });
  capture.mockImplementation((command, args) => {
    if (command === '/usr/bin/security') return 'synthetic-authorization';
    if (command !== process.execPath || args.at(-1) !== join(output, archive))
      throw new Error('Unexpected signer command');
    writeFileSync(join(output, archive + '.sig'), signature);
    return '';
  });
  return { root, output, config, release, publicKey, signature, keyPath };
}

afterEach(() => {
  run.mockReset();
  capture.mockReset();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('updater release preparation', () => {
  it('assembles, verifies and republishes only the expected public files without signing an existing archive again', () => {
    const { root, output, release, config, publicKey, signature } = fixture();
    vi.stubEnv('TAURI_SIGNING_PRIVATE_KEY', 'synthetic-inherited-key');
    vi.stubEnv('TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'synthetic-inherited-password');
    writeFileSync(join(root, 'notes.txt'), 'Unicode release notes 🦆');
    createUpdaterAssets(root, output, release, config, ['--notes', 'notes.txt']);
    const expected = [
      filename,
      archive,
      archive + '.sig',
      'latest.json',
      'SHA256SUMS.txt',
      'THIRD-PARTY-NOTICES.txt',
      'RELEASE-NOTES.txt',
    ].sort();
    expect(readdirSync(join(output, 'public')).sort()).toEqual(expected);
    for (const name of expected.filter((name) => name !== 'RELEASE-NOTES.txt')) {
      expect(readFileSync(join(output, 'public', name))).toEqual(readFileSync(join(output, name)));
    }
    expect(readFileSync(join(output, 'public/RELEASE-NOTES.txt'), 'utf8')).toBe(
      'Unicode release notes 🦆\n',
    );
    expect(JSON.parse(readFileSync(join(output, 'latest.json'), 'utf8'))).toMatchObject({
      version,
      notes: 'Unicode release notes 🦆',
      pub_date: release.notarizedAt,
      platforms: { 'darwin-aarch64': { url: new URL(archive, endpoint).href, signature } },
    });
    const signingEnv = capture.mock.calls.find(([program]) => program === process.execPath)?.[2]
      ?.env;
    expect(signingEnv?.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();
    expect(signingEnv?.TAURI_SIGNING_PRIVATE_KEY_PASSWORD).toBe('synthetic-authorization');
    expect(readFileSync(join(output, 'SHA256SUMS.txt'), 'utf8')).toBe(
      [filename, archive, archive + '.sig']
        .map((name) => sha256(join(output, name)) + '  ' + name + '\n')
        .join(''),
    );
    const firstHash = release.updateSHA256;
    run.mockClear();
    capture.mockClear();
    const base = 'https://cdn.example.test/releases/';
    createUpdaterAssets(root, output, release, config, ['--base-url', base]);
    expect(release.updateSHA256).toBe(firstHash);
    expect(release.updateURL).toBe(new URL(archive, base).href);
    expect(release.updateEndpoint).toBe(endpoint);
    const feed = readFileSync(join(output, 'latest.json'), 'utf8');
    expect(JSON.parse(feed).notes).toBe('Unicode release notes 🦆');
    createUpdaterAssets(root, output, release, config, []);
    expect(readFileSync(join(output, 'latest.json'), 'utf8')).toBe(feed);
    createUpdaterAssets(root, output, release, config, ['--base-url', 'mirror/']);
    expect(release.updateURL).toBe(new URL('mirror/' + archive, endpoint).href);
    verifyUpdaterAssets(output, release, publicKey);
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
  });

  it('uses the versioned release notes when first preparing an update', () => {
    const { root, output, release, config } = fixture();
    mkdirSync(join(root, 'docs/releases'), { recursive: true });
    writeFileSync(join(root, 'docs/releases', version + '.txt'), 'The published release notes');
    createUpdaterAssets(root, output, release, config, []);
    expect(JSON.parse(readFileSync(join(output, 'latest.json'), 'utf8')).notes).toBe(
      'The published release notes',
    );
  });

  it('refuses oversized UTF-8 notes before creating or signing an archive', () => {
    const { root, output, release, config } = fixture();
    mkdirSync(join(root, 'docs/releases'), { recursive: true });
    writeFileSync(join(root, 'docs/releases', version + '.txt'), '🦆'.repeat(4096) + 'x');
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow('16 KiB');
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
    expect(existsSync(join(output, archive))).toBe(false);
  });

  it('refuses a changed installer before invoking the signer', () => {
    const { root, output, release, config } = fixture();
    writeFileSync(join(output, filename), 'different installer');
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow(
      'finalized installer changed',
    );
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
    expect(existsSync(join(output, 'latest.json'))).toBe(false);
  });

  it('rejects a changed publication date or unexpected platform even with matching upload copies', () => {
    const { root, output, release, config, publicKey } = fixture();
    createUpdaterAssets(root, output, release, config, []);
    const original = JSON.parse(readFileSync(join(output, 'latest.json'), 'utf8'));
    for (const change of [
      { pub_date: 'invalid' },
      {
        platforms: { ...original.platforms, 'darwin-x86_64': original.platforms['darwin-aarch64'] },
      },
    ]) {
      for (const file of ['latest.json', 'public/latest.json'])
        writeFileSync(join(output, file), JSON.stringify({ ...original, ...change }));
      expect(() => verifyUpdaterAssets(output, release, publicKey)).toThrow('feed does not match');
    }
  });

  it.each([
    [archive, 'archive changed'],
    ['SHA256SUMS.txt', 'SHA256SUMS.txt differs'],
    ['latest.json', 'feed does not match'],
    ['public/' + filename, 'Upload asset differs'],
    ['public/RELEASE-NOTES.txt', 'Upload release notes differ'],
    ['public/build-log.txt', 'unexpected files'],
  ])('detects a changed %s before republishing', (changed, message) => {
    const { root, output, release, config } = fixture();
    createUpdaterAssets(root, output, release, config, []);
    const originalManifest = readFileSync(join(output, 'release.json'));
    writeFileSync(join(output, changed), changed === 'latest.json' ? '{}' : 'changed');
    run.mockClear();
    capture.mockClear();
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow(message);
    expect(readFileSync(join(output, 'release.json'))).toEqual(originalManifest);
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
  });

  it('preserves an unrelated file in a pre-existing upload folder and leaves release outputs untouched', () => {
    const { root, output, release, config } = fixture();
    mkdirSync(join(output, 'public'));
    const localNote = join(output, 'public/local-note.txt');
    writeFileSync(localNote, 'For local review only');
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow(
      'unexpected files',
    );
    expect(readFileSync(localNote, 'utf8')).toBe('For local review only');
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
    expect(existsSync(join(output, 'latest.json'))).toBe(false);
  });

  it('rejects renamed release assets and a non-directory publication destination before signing', () => {
    const { root, output, release, config } = fixture();
    expect(() =>
      createUpdaterAssets(root, output, { ...release, filename: 'draft.dmg' }, config, []),
    ).toThrow('Invalid public release filenames');
    const destination = join(output, 'public');
    writeFileSync(destination, 'Local placeholder');
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow(
      'must be a regular directory',
    );
    expect(readFileSync(destination, 'utf8')).toBe('Local placeholder');
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
  });

  it('rejects invalid arguments, download locations and missing signing configuration before preparing any files', () => {
    const { root, output, release, config, keyPath } = fixture();
    for (const args of [['--unknown', 'value'], ['--notes'], ['--notes', 'a', '--notes', 'b']]) {
      expect(() => createUpdaterAssets(root, output, release, config, args)).toThrow(
        'Use yarn distribution updater',
      );
    }
    for (const base of [
      'http://cdn.example.test/',
      'https://cdn.example.test/releases',
      'https://cdn.example.test/?token=test',
    ]) {
      expect(() =>
        createUpdaterAssets(root, output, release, config, ['--base-url', base]),
      ).toThrow('HTTPS download directory');
    }
    expect(() => createUpdaterAssets(root, output, release, {}, [])).toThrow('must be configured');
    rmSync(keyPath);
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow(
      'Restore the original',
    );
    expect(run.mock.calls.length + capture.mock.calls.length).toBe(0);
    expect(existsSync(join(output, 'latest.json'))).toBe(false);
  });

  it.each(['lookup', 'signer'])('keeps a failed %s attempt out of the release feed', (stage) => {
    const { root, output, release, config } = fixture();
    if (stage === 'signer') capture.mockImplementationOnce(() => 'synthetic-authorization');
    capture.mockImplementationOnce(() => {
      throw new Error('simulated failure');
    });
    expect(() => createUpdaterAssets(root, output, release, config, [])).toThrow(
      stage === 'lookup' ? 'Unlock the release Keychain' : 'Updater archive signing failed',
    );
    for (const name of ['latest.json', 'public', 'release.json'])
      expect(existsSync(join(output, name))).toBe(false);
  });

  it('rejects invalid update version/signature and tampered installer during verification', () => {
    const { root, output, release, config, publicKey } = fixture();
    expect(() => updateManifest('bad', endpoint, 'sig', 'notes', '2026-01-01T00:00:00Z')).toThrow(
      'Invalid update version or signature',
    );
    createUpdaterAssets(root, output, release, config, []);
    writeFileSync(join(output, filename), 'tampered dmg');
    expect(() => verifyUpdaterAssets(output, release, publicKey)).toThrow(
      'finalized installer changed',
    );
  });
});
