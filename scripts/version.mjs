import { isEntrypoint } from './is-entrypoint.mjs';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const read = (root, name) => readFileSync(resolve(root, name), 'utf8');
export function checkVersions(root = process.cwd()) {
  const version = JSON.parse(read(root, 'package.json')).version;
  const native = JSON.parse(read(root, 'src-tauri/tauri.conf.json')).version;
  const cargo = /\[package\][\s\S]*?\nversion = "([^"]+)"/.exec(
    read(root, 'src-tauri/Cargo.toml'),
  )?.[1];
  const lock = /\[\[package\]\]\nname = "fieldwork"\nversion = "([^"]+)"/.exec(
    read(root, 'src-tauri/Cargo.lock'),
  )?.[1];
  if (!semverPattern.test(version) || [native, cargo, lock].some((value) => value !== version))
    throw new Error(
      'Application versions differ. Use yarn version:set <version> to update all four manifests.',
    );
  return version;
}

export function setVersion(version, root = process.cwd()) {
  if (!semverPattern.test(version)) throw new Error('Use a numeric major.minor.patch version.');
  const current = checkVersions(root);
  const compare = (a, b) => {
    const left = a.split('.').map(Number),
      right = b.split('.').map(Number);
    for (let at = 0; at < 3; at++) if (left[at] !== right[at]) return left[at] - right[at];
    return 0;
  };
  const notes = resolve(root, 'docs/releases');
  const recorded = existsSync(notes)
    ? readdirSync(notes)
        .filter((name) => /^\d+\.\d+\.\d+\.txt$/.test(name))
        .map((name) => name.slice(0, -4))
    : [];
  if ([current, ...recorded].some((value) => compare(version, value) <= 0))
    throw new Error(
      'Choose a new version above every recorded release; released versions cannot be reused.',
    );
  const files = ['package.json', 'src-tauri/tauri.conf.json'].map((name) => ({
    name,
    value: JSON.stringify({ ...JSON.parse(read(root, name)), version }, null, 2) + '\n',
  }));
  files.push({
    name: 'src-tauri/Cargo.toml',
    value: read(root, 'src-tauri/Cargo.toml').replace(
      /(\[package\][\s\S]*?\nversion = ")[^"]+(")/,
      `$1${version}$2`,
    ),
  });
  files.push({
    name: 'src-tauri/Cargo.lock',
    value: read(root, 'src-tauri/Cargo.lock').replace(
      /(\[\[package\]\]\nname = "fieldwork"\nversion = ")[^"]+(")/,
      `$1${version}$2`,
    ),
  });
  for (const file of files) writeFileSync(resolve(root, file.name), file.value);
  return checkVersions(root);
}

if (isEntrypoint(import.meta.url)) {
  try {
    const [mode = 'check', version, ...extra] = process.argv.slice(2);
    if (
      extra.length ||
      (mode === 'check' && version) ||
      !['check', 'set'].includes(mode) ||
      (mode === 'set' && !version)
    )
      throw new Error('Usage: node scripts/version.mjs check | set <version>');
    console.log(mode === 'set' ? setVersion(version) : checkVersions());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
