import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { resolve } from 'node:path';

export function readBuildInfo(root = process.cwd(), { allowSourceArchive = false } = {}) {
  const git = (args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
  if (!existsSync(resolve(root, '.git'))) {
    if (allowSourceArchive) return { version, revision: 'archive', dirty: false, sourceHash: '' };
    throw new Error(
      'Packaging BirdSQL requires a Git checkout to record its exact source revision.',
    );
  }
  const revision = git(['rev-parse', 'HEAD']).trim();
  const dirty = git(['status', '--porcelain', '--untracked-files=normal']).length > 0;
  const files = [
    ...new Set(
      git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
        .split('\0')
        .filter(Boolean),
    ),
  ].sort();
  const hash = createHash('sha256');
  for (const name of files) {
    const path = resolve(root, name);
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code === 'ENOENT') {
        hash.update(`${name}\0deleted\0`);
        continue;
      }
      throw error;
    }
    let mode;
    let bytes;
    if (stat.isFile()) {
      mode = stat.mode & 0o100 ? 0o755 : 0o644;
      bytes = readFileSync(path);
    } else if (stat.isSymbolicLink()) {
      mode = 0o120000;
      bytes = readlinkSync(path, { encoding: 'buffer' });
    } else {
      mode = 0o40000;
      bytes = Buffer.alloc(0);
    }
    hash.update(`${name}\0${mode}\0${bytes.length}\0`).update(bytes);
  }
  return { version, revision, dirty, sourceHash: hash.digest('hex') };
}

export function verifyBuildInfo(app, record) {
  const signed = JSON.parse(
    readFileSync(resolve(app, 'Contents/Resources/BirdSQL-build.json'), 'utf8'),
  );
  if (
    !/^\d+\.\d+\.\d+$/.test(signed.version) ||
    !/^[a-f0-9]{40}$/.test(signed.revision) ||
    signed.dirty !== false ||
    !/^[a-f0-9]{64}$/.test(signed.sourceHash) ||
    ['version', 'revision', 'dirty', 'sourceHash'].some((key) => signed[key] !== record[key])
  )
    throw new Error('The signed application source identity differs from its release record.');
}
