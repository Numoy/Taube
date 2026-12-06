import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isEntrypoint } from '../../scripts/is-entrypoint.mjs';

const roots: string[] = [];
const originalArgv1 = process.argv[1];

afterEach(() => {
  process.argv[1] = originalArgv1;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('isEntrypoint', () => {
  it('resolves symlinks and ignores missing or non-matching paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'birdsql-entrypoint-'));
    roots.push(root);
    const target = join(root, 'script.mjs');
    const link = join(root, 'linked.mjs');
    const other = join(root, 'other.mjs');
    writeFileSync(target, 'export {};\n');
    writeFileSync(other, 'export {};\n');
    symlinkSync(target, link);

    process.argv[1] = link;
    expect(isEntrypoint(pathToFileURL(target).href)).toBe(true);
    expect(isEntrypoint(pathToFileURL(link).href)).toBe(true);
    expect(isEntrypoint(pathToFileURL(other).href)).toBe(false);

    process.argv[1] = join(root, 'missing.mjs');
    expect(isEntrypoint(pathToFileURL(target).href)).toBe(false);
  });
});
