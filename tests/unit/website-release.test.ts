import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createWebsiteAssets,
  type WebsiteRelease,
} from '../../scripts/release/website-release.mjs';
const roots: string[] = [];
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-website-'));
  roots.push(root);
  const release: WebsiteRelease = {
    version: '0.2.0',
    architecture: 'arm64',
    filename: 'BirdSQL-0.2.0-macos-arm64.dmg',
    updateFilename: 'BirdSQL-0.2.0-macos-arm64.app.tar.gz',
    sha256: hash('installer'),
    updateSHA256: hash('archive'),
    updateURL: 'https://marvinmaerz.com/downloads/birdsql/BirdSQL-0.2.0-macos-arm64.app.tar.gz',
    updateEndpoint: 'https://marvinmaerz.com/downloads/birdsql/latest.json',
    minimumMacOS: '12.0',
  };
  const checksums =
    [
      `${release.sha256}  ${release.filename}`,
      `${release.updateSHA256}  ${release.updateFilename}`,
      `${hash('signature')}  ${release.updateFilename}.sig`,
    ].join('\n') + '\n';
  const files = {
    [release.filename]: 'installer',
    [release.updateFilename]: 'archive',
    [release.updateFilename + '.sig']: 'signature',
    'latest.json': JSON.stringify({
      version: release.version,
      notes: '<script>alert("secret")</script>',
      platforms: { 'darwin-aarch64': { url: release.updateURL } },
    }),
    'SHA256SUMS.txt': checksums,
    'THIRD-PARTY-NOTICES.txt': 'Notices',
    '.private-key': 'do not copy',
    'release.json': 'private build metadata',
  };
  for (const [name, value] of Object.entries(files)) writeFileSync(join(root, name), value);
  return { root, release };
}
describe('public website bundle', () => {
  it('copies only unchanged public assets and prepares a repeatable overlay without a separate page', () => {
    const { root, release } = fixture();
    const website = createWebsiteAssets(root, release);
    expect(createWebsiteAssets(root, release)).toBe(website);
    const directory = join(website, 'downloads/birdsql');
    const assets = [
      release.filename,
      release.updateFilename,
      release.updateFilename + '.sig',
      'latest.json',
      'SHA256SUMS.txt',
      'THIRD-PARTY-NOTICES.txt',
    ];
    expect(readdirSync(directory).sort()).toEqual([...assets, 'RELEASE-NOTES.txt'].sort());
    for (const name of assets)
      expect(readFileSync(join(directory, name))).toEqual(readFileSync(join(root, name)));
    expect(readFileSync(join(directory, 'RELEASE-NOTES.txt'), 'utf8')).toBe(
      '<script>alert("secret")</script>\n',
    );
    expect(readFileSync(join(website, '_headers'), 'utf8')).toContain('Cache-Control: no-cache');
  });
  it('refuses renamed, corrupt, mismatched or off-site release inputs before creating website output', () => {
    const { root, release } = fixture();
    for (const change of [
      { filename: '../private' },
      { updateURL: 'https://other.example/archive' },
      { version: '0.2.1' },
      { sha256: 'a'.repeat(64) },
      { architecture: 'x64' },
    ])
      expect(() => createWebsiteAssets(root, { ...release, ...change })).toThrow();
    expect(existsSync(join(root, 'website'))).toBe(false);

    writeFileSync(join(root, 'latest.json'), JSON.stringify({ version: '9.9.9', notes: '' }));
    expect(() => createWebsiteAssets(root, release)).toThrow('does not match the website release');

    rmSync(join(root, release.filename));
    symlinkSync(join(root, release.updateFilename), join(root, release.filename));
    expect(() => createWebsiteAssets(root, release)).toThrow('not a regular file');
  });
  it('rejects a stale published checksum before writing the website bundle', () => {
    const { root, release } = fixture();
    const path = join(root, 'SHA256SUMS.txt');
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(hash('signature'), hash('previous signature')),
    );
    expect(() => createWebsiteAssets(root, release)).toThrow('SHA256SUMS.txt');
    expect(existsSync(join(root, 'website'))).toBe(false);
  });
  it('does not follow a symbolic destination into another directory', () => {
    const { root, release } = fixture();
    const other = mkdtempSync(join(tmpdir(), 'birdsql-website-outside-'));
    roots.push(other);
    symlinkSync(other, join(root, 'website'));
    expect(() => createWebsiteAssets(root, release)).toThrow('real directories');
    expect(readdirSync(other)).toEqual([]);
  });
  it('rejects dangling output links before copying assets or writing generated notes', () => {
    for (const name of [
      '_headers',
      'downloads/birdsql/RELEASE-NOTES.txt',
      'downloads/birdsql/BirdSQL-0.2.0-macos-arm64.dmg',
    ]) {
      const { root, release } = fixture();
      const website = createWebsiteAssets(root, release);
      const outside = join(root, 'outside-output');
      rmSync(join(website, name));
      symlinkSync(outside, join(website, name));
      expect(() => createWebsiteAssets(root, release)).toThrow('cannot replace a link');
      expect(existsSync(outside)).toBe(false);
    }
  });
  it('rejects a legacy standalone page with cleanup guidance instead of retaining it in the overlay', () => {
    const { root, release } = fixture();
    const website = createWebsiteAssets(root, release);
    const page = join(website, 'downloads/birdsql/index.html');
    writeFileSync(page, '<h1>Old download page</h1>');
    expect(() => createWebsiteAssets(root, release)).toThrow(
      'Move them out, including any legacy index.html',
    );
    expect(readFileSync(page, 'utf8')).toBe('<h1>Old download page</h1>');
  });
  it('refuses to preserve unexpected files in a public upload tree', () => {
    for (const directory of ['', 'downloads', 'downloads/birdsql']) {
      const { root, release } = fixture();
      const website = createWebsiteAssets(root, release);
      const privateFile = join(website, directory, '.private-key');
      writeFileSync(privateFile, 'synthetic private data');
      expect(() => createWebsiteAssets(root, release)).toThrow('unexpected files');
      expect(readFileSync(privateFile, 'utf8')).toBe('synthetic private data');
    }
  });
});
