import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isEntrypoint } from './is-entrypoint.mjs';

const generated = new Set(['yarn.lock', 'src-tauri/Cargo.lock']);

function listSourceFiles(cwd) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  if (existsSync(join(cwd, '.git')))
    return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);

  const indexDirectory = mkdtempSync(join(tmpdir(), 'birdsql-size-check-'));
  try {
    git(['init', '--bare', '--quiet', '--template=', indexDirectory]);
    return git([
      `--git-dir=${indexDirectory}`,
      `--work-tree=${cwd}`,
      'ls-files',
      '-z',
      '--others',
      '--exclude-per-directory=.gitignore',
    ]);
  } finally {
    rmSync(indexDirectory, { recursive: true, force: true });
  }
}

export function findOversizedFiles(cwd = process.cwd()) {
  const oversized = [];
  for (const path of new Set(listSourceFiles(cwd).split('\0'))) {
    const target = join(cwd, path);
    if (!path || generated.has(path) || !lstatSync(target, { throwIfNoEntry: false })?.isFile())
      continue;
    const bytes = readFileSync(target);
    if (bytes.includes(0) || !isUtf8(bytes)) continue;
    const text = bytes.toString('utf8');
    const lines = text.split(/\r\n|\r|\n/).length - Number(text === '' || /[\r\n]$/.test(text));
    if (lines > 1000) oversized.push({ path, lines });
  }
  return oversized.sort((a, b) => b.lines - a.lines);
}

export function runFileSizeCheck(
  cwd = process.cwd(),
  io = { log: console.log, error: console.error },
) {
  const oversized = findOversizedFiles(cwd);
  for (const { path, lines } of oversized) io.error(`${path} has ${lines} lines (limit 1000)`);
  if (oversized.length) return 1;
  io.log('All hand-written text files meet the 1,000-line limit.');
  return 0;
}

if (isEntrypoint(import.meta.url)) process.exitCode = runFileSizeCheck();
