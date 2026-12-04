import { isEntrypoint } from './is-entrypoint.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

function coveredLines(root, report) {
  const files = new Map();
  let hits;
  for (const line of report.split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      const file = relative(root, resolve(root, line.slice(3)));
      hits = files.get(file) ?? new Map();
      files.set(file, hits);
    } else if (line.startsWith('DA:') && hits) {
      const [number, count] = line.slice(3).split(',').map(Number);
      hits.set(number, (hits.get(number) ?? false) || count > 0);
    } else if (line === 'end_of_record') hits = undefined;
  }
  if (!files.size) throw new Error('The line coverage report is empty.');
  return files;
}

export function changedCoverage(root, base, report) {
  const git = (args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const revision = git(['rev-parse', '--verify', '--end-of-options', base + '^{commit}']).trim();
  const files = coveredLines(root, report);
  const changes = git([
    'diff',
    '--find-renames',
    '--diff-filter=AMRT',
    '--name-status',
    '-z',
    revision,
    '--',
  ]).split('\0');
  const missing = [];
  let total = 0;
  for (let index = 0; index < changes.length - 1;) {
    const status = changes[index++];
    const original = changes[index++];
    const renamed = status.startsWith('R');
    const file = renamed ? changes[index++] : original;
    const hits = files.get(file);
    if (!hits) continue;
    const basePath = renamed ? revision + ':' + original : revision;
    const diff = git([
      'diff',
      '--no-ext-diff',
      '--no-color',
      '--no-renames',
      '--unified=0',
      basePath,
      '--',
      file,
    ]);
    for (const hunk of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(hunk[1]);
      const end = start + Number(hunk[2] ?? 1);
      for (let line = start; line < end; line++) {
        if (!hits.has(line)) continue;
        total++;
        if (!hits.get(line)) missing.push(`${file}:${line}`);
      }
    }
  }
  return { total, covered: total - missing.length, missing };
}

if (isEntrypoint(import.meta.url)) {
  const root = process.cwd();
  const reference = process.argv[2];
  if (!reference || process.argv.length !== 3)
    throw new Error('Use yarn coverage:changed <base-commit>.');
  const base = execFileSync(
    'git',
    ['rev-parse', '--verify', '--end-of-options', reference + '^{commit}'],
    { encoding: 'utf8' },
  ).trim();
  const established =
    spawnSync('git', ['cat-file', '-e', base + ':scripts/changed-coverage.mjs']).status === 0;
  for (const [area, path] of [
    ['Renderer', 'frontend/src/lcov.info'],
    ['Scripts', 'frontend/scripts/lcov.info'],
    ['Rust', 'native.lcov'],
  ]) {
    const fullPath = join(root, 'coverage', path);
    if (area === 'Scripts' && !existsSync(fullPath)) continue;
    const report = readFileSync(fullPath, 'utf8');
    const { total, covered, missing } = changedCoverage(root, base, report);
    if (!total) {
      console.log(`${area}: no changed executable lines.`);
      continue;
    }
    console.log(
      `${area}: ${covered}/${total} changed executable lines covered (${((covered * 100) / total).toFixed(2)}%).`,
    );
    if (covered * 100 >= total * 95) continue;
    console.error(`Below 95%. Uncovered locations: ${missing.slice(0, 20).join(', ')}`);
    if (established) process.exitCode = 1;
    else
      console.log(
        'The base revision predates coverage enforcement. This first report establishes the baseline.',
      );
  }
}
