import appdmg from 'appdmg';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { run, sha256 } from './distribution.mjs';

const layoutFiles = {
  dsStoreSHA256: '.DS_Store',
  backgroundSHA256: '.background/background.tiff',
  volumeIconSHA256: '.VolumeIcon.icns',
};

export function installerSpecification(root, app) {
  return {
    title: 'BirdSQL',
    icon: resolve(root, 'src-tauri/icons/icon.icns'),
    background: resolve(root, 'branding/installer/background.png'),
    'icon-size': 104,
    window: { position: { x: 200, y: 160 }, size: { width: 720, height: 480 } },
    format: 'UDZO',
    filesystem: 'HFS+',
    contents: [
      { x: 210, y: 250, type: 'file', path: resolve(app), name: 'BirdSQL.app' },
      { x: 510, y: 250, type: 'link', path: '/Applications', name: 'Applications' },
    ],
  };
}

function bundleHash(app) {
  const hash = createHash('sha256');
  function visit(directory) {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name),
        stat = lstatSync(path);
      hash.update(`${relative(app, path)}\0${stat.mode & 0o777}\0`);
      if (stat.isSymbolicLink()) hash.update(`link\0${readlinkSync(path)}\0`);
      else if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) hash.update(`${stat.size}\0`).update(readFileSync(path));
      else throw new Error('The installer app contains an unsupported file type.');
    }
  }
  visit(app);
  return hash.digest('hex');
}

function inspectLayout(mountpoint) {
  const visible = readdirSync(mountpoint)
    .filter((name) => !name.startsWith('.'))
    .sort();
  if (
    JSON.stringify(visible) !== JSON.stringify(['Applications', 'BirdSQL.app']) ||
    readlinkSync(join(mountpoint, 'Applications')) !== '/Applications'
  )
    throw new Error('The installer must contain only BirdSQL and the Applications shortcut.');
  const record = { version: 1 };
  for (const [key, file] of Object.entries(layoutFiles)) {
    const path = join(mountpoint, file);
    if (!lstatSync(path).isFile())
      throw new Error('The installer layout asset is missing or is not a regular file.');
    record[key] = sha256(path);
  }
  if (readFileSync(join(mountpoint, '.DS_Store')).toString('ascii', 4, 8) !== 'Bud1')
    throw new Error('The installer Finder layout is invalid.');
  return record;
}

export function verifyInstallerLayout(mountpoint, record) {
  if (
    record?.version !== 1 ||
    Object.keys(layoutFiles).some((key) => !/^[a-f0-9]{64}$/.test(record[key] ?? ''))
  )
    throw new Error('The installer layout record is invalid.');
  const actual = inspectLayout(mountpoint);
  if (Object.keys(layoutFiles).some((key) => record[key] !== actual[key]))
    throw new Error('The installer artwork or Finder layout differs from its release record.');
}

function cleanInstallerAttempt(staged, attempt) {
  rmSync(staged, { force: true });
  try {
    rmdirSync(attempt);
  } catch (error) {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
  }
}

export async function publishInstaller(target, prepare) {
  target = resolve(target);
  if (!target.endsWith('.dmg'))
    throw new Error('Set a DMG destination before publishing an installer.');
  try {
    lstatSync(target);
    throw new Error(
      'The installer already exists. Use a new destination or a new release version.',
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  mkdirSync(dirname(target), { recursive: true });
  const attempt = mkdtempSync(join(dirname(target), '.installer-release-'));
  const staged = join(attempt, basename(target));
  try {
    const result = await prepare(staged);
    if (!lstatSync(staged).isFile())
      throw new Error('The finalized installer is not a regular disk image.');
    linkSync(staged, target);
    return result;
  } finally {
    cleanInstallerAttempt(staged, attempt);
  }
}

export async function createBrandedDmg(root, app, target, options) {
  root = resolve(root);
  app = resolve(app);
  target = resolve(target);
  if (process.platform !== 'darwin') throw new Error('BirdSQL installer creation requires macOS.');
  if (
    !/^\d+\.\d+\.\d+$/.test(options?.version ?? '') ||
    !/^\d+\.\d+(?:\.\d+)?$/.test(options?.minimumMacOS ?? '')
  )
    throw new Error(
      'Set a valid BirdSQL version and minimum macOS version before creating an installer.',
    );
  if (
    basename(app) !== 'BirdSQL.app' ||
    !lstatSync(app).isDirectory() ||
    !target.endsWith('.dmg') ||
    target.startsWith(app + '/')
  )
    throw new Error('Set an existing BirdSQL.app and a separate DMG destination.');
  try {
    lstatSync(target);
    throw new Error(
      'The installer already exists. Use a new destination or a new release version.',
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const [name, width, height] of [
    ['background.png', 720, 480],
    ['background@2x.png', 1440, 960],
  ]) {
    const bytes = readFileSync(join(root, 'branding/installer', name));
    if (
      bytes.length < 24 ||
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.readUInt32BE(16) !== width ||
      bytes.readUInt32BE(20) !== height
    )
      throw new Error('The installer background dimensions do not match its Finder layout.');
  }
  const original = bundleHash(app);
  mkdirSync(dirname(target), { recursive: true });
  const staging = mkdtempSync(join(dirname(target), '.installer-build-'));
  const stagedApp = join(staging, 'BirdSQL.app'),
    stagedDmg = join(staging, 'BirdSQL.dmg'),
    mountpoint = join(staging, 'mounted');
  let mounted = false;
  try {
    mkdirSync(join(staging, 'branding/installer'), { recursive: true });
    mkdirSync(join(staging, 'src-tauri/icons'), { recursive: true });
    for (const name of ['background.png', 'background@2x.png'])
      copyFileSync(
        join(root, 'branding/installer', name),
        join(staging, 'branding/installer', name),
      );
    copyFileSync(
      join(root, 'src-tauri/icons/icon.icns'),
      join(staging, 'src-tauri/icons/icon.icns'),
    );
    run('/usr/bin/ditto', [app, stagedApp]);
    if (bundleHash(stagedApp) !== original)
      throw new Error('The installer staging copy differs from the signed application.');
    await new Promise((complete, reject) => {
      appdmg({
        basepath: staging,
        specification: installerSpecification(staging, stagedApp),
        target: stagedDmg,
      })
        .once('finish', complete)
        .once('error', reject);
    });
    mkdirSync(mountpoint);
    run('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mountpoint,
      stagedDmg,
    ]);
    mounted = true;
    const record = inspectLayout(mountpoint);
    if (bundleHash(join(mountpoint, 'BirdSQL.app')) !== original)
      throw new Error('The mounted installer differs from the signed application.');
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(mountpoint, 'BirdSQL.app')]);
    run('/usr/bin/hdiutil', ['detach', mountpoint]);
    mounted = false;
    if (bundleHash(app) !== original)
      throw new Error('The source application changed while creating the installer.');
    linkSync(stagedDmg, target);
    return record;
  } finally {
    try {
      if (mounted) {
        run('/usr/bin/hdiutil', ['detach', mountpoint]);
        mounted = false;
      }
    } finally {
      if (!mounted) rmSync(staging, { recursive: true, force: true });
    }
  }
}
