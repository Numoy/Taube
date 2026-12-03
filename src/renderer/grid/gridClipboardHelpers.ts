import type { StatementResult } from '../../shared/types';
import type { EditableStatement } from './gridTypes';
import {
  addGridRow,
  gridCellValue,
  gridValueText,
  type GridDisplayRow,
  type GridDraft,
} from './gridDrafts';
import { gridClipboardText } from './gridSelection';

export function buildSelectedText(
  selectedRows: GridDisplayRow[],
  selectedColumns: number[],
  draft: GridDraft,
  statementRows: StatementResult['rows'],
  copyFormat: 'tsv' | 'csv',
): string {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
    return active.value.slice(
      active.selectionStart ?? 0,
      active.selectionEnd ?? active.value.length,
    );
  const values = selectedRows.map((row) =>
    selectedColumns.map((column) =>
      gridValueText(gridCellValue(draft, row, column, statementRows)),
    ),
  );
  if (values.length === 1 && values[0].length === 1) return values[0][0];
  return copyFormat === 'csv'
    ? values
        .map((row) => row.map((value) => `"${value.replace(/"/g, '""')}"`).join(','))
        .join('\r\n')
    : gridClipboardText(values);
}

export function buildClonedRowsDraft(
  draft: GridDraft,
  targets: GridDisplayRow[],
  editable: EditableStatement,
  statement: StatementResult,
): GridDraft {
  let next = draft;
  for (const row of targets) {
    next = addGridRow(next, statement.columns.length);
    const inserted = next.inserted.at(-1)!;
    const values = editable.columns.map((column, index) =>
      column.generated || (column.primaryKey && column.hasDefault)
        ? { kind: 'default' as const }
        : gridCellValue(draft, row, index, statement.rows),
    );
    next = {
      ...next,
      inserted: next.inserted.map((item) =>
        item.id === inserted.id ? { ...item, cells: values } : item,
      ),
    };
  }
  return next;
}

export function buildResultForRows(
  statement: StatementResult,
  draft: GridDraft,
  displayed: GridDisplayRow[],
): StatementResult {
  return {
    ...statement,
    rows: displayed.map((row) =>
      statement.columns.map((_, index) => {
        if (!row.inserted && !draft.updated[row.sourceIndex!]?.[index])
          return statement.rows[row.sourceIndex!][index];
        const value = gridCellValue(draft, row, index, statement.rows);
        return value.kind === 'null' ? null : gridValueText(value);
      }),
    ),
  };
}
