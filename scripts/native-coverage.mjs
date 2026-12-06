import { isEntrypoint } from './is-entrypoint.mjs';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolchainEnvironment } from './toolchain.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = join(root, 'src-tauri/Cargo.toml');
const baseline = 82.5;
const target = 95;

function isAppSource(name) {
  return name.endsWith('.rs') && !/(^|\/)(?:[^/]+_)?tests(?:\/|\.rs$)/.test(name);
}

function applicationBinaries(directory, target) {
  const locations = target
    ? [basename(target, '.json')]
    : [
        '',
        ...readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name),
      ];
  const binaries = new Map();
  for (const location of locations) {
    const path = join(directory, location, 'debug', 'fieldwork');
    const file = statSync(path, { throwIfNoEntry: false });
    if (file?.isFile()) binaries.set(path, file.mtimeMs);
  }
  return binaries;
}

export function resolveCoverageBinary(before, after) {
  if (after.size === 1) return after.keys().next().value;
  const changed = [...after.keys()].filter((path) => before.get(path) !== after.get(path));
  if (changed.length === 1) return changed[0];
  throw new Error(
    'Expected one instrumented fieldwork binary. Set CARGO_BUILD_TARGET to the target used for this run, or run native coverage first.',
  );
}

export function checkReportFreshness(sourceRoot, binary, profile) {
  const built = statSync(binary).mtimeMs;
  const targetDir = dirname(profile);
  const profraw = readdirSync(targetDir).filter((name) => name.endsWith('.profraw'));
  const tested = profraw.length
    ? Math.max(...profraw.map((name) => statSync(join(targetDir, name)).mtimeMs))
    : statSync(profile).mtimeMs;
  const crateRoot = dirname(sourceRoot);
  for (const name of [
    'Cargo.toml',
    'Cargo.lock',
    'build.rs',
    'models/catalog.json',
    'tauri.conf.json',
    'Info.plist',
  ]) {
    if (statSync(join(crateRoot, name)).mtimeMs > built)
      throw new Error(`The coverage build predates ${name}. Run native coverage again.`);
  }
  const testsRoot = join(crateRoot, 'tests');
  const capabilitiesRoot = join(crateRoot, 'capabilities');
  for (const directory of [sourceRoot, testsRoot, capabilitiesRoot]) {
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const compiledAppCode =
        directory === capabilitiesRoot ||
        (directory === sourceRoot && isAppSource(relative(sourceRoot, file)));
      if (statSync(file).mtimeMs > (compiledAppCode ? built : tested)) {
        throw new Error(
          `The coverage build predates ${relative(root, file)}. Run native coverage again.`,
        );
      }
    }
  }
}

function readLineCounts(lcov, sourceRoot) {
  const files = new Map();
  let counts;
  for (const line of lcov.split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      const name = relative(sourceRoot, line.slice(3));
      counts = undefined;
      if (name.startsWith('..' + sep) || !isAppSource(name)) continue;
      counts = files.get(name) ?? new Map();
      files.set(name, counts);
    } else if (line === 'end_of_record') {
      counts = undefined;
    } else if (counts && line.startsWith('DA:')) {
      const match = /^DA:([1-9]\d*),(\d+)(?:,.*)?$/.exec(line);
      if (!match) throw new Error(`Invalid LLVM line coverage record: ${line}`);
      const number = Number(match[1]);
      const hits = Number(match[2]);
      counts.set(number, Math.max(counts.get(number) ?? 0, hits));
    }
  }
  return files;
}

export function summarizeNativeCoverage(sourceRoot, productionReport, suiteReport) {
  const production = readLineCounts(productionReport, sourceRoot);
  const suite = readLineCounts(suiteReport, sourceRoot);
  if (!production.size || !suite.size)
    throw new Error('The native binary and test suite must both contain Rust line coverage.');
  for (const name of readdirSync(sourceRoot, { recursive: true })) {
    if (!isAppSource(name) || production.has(name)) continue;
    if (
      /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+\w+/m.test(
        readFileSync(join(sourceRoot, name), 'utf8'),
      )
    ) {
      throw new Error(
        `No production coverage map for ${name}. Rebuild and test the instrumented app.`,
      );
    }
  }
  const lcov = [];
  const files = [];
  let total = 0;
  let covered = 0;
  for (const name of [...production.keys()].sort()) {
    const numbers = [...production.get(name).keys()].sort((a, b) => a - b);
    const hits = suite.get(name);
    let coveredLines = 0;
    const path = 'src-tauri/src/' + name;
    lcov.push('SF:' + path);
    for (const number of numbers) {
      if (!hits?.has(number))
        throw new Error(
          `The test report has no data for ${path}:${number}. Run native coverage again.`,
        );
      const count = hits.get(number);
      if (count > 0) coveredLines++;
      lcov.push(`DA:${number},${count}`);
    }
    lcov.push('LF:' + numbers.length, 'LH:' + coveredLines, 'end_of_record');
    files.push({ path, covered: coveredLines, total: numbers.length });
    total += numbers.length;
    covered += coveredLines;
  }
  if (!total) throw new Error('The instrumented app has no executable Rust lines.');
  return {
    lcov: lcov.join('\n') + '\n',
    summary: { covered, total, percent: (covered * 100) / total, baseline, target, files },
  };
}

function run(reportOnly, requireTarget) {
  const output = join(root, 'coverage');
  for (const name of ['native.lcov', 'native-summary.json'])
    rmSync(join(output, name), { force: true });
  const env = toolchainEnvironment();
  env.CARGO_BUILD_JOBS ??= '2';
  env.RUST_TEST_THREADS ??= '2';
  const capture = (program, args) =>
    execFileSync(program, args, {
      cwd: root,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  const cargo = (args) => execFileSync('cargo', args, { cwd: root, env, stdio: 'inherit' });
  const metadata = JSON.parse(
    capture('cargo', [
      'metadata',
      '--manifest-path',
      manifest,
      '--locked',
      '--no-deps',
      '--format-version',
      '1',
    ]),
  );
  const coverageTarget = resolve(
    env.CARGO_LLVM_COV_TARGET_DIR ?? join(metadata.target_directory, 'llvm-cov-target'),
  );
  env.CARGO_LLVM_COV_TARGET_DIR = coverageTarget;
  const common = ['--manifest-path', manifest, '--locked'];
  const sourceRoot = join(dirname(manifest), 'src');
  const prior =
    reportOnly || !statSync(coverageTarget, { throwIfNoEntry: false })
      ? new Map()
      : applicationBinaries(coverageTarget, env.CARGO_BUILD_TARGET);
  const scratch = mkdtempSync(join(tmpdir(), 'birdsql-native-coverage-'));
  try {
    const fullReport = join(scratch, 'suite.lcov');
    cargo([
      'llvm-cov',
      ...(reportOnly ? ['report'] : ['--all-targets']),
      '--lcov',
      '--skip-functions',
      ...common,
      '--output-path',
      fullReport,
    ]);
    const llvmCov =
      env.LLVM_COV ??
      join(dirname(capture('rustc', ['--print', 'target-libdir']).trim()), 'bin', 'llvm-cov');
    const profile = join(coverageTarget, basename(metadata.workspace_root) + '.profdata');
    const binary = resolveCoverageBinary(
      prior,
      applicationBinaries(coverageTarget, env.CARGO_BUILD_TARGET),
    );
    if (reportOnly) checkReportFreshness(sourceRoot, binary, profile);
    const production = capture(llvmCov, [
      'export',
      '-format=lcov',
      '-skip-functions',
      '-instr-profile=' + profile,
      binary,
    ]);
    const { lcov, summary } = summarizeNativeCoverage(
      sourceRoot,
      production,
      readFileSync(fullReport, 'utf8'),
    );
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'native.lcov'), lcov);
    writeFileSync(join(output, 'native-summary.json'), JSON.stringify(summary, null, 2) + '\n');
    const minimum = requireTarget ? target : baseline;
    console.log(
      `Rust production lines: ${summary.covered}/${summary.total} (${summary.percent.toFixed(2)}%). Gate ${minimum}%. Target ${target}%.`,
    );
    if (summary.percent < minimum) process.exitCode = 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (isEntrypoint(import.meta.url)) {
  const options = process.argv.slice(2);
  if (options.some((option) => !['--report-only', '--target'].includes(option))) {
    throw new Error('Use node scripts/native-coverage.mjs [--report-only] [--target].');
  }
  run(options.includes('--report-only'), options.includes('--target'));
}
