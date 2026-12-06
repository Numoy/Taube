import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  checkReportFreshness,
  resolveCoverageBinary,
  summarizeNativeCoverage,
} from '../../scripts/native-coverage.mjs';

let source: string;
beforeEach(() => {
  source = mkdtempSync(join(tmpdir(), 'birdsql-native-lines-'));
});
afterEach(() => {
  rmSync(source, { recursive: true, force: true });
});

function record(file: string, lines: string) {
  return `SF:${join(source, file)}\n${lines}\nend_of_record\n`;
}

it('chooses the binary built by the current run when multiple Cargo targets share a directory', () => {
  const before = new Map([
    ['debug/fieldwork', 2],
    ['aarch64-apple-darwin/debug/fieldwork', 3],
  ]);
  const current = new Map(before);
  current.set('aarch64-apple-darwin/debug/fieldwork', 7);
  expect(resolveCoverageBinary(before, current)).toBe('aarch64-apple-darwin/debug/fieldwork');
  expect(() => resolveCoverageBinary(new Map(), before)).toThrow('CARGO_BUILD_TARGET');
  expect(() => resolveCoverageBinary(before, new Map())).toThrow('instrumented fieldwork binary');
});

it('combines observed test hits with actual production line mappings, including zero-hit files', () => {
  const app = record('app.rs', 'DA:2,0\nDA:3,0');
  const startup = record('startup.rs', 'DA:1,0');
  mkdirSync(join(source, 'ipc_tests'));
  writeFileSync(join(source, 'ipc_tests/assistant_commands.rs'), 'fn synthetic_window() {}');
  const helper = record('ipc_tests.rs', 'DA:1,100');
  const dependency = record('../crate/macros.rs', 'DA:1,200');
  const report = summarizeNativeCoverage(
    source,
    app + startup + helper + dependency,
    record('app.rs', 'DA:2,4\nDA:3,1\nDA:50,50') + startup + helper + dependency,
  );
  expect(report.summary).toMatchObject({
    covered: 2,
    total: 3,
    target: 95,
    files: [
      { path: 'src-tauri/src/app.rs', covered: 2, total: 2 },
      { path: 'src-tauri/src/startup.rs', covered: 0, total: 1 },
    ],
  });
  expect(report.lcov).toContain('DA:2,4\nDA:3,1\nLF:2\nLH:2');
  expect(report.lcov).not.toContain('DA:50,');
});

it('detects missing instrumentation and mismatched test profiles before passing the gate', () => {
  const app = record('app.rs', 'DA:2,0\nDA:3,0');
  writeFileSync(join(source, 'mod.rs'), 'pub mod app;\n');
  expect(() => summarizeNativeCoverage(source, app, record('app.rs', 'DA:2,3'))).toThrow(
    'app.rs:3',
  );
  expect(() => summarizeNativeCoverage(source, app, '')).toThrow('must both contain');
  expect(() => summarizeNativeCoverage(source, app, record('app.rs', 'DA:2,unknown'))).toThrow(
    'Invalid LLVM line',
  );
  writeFileSync(join(source, 'forgotten.rs'), 'pub fn missing() {}\n');
  expect(() => summarizeNativeCoverage(source, app, app)).toThrow(
    'No production coverage map for forgotten.rs',
  );
});

it('requests a clean full report in the configured target and refuses stale report-only output', () => {
  const tools = join(source, 'tools');
  const crate = join(source, 'src-tauri');
  for (const folder of [
    tools,
    join(source, 'scripts'),
    join(crate, 'src'),
    join(crate, 'tests'),
    join(crate, 'models'),
    join(crate, 'capabilities'),
  ]) {
    mkdirSync(folder, { recursive: true });
  }
  for (const file of ['native-coverage.mjs', 'toolchain.mjs', 'is-entrypoint.mjs'])
    copyFileSync(join('scripts', file), join(source, 'scripts', file));
  for (const file of [
    'Cargo.toml',
    'Cargo.lock',
    'build.rs',
    'models/catalog.json',
    'tauri.conf.json',
    'Info.plist',
    'capabilities/main.json',
  ])
    writeFileSync(join(crate, file), '');
  const main = join(crate, 'src/main.rs');
  writeFileSync(main, 'fn main() {}\n');
  const mapped = `SF:${realpathSync(main)}\nDA:1,1\nend_of_record\n`;
  writeFileSync(
    join(tools, 'llvm-cov'),
    `#!/usr/bin/env node
if (!process.argv.at(-1).endsWith('/custom-target/debug/fieldwork')) process.exit(3);
process.stdout.write(${JSON.stringify(mapped)});
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(tools, 'cargo'),
    `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2);
if (args[0] === 'metadata') {
  console.log(JSON.stringify({ workspace_root: 'src-tauri', target_directory: 'unused default' }));
} else {
  const dir = process.env.CARGO_LLVM_COV_TARGET_DIR;
  if (!args.includes('report')) {
    if (!args.includes('--all-targets') || args.includes('--no-report') || args.includes('--no-clean')) process.exit(4);
    fs.mkdirSync(path.join(dir, 'custom-target/debug'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'custom-target/debug/fieldwork'), 'app');
    fs.writeFileSync(path.join(dir, 'src-tauri.profdata'), 'profile');
  }
  fs.writeFileSync(args[args.indexOf('--output-path') + 1], ${JSON.stringify(mapped)});
}
`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    PATH: tools + ':' + process.env.PATH,
    LLVM_COV: join(tools, 'llvm-cov'),
    CARGO_BUILD_TARGET: 'custom-target',
    CARGO_LLVM_COV_TARGET_DIR: join(source, 'custom output'),
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(source, 'scripts/native-coverage.mjs'), ...args], {
      cwd: source,
      env,
      encoding: 'utf8',
    });
  const full = run();
  expect(full.status, full.stderr).toBe(0);
  const repeated = run('--report-only');
  expect(repeated.status, repeated.stderr).toBe(0);
  const summary = join(source, 'coverage/native-summary.json');
  expect(JSON.parse(readFileSync(summary, 'utf8'))).toMatchObject({ covered: 1, total: 1 });
  const past = new Date(Date.now() - 60000);
  const later = new Date(Date.now() + 60000);
  utimesSync(main, later, later);
  const stale = run('--report-only');
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain('predates src-tauri/src/main.rs');
  utimesSync(main, past, past);
  utimesSync(join(crate, 'capabilities/main.json'), later, later);
  const staleCapability = run('--report-only');
  expect(staleCapability.status).toBe(1);
  expect(staleCapability.stderr).toContain('predates src-tauri/capabilities/main.json');
  utimesSync(join(crate, 'capabilities/main.json'), past, past);
  utimesSync(join(crate, 'tauri.conf.json'), later, later);
  const staleConfig = run('--report-only');
  expect(staleConfig.status).toBe(1);
  expect(staleConfig.stderr).toContain('predates tauri.conf.json');
  expect(existsSync(summary)).toBe(false);
  expect(existsSync(join(source, 'coverage/native.lcov'))).toBe(false);

  const builtBinary = join(source, 'custom output/custom-target/debug/fieldwork');
  const profdata = join(source, 'custom output/src-tauri.profdata');
  utimesSync(join(crate, 'tauri.conf.json'), past, past);
  expect(() => checkReportFreshness(join(crate, 'src'), builtBinary, profdata)).not.toThrow();
  utimesSync(join(crate, 'tauri.conf.json'), later, later);
  expect(() => checkReportFreshness(join(crate, 'src'), builtBinary, profdata)).toThrow(
    'predates tauri.conf.json',
  );
  utimesSync(join(crate, 'tauri.conf.json'), past, past);
  utimesSync(join(crate, 'capabilities/main.json'), later, later);
  expect(() => checkReportFreshness(join(crate, 'src'), builtBinary, profdata)).toThrow(
    /predates .*capabilities\/main\.json/,
  );
  utimesSync(join(crate, 'capabilities/main.json'), past, past);
  utimesSync(main, later, later);
  expect(() => checkReportFreshness(join(crate, 'src'), builtBinary, profdata)).toThrow(
    /predates .*src-tauri\/src\/main\.rs/,
  );
});
