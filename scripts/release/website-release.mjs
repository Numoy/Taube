import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './distribution.mjs';
import { verifyReleaseChecksums } from './updater.mjs';

export function createWebsiteAssets(output, release) {
  const version = release.version;
  if (!/^\d+\.\d+\.\d+$/.test(version) || release.architecture !== 'arm64')
    throw new Error('A finalized Apple Silicon release is required.');
  const installer = `BirdSQL-${version}-macos-arm64.dmg`,
    archive = `BirdSQL-${version}-macos-arm64.app.tar.gz`;
  if (
    release.filename !== installer ||
    release.updateFilename !== archive ||
    !/^[a-f0-9]{64}$/.test(release.sha256) ||
    !/^[a-f0-9]{64}$/.test(release.updateSHA256)
  )
    throw new Error('Invalid public release filenames or checksums.');
  if (
    release.updateEndpoint !== 'https://marvinmaerz.com/downloads/birdsql/latest.json' ||
    release.updateURL !== `https://marvinmaerz.com/downloads/birdsql/${archive}`
  )
    throw new Error(
      'The website bundle requires the configured marvinmaerz.com download directory.',
    );
  const names = [
    installer,
    archive,
    `${archive}.sig`,
    'latest.json',
    'SHA256SUMS.txt',
    'THIRD-PARTY-NOTICES.txt',
  ];
  for (const name of names)
    if (!lstatSync(join(output, name)).isFile())
      throw new Error(`Public asset is not a regular file: ${name}`);
  if (
    sha256(join(output, installer)) !== release.sha256 ||
    sha256(join(output, archive)) !== release.updateSHA256
  )
    throw new Error('Finalized download assets changed.');
  verifyReleaseChecksums(output, release);
  const feed = JSON.parse(readFileSync(join(output, 'latest.json'), 'utf8'));
  if (
    feed.version !== version ||
    feed.platforms?.['darwin-aarch64']?.url !== release.updateURL ||
    typeof feed.notes !== 'string' ||
    Buffer.byteLength(feed.notes) > 16384
  )
    throw new Error('The feed does not match the website release.');
  const website = join(output, 'website');
  const directory = join(website, 'downloads', 'birdsql');
  const folders = new Map([
    [website, ['downloads', '_headers']],
    [join(website, 'downloads'), ['birdsql']],
    [directory, [...names, 'RELEASE-NOTES.txt']],
  ]);
  for (const [path, allowed] of folders) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('Website output must use real directories.');
    if (stat && readdirSync(path).some((name) => !allowed.includes(name)))
      throw new Error(
        'Website output contains unexpected files. Move them out, including any legacy index.html, before preparing public assets.',
      );
  }
  const headers = join(website, '_headers');
  for (const path of [
    headers,
    ...[...names, 'RELEASE-NOTES.txt'].map((name) => join(directory, name)),
  ]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile())
      throw new Error('Website output cannot replace a link or directory.');
  }
  for (const path of folders.keys())
    if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path);
  for (const name of names) copyFileSync(join(output, name), join(directory, name));
  writeFileSync(join(directory, 'RELEASE-NOTES.txt'), `${feed.notes}\n`);
  writeFileSync(
    headers,
    '/downloads/birdsql/latest.json\n  Content-Type: application/json\n  Cache-Control: no-cache\n/downloads/birdsql/BirdSQL-*\n  Cache-Control: public, max-age=31536000, immutable\n',
  );
  return website;
}
