import { describe, expect, it } from 'vitest';
import { buildSelectedText } from '../../src/renderer/grid/gridClipboardHelpers';
import { normalizeGridInput, validateGridValue } from '../../src/renderer/grid/gridCellTypes';
import { emptyGridDraft, gridDisplayRows } from '../../src/renderer/grid/gridDrafts';
import type { GridColumn, StatementResult } from '../../src/shared/types';

describe('grid clipboard helpers and single-cell normalization', () => {
  const statement: StatementResult = {
    command: 'SELECT',
    columns: [
      { name: 'a', dataTypeId: 25 },
      { name: 'b', dataTypeId: 25 },
    ],
    rows: [
      [null, ''],
      ['a\tb', 'two\nlines'],
      ['quote"here', 'plain'],
    ],
    rowCount: 3,
    truncated: false,
  };

  it('distinguishes NULL from empty string in multi-cell CSV copy', () => {
    const draft = emptyGridDraft();
    const rows = gridDisplayRows(statement.rows, draft);
    expect(buildSelectedText([rows[0]], [0, 1], draft, statement.rows, 'csv')).toBe(',""');
  });

  it('escapes single-cell TSV copies containing quotes, tabs, or newlines', () => {
    const draft = emptyGridDraft();
    const rows = gridDisplayRows(statement.rows, draft);
    expect(buildSelectedText([rows[1]], [0], draft, statement.rows, 'tsv')).toBe('"a\tb"');
    expect(buildSelectedText([rows[1]], [1], draft, statement.rows, 'tsv')).toBe('"two\nlines"');
    expect(buildSelectedText([rows[2]], [0], draft, statement.rows, 'tsv')).toBe('"quote""here"');
    expect(buildSelectedText([rows[2]], [1], draft, statement.rows, 'tsv')).toBe('plain');
  });

  it('normalizes array literals from JSON syntax for single-cell paste', () => {
    const arrayCol: GridColumn = {
      name: 'tags',
      dataType: 'text[]',
      nullable: true,
      primaryKey: false,
      generated: false,
      hasDefault: false,
      enumValues: undefined,
    };
    const normalized = normalizeGridInput(arrayCol, '["a", "b"]');
    expect(normalized).toBe('{"a","b"}');
    expect(validateGridValue(arrayCol, { kind: 'value', value: normalized })).toBeNull();
    expect(normalizeGridInput(arrayCol, '[1:2]={a,b}')).toBe('[1:2]={a,b}');
  });
});
