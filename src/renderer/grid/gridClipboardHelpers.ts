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
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (
    active &&
    ((typeof HTMLInputElement !== 'undefined' && active instanceof HTMLInputElement) ||
      (typeof HTMLTextAreaElement !== 'undefined' && active instanceof HTMLTextAreaElement))
  )
    return active.value.slice(
      active.selectionStart ?? 0,
      active.selectionEnd ?? active.value.length,
    );
  const rawValues = selectedRows.map((row) =>
    selectedColumns.map((column) => gridCellValue(draft, row, column, statementRows)),
  );
  const values = rawValues.map((row) => row.map((cell) => gridValueText(cell)));
  if (values.length === 1 && values[0].length === 1) {
    const single = values[0][0];
    if (copyFormat === 'tsv' && /["\t\r\n]/.test(single)) return gridClipboardText(values);
    return single;
  }
  return copyFormat === 'csv'
    ? rawValues
        .map((row) =>
          row
            .map((cell) =>
              cell.kind === 'null' ? '' : `"${gridValueText(cell).replace(/"/g, '""')}"`,
            )
            .join(','),
        )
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
