import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const generated = new Set(['yarn.lock', 'src-tauri/Cargo.lock']);

function listSourceFiles() {
  const git = (args) => execFileSync('git', args, { encoding: 'utf8' });
  if (existsSync('.git'))
    return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);

  const indexDirectory = mkdtempSync(join(tmpdir(), 'birdsql-size-check-'));
  try {
    git(['init', '--bare', '--quiet', '--template=', indexDirectory]);
    return git([
      `--git-dir=${indexDirectory}`,
      `--work-tree=${process.cwd()}`,
      'ls-files',
      '-z',
      '--others',
      '--exclude-per-directory=.gitignore',
    ]);
  } finally {
    rmSync(indexDirectory, { recursive: true, force: true });
  }
}

const oversized = [];
for (const path of new Set(listSourceFiles().split('\0'))) {
  if (!path || generated.has(path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile())
    continue;
  const bytes = readFileSync(path);
  if (bytes.includes(0) || !isUtf8(bytes)) continue;
  const text = bytes.toString('utf8');
  const lines = text.split(/\r\n|\r|\n/).length - Number(text === '' || /[\r\n]$/.test(text));
  if (lines > 1000) oversized.push({ path, lines });
}
for (const { path, lines } of oversized.sort((a, b) => b.lines - a.lines))
  console.error('%s has %d lines (limit 1000)', path, lines);
if (oversized.length) process.exitCode = 1;
else console.log('All hand-written text files meet the 1,000-line limit.');
