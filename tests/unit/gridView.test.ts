import { describe, expect, it } from 'vitest';
import {
  addGridRow,
  emptyGridDraft,
  gridChanges,
  gridDisplayRows,
  setGridCell,
} from '../../src/renderer/grid/gridDrafts';
import { changeGridSort, compareGridValues, sortGridRows } from '../../src/renderer/grid/gridView';

describe('loaded result ordering', () => {
  it('orders PostgreSQL numeric text exactly beyond JavaScript integer precision', () => {
    const values = [
      '9007199254740993',
      '9007199254740992',
      '-0.0001',
      '-2',
      '1.20',
      '1.2',
      '1e30',
      '9e29',
      '0',
    ];
    expect([...values].sort((a, b) => compareGridValues(a, b, 1700))).toEqual([
      '-2',
      '-0.0001',
      '0',
      '1.20',
      '1.2',
      '9007199254740992',
      '9007199254740993',
      '9e29',
      '1e30',
    ]);
    expect(compareGridValues('NaN', 'Infinity', 701)).toBeGreaterThan(0);
    expect(compareGridValues('-Infinity', '-1000', 701)).toBeLessThan(0);
    expect(compareGridValues('12', '2', 25)).toBeLessThan(0);
  });
  it('uses PostgreSQL boolean and timestamp types rather than displayed text order', () => {
    expect(compareGridValues(false, true, 16)).toBeLessThan(0);
    expect(
      compareGridValues('2024-01-01T00:00:00+02:00', '2023-12-31T23:00:00Z', 1184),
    ).toBeLessThan(0);
    expect(
      compareGridValues('2024-01-01T00:00:00.000002Z', '2024-01-01T00:00:00.000001Z', 1184),
    ).toBeGreaterThan(0);
    expect(compareGridValues('2024-01-01 00:00:00.100000', '2024-01-01 00:00:00.1', 1114)).toBe(0);
    expect(compareGridValues('invalid value', 'valid text', 23)).toBeLessThan(0);
  });
  it('supports additive priorities without duplicate sort columns', () => {
    let order = changeGridSort([], 1, 'ascending');
    order = changeGridSort(order, 0, 'descending', true);
    expect(changeGridSort(order, 1, 'descending', true)).toEqual([
      { column: 1, direction: 'descending' },
      { column: 0, direction: 'descending' },
    ]);
    expect(changeGridSort(order, 1, null)).toEqual([{ column: 0, direction: 'descending' }]);
    expect(changeGridSort(order, 2, 'ascending')).toEqual([{ column: 2, direction: 'ascending' }]);
  });
  it('keeps stable source identities, NULL last, inserted rows reachable, and draft edits attached to original rows', () => {
    const values = [
      ['2', 'same'],
      ['10', 'same'],
      [null, 'other'],
      ['2', 'same'],
    ];
    const columns = [
      { name: 'id', dataTypeId: 23 },
      { name: 'name', dataTypeId: 25 },
    ];
    let draft = addGridRow(emptyGridDraft(), 2);
    const original = gridDisplayRows(values, draft);
    const displayed = sortGridRows(original, values, columns, [
      { column: 0, direction: 'descending' },
    ]);
    expect(displayed.map((row) => row.id)).toEqual(['row-1', 'row-0', 'row-3', 'row-2', 'new-1']);
    draft = setGridCell(draft, displayed[0], 0, { kind: 'value', value: '-99' }, values);
    expect(gridChanges(draft)[0]).toEqual({
      kind: 'update',
      row: 1,
      values: [{ column: 0, value: { kind: 'value', value: '-99' } }],
    });
    expect(
      sortGridRows(gridDisplayRows(values, draft), values, columns, [
        { column: 0, direction: 'descending' },
      ]).map((row) => row.id),
    ).toEqual(displayed.map((row) => row.id));
    expect(original.map((row) => row.id)).toEqual(['row-0', 'row-1', 'row-2', 'row-3', 'new-1']);
  });
  it('applies secondary ordering only after equal first-column values', () => {
    const values = [
      ['2', 'b'],
      ['10', 'a'],
      ['1', 'a'],
    ];
    const columns = [
      { name: 'id', dataTypeId: 23 },
      { name: 'name', dataTypeId: 25 },
    ];
    expect(
      sortGridRows(gridDisplayRows(values, emptyGridDraft()), values, columns, [
        { column: 1, direction: 'ascending' },
        { column: 0, direction: 'descending' },
      ]).map((row) => row.sourceIndex),
    ).toEqual([1, 2, 0]);
  });
});
