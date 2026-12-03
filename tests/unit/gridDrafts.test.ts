import { describe, expect, it } from 'vitest';
import {
  addGridRow,
  deleteGridRows,
  emptyGridDraft,
  gridCellValue,
  gridChanges,
  gridDisplayRows,
  gridDraftCount,
  gridValueText,
  pendingGridRows,
  revertGridRows,
  setGridCell,
} from '../../src/renderer/grid/gridDrafts';

describe('result grid drafts', () => {
  const rows = [
    [1, 'NULL', null, ''],
    [2, 'other', false, 'x'],
  ];
  it('renders the pending insert independently of fetched rows and preserves SQL NULL versus text', () => {
    let draft = addGridRow(emptyGridDraft(), 3);
    const row = gridDisplayRows([], draft)[0];
    draft = setGridCell(draft, row, 0, { kind: 'value', value: 'NULL' }, []);
    draft = setGridCell(draft, row, 1, { kind: 'null' }, []);
    const inserted = gridDisplayRows([], draft)[0];
    const cells = [0, 1, 2].map((index) => gridCellValue(draft, inserted, index, []));
    expect(cells).toEqual([
      { kind: 'value', value: 'NULL' },
      { kind: 'null' },
      { kind: 'default' },
    ]);
    expect(cells.map(gridValueText)).toEqual(['NULL', 'NULL', 'DEFAULT']);
  });
  it('distinguishes literal NULL, SQL NULL, an empty string and DEFAULT', () => {
    let draft = emptyGridDraft();
    const row = gridDisplayRows(rows, draft)[0];
    draft = setGridCell(draft, row, 1, { kind: 'null' }, rows);
    draft = setGridCell(draft, row, 2, { kind: 'value', value: 'NULL' }, rows);
    draft = setGridCell(draft, row, 3, { kind: 'default' }, rows);
    expect(gridCellValue(draft, row, 1, rows)).toEqual({ kind: 'null' });
    expect(gridCellValue(draft, row, 2, rows)).toEqual({ kind: 'value', value: 'NULL' });
    expect(gridCellValue(draft, row, 3, rows)).toEqual({ kind: 'default' });
    draft = setGridCell(draft, row, 3, { kind: 'value', value: '' }, rows);
    expect(draft.updated[0][3]).toBeUndefined();
    expect(gridDraftCount(draft)).toBe(1);
  });
  it('removes a pending update when the original value is restored', () => {
    const draft = emptyGridDraft();
    const row = gridDisplayRows(rows, draft)[0];
    const changed = setGridCell(draft, row, 1, { kind: 'value', value: 'changed' }, rows);
    expect(gridDraftCount(changed)).toBe(1);
    expect(
      gridDraftCount(setGridCell(changed, row, 1, { kind: 'value', value: 'NULL' }, rows)),
    ).toBe(0);
    expect(draft.updated).toEqual({});
  });
  it('keeps source row identities stable through filtering and paging', () => {
    const draft = emptyGridDraft();
    const visible = gridDisplayRows(rows, draft).filter((row) => row.sourceIndex === 1);
    const changed = setGridCell(
      draft,
      visible[0],
      1,
      { kind: 'value', value: 'only second' },
      rows,
    );
    expect(changed.updated).toEqual({ 1: { 1: { kind: 'value', value: 'only second' } } });
  });
  it('marks existing rows for deletion and removes never-submitted new rows', () => {
    let draft = addGridRow(emptyGridDraft(), 4);
    const existing = gridDisplayRows(rows, draft)[0];
    draft = setGridCell(draft, existing, 1, { kind: 'value', value: 'changed' }, rows);
    draft = deleteGridRows(draft, new Set(['row-0', 'new-1']));
    expect(draft.deleted).toEqual([0]);
    expect(draft.inserted).toEqual([]);
    expect(gridDraftCount(draft)).toBe(1);
    expect(gridDisplayRows(rows, draft)[0].deleted).toBe(true);
    expect(
      setGridCell(
        draft,
        gridDisplayRows(rows, draft)[0],
        1,
        { kind: 'value', value: 'ignored' },
        rows,
      ),
    ).toBe(draft);
  });
  it('creates new rows with database defaults and monotonically unique local IDs', () => {
    let draft = addGridRow(emptyGridDraft(), 2);
    expect(draft.inserted[0].cells).toEqual([{ kind: 'default' }, { kind: 'default' }]);
    const inserted = gridDisplayRows(rows, draft).at(-1)!;
    draft = setGridCell(draft, inserted, 1, { kind: 'value', value: '' }, rows);
    draft = deleteGridRows(draft, new Set(['new-1']));
    draft = addGridRow(draft, 2);
    expect(draft.inserted[0].id).toBe('new-2');
    expect(gridDraftCount(draft)).toBe(1);
  });
  it('sends row indices and cell intents without updating deleted rows or spelling DEFAULT as text', () => {
    let draft = addGridRow(emptyGridDraft(), 4);
    const displayed = gridDisplayRows(rows, draft);
    draft = setGridCell(draft, displayed[0], 1, { kind: 'value', value: 'discarded' }, rows);
    draft = setGridCell(draft, displayed[1], 1, { kind: 'default' }, rows);
    draft = setGridCell(draft, displayed[2], 1, { kind: 'value', value: '' }, rows);
    draft = setGridCell(draft, displayed[2], 2, { kind: 'null' }, rows);
    draft = deleteGridRows(draft, new Set(['row-0']));
    expect(gridChanges(draft)).toEqual([
      { kind: 'delete', row: 0 },
      { kind: 'update', row: 1, values: [{ column: 1, value: { kind: 'default' } }] },
      {
        kind: 'insert',
        values: [
          { column: 1, value: { kind: 'value', value: '' } },
          { column: 2, value: { kind: 'null' } },
        ],
      },
    ]);
  });
  it('reverts selected rows without losing unrelated local edits', () => {
    let draft = addGridRow(addGridRow(emptyGridDraft(), 4), 4);
    const displayed = gridDisplayRows(rows, draft);
    draft = setGridCell(draft, displayed[0], 1, { kind: 'value', value: 'revert' }, rows);
    draft = setGridCell(draft, displayed[1], 1, { kind: 'value', value: 'keep' }, rows);
    draft = deleteGridRows(draft, new Set(['row-0']));
    draft = revertGridRows(draft, new Set(['row-0', 'new-1']));
    expect(draft.deleted).toEqual([]);
    expect(draft.updated).toEqual({ 1: { 1: { kind: 'value', value: 'keep' } } });
    expect(draft.inserted.map((row) => row.id)).toEqual(['new-2']);
    expect(gridDraftCount(draft)).toBe(2);
  });
  it('orders deletes before updates and inserts so a deleted unique key can be reused', () => {
    let draft = addGridRow(emptyGridDraft(), 4);
    const displayed = gridDisplayRows(rows, draft);
    draft = setGridCell(draft, displayed[0], 0, { kind: 'value', value: '2' }, rows);
    draft = deleteGridRows(draft, new Set(['row-1']));
    expect(gridChanges(draft).map((change) => change.kind)).toEqual(['delete', 'update', 'insert']);
  });
  it('counts staged rows across results and counts an edited-then-deleted row once', () => {
    let first = emptyGridDraft();
    first = setGridCell(
      first,
      gridDisplayRows(rows, first)[0],
      1,
      { kind: 'value', value: 'changed' },
      rows,
    );
    first = deleteGridRows(first, new Set(['row-0', 'row-1']));
    const drafts = new Map([
      ['first', first],
      ['second', addGridRow(emptyGridDraft(), 4)],
    ]);
    expect(gridDraftCount(first)).toBe(2);
    expect(pendingGridRows(drafts)).toBe(3);
    expect(pendingGridRows(drafts, 'first')).toBe(1);
    expect(pendingGridRows(drafts, 'second')).toBe(2);
  });
});
