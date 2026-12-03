import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { changedCoverage } from '../../scripts/changed-coverage.mjs';

it('checks only added or modified executable lines and accepts relative and absolute LCOV paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-diff-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  try {
    git('init', '--quiet');
    const file = 'src file.ts';
    writeFileSync(join(root, file), 'keep();\ndeleteMe();\nkeepAgain();\n');
    git('add', file);
    git(
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'user.name=fixture',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '--quiet',
      '-m',
      'Fixture',
    );
    writeFileSync(join(root, file), 'keep();\nkeepAgain();\nnewCall();\n\nmissedCall();\n');
    const report = `SF:${file}\nDA:1,0\nDA:2,0\nDA:3,1\nDA:5,0\nend_of_record\n`;
    for (const lcov of [report, report.replace(file, join(root, file))]) {
      expect(changedCoverage(root, 'HEAD', lcov)).toEqual({
        total: 2,
        covered: 1,
        missing: [file + ':5'],
      });
    }
    expect(() => changedCoverage(root, 'HEAD', '')).toThrow('empty');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps both coverage checks active when invoked through a symlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-coverage-link-'));
  try {
    for (const script of ['changed-coverage', 'coverage-report']) {
      const link = join(root, script + '.mjs');
      symlinkSync(resolve('scripts', script + '.mjs'), link);
      const result = spawnSync(process.execPath, [link], { cwd: root, encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        script === 'changed-coverage' ? 'coverage:changed <base-commit>' : 'coverage-floors.json',
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('allows programmatic imports from standard input without running any commands', () => {
  const modules = ['changed-coverage', 'coverage-report', 'native-coverage', 'version'];
  const input = modules
    .map(
      (name) => 'import ' + JSON.stringify(pathToFileURL(resolve('scripts', name + '.mjs')).href),
    )
    .join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input,
    encoding: 'utf8',
  });
  expect(result.stderr).toBe('');
  expect(result.stdout).toBe('');
  expect(result.status).toBe(0);
});

it('enforces 95% independently for each language once the base has the gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-coverage-base-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = () =>
    git(
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'user.name=fixture',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '--quiet',
      '-m',
      'Fixture',
    );
  const run = (revision: string) =>
    spawnSync(process.execPath, [resolve('scripts/changed-coverage.mjs'), revision], {
      cwd: root,
      encoding: 'utf8',
    });
  const report = (file: string, hits: number[]) =>
    'SF:' +
    file +
    '\n' +
    hits.map((hit, i) => 'DA:' + (i + 1) + ',' + hit).join('\n') +
    '\nend_of_record\n';
  try {
    git('init', '--quiet');
    for (const directory of ['scripts', 'src', 'src-tauri/src', 'coverage/frontend/src'])
      mkdirSync(join(root, directory), { recursive: true });
    const renderer = 'src/example.ts';
    const native = 'src-tauri/src/example.rs';
    for (const path of [renderer, native]) writeFileSync(join(root, path), '');
    git('add', 'src', 'src-tauri');
    commit();
    const initial = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'scripts/changed-coverage.mjs'), 'export {};');
    git('add', 'scripts');
    commit();
    writeFileSync(join(root, renderer), 'work();\n'.repeat(20));
    writeFileSync(join(root, native), 'work();\n');
    const jsReport = join(root, 'coverage/frontend/src/lcov.info');
    const rustReport = join(root, 'coverage/native.lcov');
    writeFileSync(jsReport, report(renderer, [...Array(19).fill(1), 0]));
    writeFileSync(rustReport, report(native, [1]));
    expect(run('HEAD').status).toBe(0);
    writeFileSync(rustReport, report(native, [0]));
    const failing = run('HEAD');
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain(native + ':1');
    expect(failing.stderr).not.toContain(renderer);
    const bootstrap = run(initial);
    expect(bootstrap.status).toBe(0);
    expect(bootstrap.stdout).toContain('establishes the baseline');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('counts only edited lines when a contributor renames a module', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-coverage-move-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  try {
    git('init', '--quiet');
    const file = 'new name.ts';
    const existing = 'work();\n'.repeat(20);
    writeFileSync(join(root, 'old name.ts'), existing);
    git('add', 'old name.ts');
    git(
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'user.name=fixture',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '--quiet',
      '-m',
      'Fixture',
    );
    git('mv', 'old name.ts', file);
    const report = 'SF:' + file + '\nDA:1,0\nDA:21,0\nend_of_record\n';
    expect(changedCoverage(root, 'HEAD', report)).toEqual({ covered: 0, total: 0, missing: [] });
    writeFileSync(join(root, file), existing + 'newCall();\n');
    expect(changedCoverage(root, 'HEAD', report)).toEqual({
      covered: 0,
      total: 1,
      missing: [file + ':21'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
