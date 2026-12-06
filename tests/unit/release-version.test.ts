import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkVersions, setVersion } from '../../scripts/version.mjs';
import { readBuildInfo, verifyBuildInfo } from '../../scripts/build-info.mjs';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-version-'));
  roots.push(root);
  mkdirSync(join(root, 'src-tauri'));
  mkdirSync(join(root, 'docs/releases'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"name":"birdsql","version":"0.1.14"}');
  writeFileSync(
    join(root, 'src-tauri/tauri.conf.json'),
    '{"identifier":"local.fieldwork.postgres","version":"0.1.14"}',
  );
  writeFileSync(
    join(root, 'src-tauri/Cargo.toml'),
    '[package]\nname = "fieldwork"\nversion = "0.1.14"\n',
  );
  writeFileSync(
    join(root, 'src-tauri/Cargo.lock'),
    '[[package]]\nname = "fieldwork"\nversion = "0.1.14"\n\n[[package]]\nname = "other"\nversion = "0.1.14"\n',
  );
  writeFileSync(join(root, 'docs/releases/0.1.14.txt'), 'Historical release');
  return root;
}
function commitFixture(root: string) {
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git(['init']);
  git(['add', '.']);
  git([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'Fixture',
  ]);
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('release identity', () => {
  it('updates only the application versions together and rejects reused releases', () => {
    const root = fixture();
    expect(setVersion('0.1.15', root)).toBe('0.1.15');
    expect(checkVersions(root)).toBe('0.1.15');
    expect(readFileSync(join(root, 'src-tauri/Cargo.lock'), 'utf8')).toContain(
      'name = "other"\nversion = "0.1.14"',
    );
    expect(
      JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8')).identifier,
    ).toBe('local.fieldwork.postgres');
    expect(() => setVersion('0.1.14', root)).toThrow('cannot be reused');
    writeFileSync(join(root, 'docs/releases/0.1.20.txt'), 'Other Mac release');
    expect(() => setVersion('0.1.19', root)).toThrow('cannot be reused');
  });
  it('refuses inconsistent manifests before writing', () => {
    const root = fixture();
    writeFileSync(
      join(root, 'src-tauri/Cargo.toml'),
      '[package]\nname = "fieldwork"\nversion = "0.1.13"\n',
    );
    expect(() => setVersion('0.1.15', root)).toThrow('versions differ');
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).toBe('0.1.14');
  });
  it('rejects leading-zero versions in both check and set', () => {
    const root = fixture();
    expect(() => setVersion('01.2.3', root)).toThrow('numeric major.minor.patch');
    for (const file of ['package.json', 'src-tauri/tauri.conf.json']) {
      writeFileSync(join(root, file), '{"name":"birdsql","version":"01.2.3"}');
    }
    writeFileSync(
      join(root, 'src-tauri/Cargo.toml'),
      '[package]\nname = "fieldwork"\nversion = "01.2.3"\n',
    );
    writeFileSync(
      join(root, 'src-tauri/Cargo.lock'),
      '[[package]]\nname = "fieldwork"\nversion = "01.2.3"\n',
    );
    expect(() => checkVersions(root)).toThrow('versions differ');
  });
  it('identifies development source archives and requires a Git checkout for packaging', () => {
    const root = fixture();
    expect(readBuildInfo(root, { allowSourceArchive: true })).toEqual({
      version: '0.1.14',
      revision: 'archive',
      dirty: false,
      sourceHash: '',
    });
    expect(() => readBuildInfo(root)).toThrow('requires a Git checkout');
  });
  it('records exact source revisions and changes without including ignored files', () => {
    const root = fixture();
    writeFileSync(join(root, '.gitignore'), 'private.key\n');
    commitFixture(root);
    const before = readBuildInfo(root);
    expect(before.dirty).toBe(false);
    writeFileSync(join(root, 'private.key'), 'Synthetic ignored content');
    expect(readBuildInfo(root)).toEqual(before);
    writeFileSync(join(root, 'feature.txt'), 'Changed content');
    const after = readBuildInfo(root);
    expect(after.revision).toBe(before.revision);
    expect(after.dirty).toBe(true);
    expect(after.sourceHash).not.toBe(before.sourceHash);
    writeFileSync(join(root, ' leading file.txt'), 'Preserved path');
    const spaced = readBuildInfo(root).sourceHash;
    expect(spaced).not.toBe(after.sourceHash);
    writeFileSync(join(root, ' leading file.txt'), 'Changed content at preserved path');
    expect(readBuildInfo(root).sourceHash).not.toBe(spaced);
  });
  it('hashes Git file types and executability consistently across checkout permissions', () => {
    const root = fixture();
    const path = join(root, 'source');
    writeFileSync(path, 'package.json');
    chmodSync(path, 0o644);
    commitFixture(root);
    const ordinary = readBuildInfo(root);
    chmodSync(path, 0o600);
    expect(readBuildInfo(root)).toEqual(ordinary);

    chmodSync(path, 0o700);
    const executable = readBuildInfo(root).sourceHash;
    expect(executable).not.toBe(ordinary.sourceHash);
    chmodSync(path, 0o755);
    expect(readBuildInfo(root).sourceHash).toBe(executable);

    unlinkSync(path);
    symlinkSync('package.json', path);
    const link = readBuildInfo(root).sourceHash;
    expect(link).not.toBe(ordinary.sourceHash);
    expect(link).not.toBe(executable);
  });
  it('rejects a release record attributed to another source revision', () => {
    const root = fixture();
    const resources = join(root, 'Contents/Resources');
    mkdirSync(resources, { recursive: true });
    const record = {
      version: '0.1.15',
      revision: 'a'.repeat(40),
      dirty: false,
      sourceHash: 'b'.repeat(64),
    };
    writeFileSync(join(resources, 'BirdSQL-build.json'), JSON.stringify(record));
    expect(() => verifyBuildInfo(root, record)).not.toThrow();
    expect(() => verifyBuildInfo(root, { ...record, revision: 'c'.repeat(40) })).toThrow(
      'source identity',
    );
    expect(() => verifyBuildInfo(root, { ...record, sourceHash: 'd'.repeat(64) })).toThrow(
      'source identity',
    );
    expect(() => verifyBuildInfo(root, { ...record, dirty: true })).toThrow('source identity');
  });
});
