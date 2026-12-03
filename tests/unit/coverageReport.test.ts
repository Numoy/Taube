import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import coverage from 'istanbul-lib-coverage';
import { combinedCoverage, reportCoverage } from '../../scripts/coverage-report.mjs';

it('merges hits by original line and keeps uncovered files in the gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-coverage-'));
  const file = join(root, 'src/query.ts');
  const unused = join(root, 'src/unused.ts');
  const hits = (path: string, first: number, second: number) => ({
    path,
    fnMap: {},
    branchMap: {},
    f: {},
    b: {},
    s: { 0: first, 1: second },
    statementMap: Object.fromEntries(
      [1, 2].map((line, i) => [i, { start: { line, column: 0 }, end: { line, column: 7 } }]),
    ),
  });
  try {
    for (const dir of ['unit', 'webkit', 'src']) mkdirSync(join(root, dir));
    for (const path of [file, unused]) writeFileSync(path, 'callA();\ncallB();\n');
    writeFileSync(
      join(root, 'unit/coverage-final.json'),
      JSON.stringify({ [file]: hits(file, 1, 0), [unused]: hits(unused, 0, 0) }),
    );
    writeFileSync(
      join(root, 'webkit/stale.json'),
      JSON.stringify({ [unused]: hits(unused, 1, 1) }),
    );
    await expect(combinedCoverage(root)).rejects.toThrow('Both unit and WebKit');
    writeFileSync(join(root, 'webkit/webkit-0.json'), JSON.stringify({ [file]: hits(file, 0, 1) }));
    const map = await combinedCoverage(root);
    const output = join(root, 'report');
    expect(reportCoverage(map, root, output, { src: 50 })).toBe(true);
    const summary = JSON.parse(readFileSync(join(output, 'src/coverage-summary.json'), 'utf8'));
    expect(summary.total.lines).toMatchObject({ covered: 2, total: 4, pct: 50 });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(reportCoverage(map, root, output, { src: 51 })).toBe(false);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('2/4'));
    } finally {
      error.mockRestore();
    }
    expect(() => reportCoverage(map, root, output, { scripts: 0 })).toThrow(
      'No instrumented lines',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('fails the report when executable source or release scripts are absent from coverage', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-coverage-inventory-'));
  try {
    for (const folder of ['src/models', 'scripts/examples', 'tools'])
      mkdirSync(join(root, folder), { recursive: true });
    const file = join(root, 'src/main.ts');
    writeFileSync(file, 'run();\n');
    const map = coverage.createCoverageMap({});
    map.addFileCoverage({
      path: file,
      fnMap: {},
      branchMap: {},
      f: {},
      b: {},
      s: { 0: 1 },
      statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 6 } } },
    });
    writeFileSync(
      join(root, 'src/models/types.ts'),
      'import type { Id } from "../id";\nexport interface Row { id: Id }\n',
    );
    writeFileSync(join(root, 'src/models/id.ts'), 'export type Id = string;\n');
    writeFileSync(join(root, 'src/models/globals.d.ts'), 'declare function run(): void;\n');
    writeFileSync(join(root, 'tools/tool.mjs'), 'run();\n');
    writeFileSync(join(root, 'scripts/examples/example.mjs'), 'run();\n');
    const report = () => reportCoverage(map, root, join(root, 'report'), { src: 100 });
    expect(report()).toBe(true);
    writeFileSync(
      join(root, 'src/models/neverImported.tsx'),
      'export const Header = () => <h1>SQL</h1>;\n',
    );
    writeFileSync(
      join(root, 'src/models/start.ts'),
      'import "../effect";\nexport type State = string;\n',
    );
    writeFileSync(join(root, 'scripts/release.mjs'), 'run();\n');
    expect(report).toThrow(
      [
        'Coverage is missing executable files:',
        'scripts/release.mjs',
        'src/models/neverImported.tsx',
        'src/models/start.ts',
      ].join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
