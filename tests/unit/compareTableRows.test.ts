import { describe, expect, it } from 'vitest';
import type { StatementResult } from '../../src/shared/types';
import type { SchemaTable } from '../../src/shared/schemaDesign';
import { compareRows, comparisonKeys } from '../../src/renderer/tools/compareTableRows';

function data(names: string[], rows: unknown[][]): StatementResult {
  return {
    command: 'SELECT',
    columns: names.map((name) => ({ name, dataTypeId: 0 })),
    rows,
    rowCount: rows.length,
    truncated: false,
  };
}

describe('table comparison', () => {
  it('compares by exact, composite identities across reordered rows and columns', () => {
    const source = data(
      ['tenant', 'id', 'value', 'unused'],
      [
        ['a', '9', null, 'x'],
        ['b', '9', 'same', 'x'],
        ['x', '1', 'new', 'x'],
      ],
    );
    const target = data(
      ['value', 'id', 'tenant', 'different'],
      [
        ['same', '9', 'b', 'y'],
        ['', '9', 'a', 'y'],
        ['old', '1', 'z', 'y'],
      ],
    );
    const result = compareRows(source, target, ['tenant', 'id']);
    expect(result.excluded).toEqual(['unused', 'different']);
    expect(result.identical).toBe(1);
    expect(result.differences.map((row) => row.kind)).toEqual([
      'Changed',
      'Source only',
      'Target only',
    ]);
    expect(result.differences[0].source?.[2]).toBeNull();
    expect(result.differences[0].target?.[0]).toBe('');
  });
  it('rejects truncated reads, mismatched keys, duplicates and null keys even in the target', () => {
    const src = data(['id'], [['a']]);
    expect(() => compareRows(src, { ...src, truncated: true }, ['id'])).toThrow('partial');
    expect(() => compareRows(src, src, ['gone'])).toThrow('key changed');
    expect(() => compareRows(src, src, [])).toThrow('key changed');
    expect(() => compareRows(src, data(['id'], [[null]]), ['id'])).toThrow('Target has a NULL');
    expect(() => compareRows(data(['id'], [[''], ['']]), src, ['id'])).toThrow(
      'Source has duplicate',
    );
    const large = data(['id'], [['9007199254740992'], ['9007199254740993']]);
    expect(compareRows(large, large, ['id']).identical).toBe(2);
  });
  it('prefers the source primary key when all components exist', () => {
    const table = (names: string[], primary: string[] = []) =>
      ({
        columns: names.map((name) => ({ name })),
        constraints: primary.length ? [{ kind: 'p', columns: primary }] : [],
      }) as SchemaTable;
    const cols = ['name', 'id', 'org'];
    expect(comparisonKeys(table(cols, ['org', 'id']), table(cols))).toEqual([
      ['org', 'id'],
      ['name'],
      ['id'],
      ['org'],
    ]);
    expect(comparisonKeys(table(cols, ['id']), table(['id', 'name']))).toEqual([['id'], ['name']]);
    expect(comparisonKeys(table(cols, ['org', 'id']), table(['id']))).toEqual([['id']]);
    expect(comparisonKeys(table(cols), table(['other']))).toEqual([]);
  });
});
