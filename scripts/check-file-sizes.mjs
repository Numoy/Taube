import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isUtf8 } from 'node:buffer';

const generated = new Set(['yarn.lock', 'src-tauri/Cargo.lock']);
const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' });
const oversized = [];
for (const path of new Set(paths.split('\0'))) {
  if (!path || generated.has(path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
  const bytes = readFileSync(path);
  if (bytes.includes(0) || !isUtf8(bytes)) continue;
  const text = bytes.toString('utf8');
  const lines = text.split(/\r\n|\r|\n/).length - Number(text === '' || /[\r\n]$/.test(text));
  if (lines > 1000) oversized.push({ path, lines });
}
for (const { path, lines } of oversized.sort((a, b) => b.lines - a.lines)) console.error('%s has %d lines (limit 1000)', path, lines);
if (oversized.length) process.exitCode = 1;
else console.log('All hand-written text files meet the 1,000-line limit.');
