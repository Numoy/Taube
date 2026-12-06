import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { capture, run, sha256 } from './distribution.mjs';

export function verifyUpdaterSignature(bytes, signature, publicKey, version) {
  const publicLines = Buffer.from(publicKey, 'base64').toString('utf8').trim().split(/\r?\n/);
  const lines = Buffer.from(signature, 'base64').toString('utf8').trim().split(/\r?\n/);
  const key = Buffer.from(publicLines[1] || '', 'base64');
  const primary = Buffer.from(lines[1] || '', 'base64');
  const global = Buffer.from(lines[3] || '', 'base64');
  if (
    key.length !== 42 ||
    key.subarray(0, 2).toString() !== 'Ed' ||
    primary.length !== 74 ||
    primary.subarray(0, 2).toString() !== 'ED' ||
    !key.subarray(2, 10).equals(primary.subarray(2, 10)) ||
    global.length !== 64 ||
    !lines[2]?.startsWith('trusted comment: ')
  )
    throw new Error('Invalid updater signature or signing key.');
  const comment = lines[2].slice(17);
  const ed25519 = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]),
    format: 'der',
    type: 'spki',
  });
  if (
    !verify(null, createHash('blake2b512').update(bytes).digest(), ed25519, primary.subarray(10)) ||
    !verify(null, Buffer.concat([primary.subarray(10), Buffer.from(comment)]), ed25519, global)
  )
    throw new Error('Updater archive or trusted comment signature verification failed.');
  const versions = comment
    .split('\t')
    .filter((field) => field.startsWith('version:'))
    .map((field) => field.slice(8));
  if (versions.length !== 1 || versions[0].replace(/^v/, '') !== version.replace(/^v/, ''))
    throw new Error('The updater signature is not bound to the expected application version.');
}

function validateReleaseNotes(notes) {
  if (typeof notes !== 'string' || Buffer.byteLength(notes) > 16_384)
    throw new Error('Release notes must be text of at most 16 KiB.');
}

export function updateManifest(version, url, signature, notes, date) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash)
    throw new Error('Updater downloads require a public HTTPS address.');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !signature.trim())
    throw new Error('Invalid update version or signature.');
  validateReleaseNotes(notes);
  return {
    version,
    notes,
    pub_date: date,
    platforms: { 'darwin-aarch64': { url: parsed.href, signature: signature.trim() } },
  };
}

function releaseChecksums(output, release) {
  const signature = release.updateFilename + '.sig';
  return (
    [
      `${release.sha256}  ${release.filename}`,
      `${release.updateSHA256}  ${release.updateFilename}`,
      `${sha256(join(output, signature))}  ${signature}`,
    ].join('\n') + '\n'
  );
}

export function verifyReleaseChecksums(output, release) {
  if (readFileSync(join(output, 'SHA256SUMS.txt'), 'utf8') !== releaseChecksums(output, release)) {
    throw new Error('SHA256SUMS.txt differs from the finalized download assets.');
  }
}

function uploadFiles(release, archive) {
  if (
    !/^\d+\.\d+\.\d+$/.test(release.version) ||
    release.filename !== `BirdSQL-${release.version}-macos-arm64.dmg` ||
    archive !== `BirdSQL-${release.version}-macos-arm64.app.tar.gz`
  ) {
    throw new Error('Invalid public release filenames.');
  }
  return [
    release.filename,
    archive,
    archive + '.sig',
    'latest.json',
    'SHA256SUMS.txt',
    'THIRD-PARTY-NOTICES.txt',
  ];
}

function checkUploadDirectory(directory, files) {
  const entry = lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory()) throw new Error('The upload destination must be a regular directory.');
  const allowed = new Set([...files, 'RELEASE-NOTES.txt']);
  if (
    readdirSync(directory, { withFileTypes: true }).some(
      (file) => !allowed.has(file.name) || !file.isFile(),
    )
  ) {
    throw new Error(
      'The upload directory contains unexpected files. Move them before preparing the release.',
    );
  }
  return true;
}

export function verifyUpdaterAssets(output, release, publicKey) {
  const files = uploadFiles(release, release.updateFilename);
  const archive = join(output, release.updateFilename);
  const signature = readFileSync(archive + '.sig', 'utf8').trim();
  if (sha256(join(output, release.filename)) !== release.sha256)
    throw new Error('The finalized installer changed.');
  if (sha256(archive) !== release.updateSHA256)
    throw new Error('The finalized updater archive changed.');
  verifyUpdaterSignature(readFileSync(archive), signature, publicKey, release.version);
  verifyReleaseChecksums(output, release);
  const manifest = JSON.parse(readFileSync(join(output, 'latest.json'), 'utf8'));
  const expected = updateManifest(
    release.version,
    release.updateURL,
    signature,
    manifest.notes ?? '',
    release.notarizedAt,
  );
  if (!isDeepStrictEqual(manifest, expected))
    throw new Error('The update feed does not match its signed release.');
  const directory = join(output, 'public');
  if (checkUploadDirectory(directory, files)) {
    for (const name of files) {
      if (sha256(join(directory, name)) !== sha256(join(output, name)))
        throw new Error(`Upload asset differs from the finalized release: ${name}`);
    }
    if (readFileSync(join(directory, 'RELEASE-NOTES.txt'), 'utf8') !== manifest.notes + '\n')
      throw new Error('Upload release notes differ from the update feed.');
  }
  return manifest;
}

export function createUpdaterAssets(root, output, release, tauri, args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (
      !['--base-url', '--notes'].includes(args[index]) ||
      !args[index + 1] ||
      options[args[index]]
    )
      throw new Error(
        'Use yarn distribution updater [--base-url HTTPS_DIRECTORY] [--notes RELEASE_NOTES_FILE].',
      );
    options[args[index]] = args[index + 1];
  }
  const endpoint = tauri.plugins?.updater?.endpoints?.[0];
  const publicKey = readFileSync(resolve(root, 'src-tauri/updater-public-key.txt'), 'utf8').trim();
  if (
    !endpoint ||
    tauri.plugins.updater.pubkey !== publicKey ||
    !tauri.plugins.updater.requireSignedVersion
  )
    throw new Error(
      'The updater public key, endpoint and signed-version policy must be configured before building.',
    );
  const base = options['--base-url']
    ? new URL(options['--base-url'], endpoint)
    : new URL('.', release.updateURL ?? endpoint);
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith('/')
  )
    throw new Error('Use a public HTTPS download directory ending in /.');
  const filename = `BirdSQL-${release.version}-macos-arm64.app.tar.gz`;
  const archive = join(output, filename);
  const directory = join(output, 'public');
  const files = uploadFiles(release, filename);
  checkUploadDirectory(directory, files);
  const previous = release.updateFilename
    ? verifyUpdaterAssets(output, release, publicKey)
    : undefined;
  const versionNotes = join(root, 'docs/releases', release.version + '.txt');
  const notes = options['--notes']
    ? readFileSync(resolve(root, options['--notes']), 'utf8')
    : (previous?.notes ??
      (existsSync(versionNotes)
        ? readFileSync(versionNotes, 'utf8')
        : `BirdSQL ${release.version}`));
  validateReleaseNotes(notes);
  if (!previous) {
    if (sha256(join(output, release.filename)) !== release.sha256)
      throw new Error('The finalized installer changed.');
    const pin = JSON.parse(readFileSync(resolve(root, '.birdsql-updater.json'), 'utf8'));
    if (
      pin.publicKey !== publicKey ||
      !existsSync(pin.privateKey) ||
      pin.service !== 'local.fieldwork.postgres.build.updater-signing' ||
      pin.account !== 'stable'
    )
      throw new Error('Restore the original private updater signing key and Keychain password.');
    run('/usr/bin/tar', ['--format', 'ustar', '-czf', archive, '-C', output, 'BirdSQL.app'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    let password;
    try {
      password = capture('/usr/bin/security', [
        'find-generic-password',
        '-s',
        pin.service,
        '-a',
        pin.account,
        '-w',
      ]).trim();
    } catch {
      throw new Error('Unlock the release Keychain and restore the updater signing password.');
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('TAURI_SIGNING_PRIVATE_KEY')),
    );
    try {
      capture(
        process.execPath,
        [
          resolve(root, 'node_modules/@tauri-apps/cli/tauri.js'),
          'signer',
          'sign',
          '-f',
          pin.privateKey,
          '--app-version',
          release.version,
          archive,
        ],
        { env: { ...env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password } },
      );
    } catch {
      throw new Error(
        'Updater archive signing failed. Check the original key and its Keychain password.',
      );
    }
    verifyUpdaterSignature(
      readFileSync(archive),
      readFileSync(archive + '.sig', 'utf8').trim(),
      publicKey,
      release.version,
    );
  }
  const signature = readFileSync(archive + '.sig', 'utf8').trim();
  const url = new URL(filename, base).href;
  const manifest = updateManifest(release.version, url, signature, notes, release.notarizedAt);
  writeFileSync(join(output, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
  release.updateFilename = filename;
  release.updateSHA256 = sha256(archive);
  release.updateURL = url;
  release.updateEndpoint = endpoint;
  writeFileSync(join(output, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  writeFileSync(join(output, 'SHA256SUMS.txt'), releaseChecksums(output, release));
  writeFileSync(
    join(output, 'UPDATE-HOSTING.txt'),
    `BirdSQL ${release.version} update hosting\n\nNo files have been uploaded.\n\nServe latest.json at:\n${endpoint}\nUse application/json and Cache-Control: no-cache.\n\nServe ${filename} at:\n${url}\nKeep this versioned file immutable and publicly readable over HTTPS.\n\nThe .sig signature is embedded in latest.json; keep a copy beside the archive.\nUpload the archive before publishing latest.json.\n\nUsers of 0.1.0 must install 0.1.1 or later manually once to obtain the updater.\nNever upload .birdsql-updater.json, the private signing key, Keychain password, helper cache or local verification logs.\n`,
  );
  mkdirSync(directory, { recursive: true });
  for (const name of files) copyFileSync(join(output, name), join(directory, name));
  writeFileSync(join(directory, 'RELEASE-NOTES.txt'), notes + '\n');
  verifyUpdaterAssets(output, release, publicKey);
}
