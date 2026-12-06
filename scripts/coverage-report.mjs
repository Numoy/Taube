import { isEntrypoint } from './is-entrypoint.mjs';
import { globSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import coverage from 'istanbul-lib-coverage';
import sourceMaps from 'istanbul-lib-source-maps';
import reporting from 'istanbul-lib-report';
import reports from 'istanbul-reports';
import ts from 'typescript';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

export async function combinedCoverage(directory) {
  const unit = coverage.createCoverageMap(readJson(join(directory, 'unit/coverage-final.json')));
  const webkit = coverage.createCoverageMap({});
  for (const file of readdirSync(join(directory, 'webkit'))) {
    if (/^webkit-\d+\.json$/.test(file)) webkit.merge(readJson(join(directory, 'webkit', file)));
  }
  if (!unit.files().length || !webkit.files().length)
    throw new Error('Both unit and WebKit coverage are required. Run yarn test:coverage.');
  const sources = sourceMaps.createSourceMapStore();
  try {
    unit.merge(await sources.transformCoverage(webkit));
    return unit;
  } finally {
    sources.dispose();
  }
}

export const excludedCoverageScripts = [
  'scripts/native-smoke.mjs',
  'scripts/rust.mjs',
  'scripts/tauri.mjs',
  'scripts/release/prepare-signing-policy-ui.mjs',
  'scripts/release/preview-installer.mjs',
  'scripts/release/protect-signing-key.mjs',
  'scripts/release/release-macos.mjs',
  'scripts/release/setup-distribution.mjs',
  'scripts/release/setup-signing.mjs',
  'scripts/release/setup-updater.mjs',
  'scripts/release/test-credential-broker.mjs',
  'scripts/release/test-signing-key-access.mjs',
];

export function assertCoverageInventory(map, root) {
  const reported = new Set(map.files().map((file) => resolve(root, file)));
  const missing = [];
  for (const name of globSync(['src/**/*.{ts,tsx}', 'scripts/*.mjs', 'scripts/release/*.mjs'], {
    cwd: root,
    exclude: ['**/*.d.ts', ...excludedCoverageScripts],
  })) {
    const path = resolve(root, name);
    if (reported.has(path) || !statSync(path).isFile()) continue;
    if (!name.endsWith('.mjs')) {
      const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
        fileName: path,
        compilerOptions: {
          target: ts.ScriptTarget.ES2023,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
          removeComments: true,
        },
      });
      const emitted = outputText.trim();
      if (!emitted || emitted === 'export {};') continue;
    }
    missing.push(name);
  }
  if (missing.length)
    throw new Error('Coverage is missing executable files:\n' + missing.sort().join('\n'));
}

export function reportCoverage(map, root, directory, floors) {
  assertCoverageInventory(map, root);
  let passed = true;
  for (const [area, floor] of Object.entries(floors)) {
    const scoped = coverage.createCoverageMap({});
    for (const file of map.files()) {
      if (relative(root, file).split(/[/\\]/)[0] === area)
        scoped.addFileCoverage(map.fileCoverageFor(file));
    }
    const lines = scoped.getCoverageSummary().lines;
    if (!lines.total) throw new Error(`No instrumented lines in ${area}`);
    const context = reporting.createContext({ dir: join(directory, area), coverageMap: scoped });
    for (const format of ['html', 'lcovonly', 'json-summary'])
      reports.create(format).execute(context);
    const result = `${area}: ${lines.covered}/${lines.total} lines covered (${lines.pct}%, minimum ${floor}%)`;
    if (100 * lines.covered < floor * lines.total) {
      console.error(result);
      passed = false;
    } else console.log(result);
  }
  return passed;
}

if (isEntrypoint(import.meta.url)) {
  const root = process.cwd();
  const directory = join(root, 'coverage');
  const floors = readJson(join(root, 'scripts/coverage-floors.json'));
  const map = await combinedCoverage(directory);
  if (!reportCoverage(map, root, join(directory, 'frontend'), floors)) process.exitCode = 1;
}
