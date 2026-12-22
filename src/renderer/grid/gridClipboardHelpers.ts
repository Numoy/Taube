import type { StatementResult } from '../../shared/types';
import { quoteIdentifier } from '../editor/completion';
import type { EditableStatement, GridCopyFormat } from './gridTypes';
import {
  addGridRow,
  gridCellValue,
  gridValueText,
  type GridDisplayRow,
  type GridDraft,
  type GridValue,
} from './gridDrafts';
import { gridClipboardText } from './gridSelection';

export interface CopyFormatContext {
  columns?: StatementResult['columns'];
  editable?: EditableStatement | null;
}

export function copyFormatLabel(format: GridCopyFormat): string {
  switch (format) {
    case 'tsv':
      return 'TSV';
    case 'csv':
      return 'CSV';
    case 'sql-insert':
      return 'SQL INSERT';
    case 'sql-update':
      return 'SQL UPDATE';
    case 'sql-in':
      return 'SQL IN (...)';
    case 'markdown':
      return 'Markdown';
    case 'json':
      return 'JSON';
    case 'ndjson':
      return 'NDJSON';
  }
}

function sqlLiteral(cell: GridValue): string {
  if (cell.kind === 'null') return 'NULL';
  if (cell.kind === 'default') return 'DEFAULT';
  const text = cell.value;
  if (/[\\\r\n]/.test(text)) {
    const escaped = text
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "''")
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
    return `E'${escaped}'`;
  }
  return `'${text.replace(/'/g, "''")}'`;
}

function tableReference(editable?: EditableStatement | null): string {
  if (!editable) return quoteIdentifier('table_name');
  return `${quoteIdentifier(editable.schema)}.${quoteIdentifier(editable.table)}`;
}

function uniqueKeys(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name}_${count}`;
  });
}

function escapeMarkdownText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function formatMarkdownCell(cell: GridValue): string {
  if (cell.kind === 'null') return '*NULL*';
  return escapeMarkdownText(gridValueText(cell));
}

function rowToJsonObject(keys: string[], row: GridValue[]): Record<string, string | null> {
  const obj: Record<string, string | null> = {};
  keys.forEach((key, index) => {
    const cell = row[index];
    obj[key] = cell.kind === 'null' ? null : gridValueText(cell);
  });
  return obj;
}

export function buildSelectedText(
  selectedRows: GridDisplayRow[],
  selectedColumns: number[],
  draft: GridDraft,
  statementRows: StatementResult['rows'],
  copyFormat: GridCopyFormat,
  context?: CopyFormatContext,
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
  if (
    (copyFormat === 'tsv' || copyFormat === 'csv') &&
    values.length === 1 &&
    values[0].length === 1
  ) {
    const single = values[0][0];
    if (copyFormat === 'tsv' && /["\t\r\n]/.test(single)) return gridClipboardText(values);
    return single;
  }
  if (copyFormat === 'csv') {
    return rawValues
      .map((row) =>
        row
          .map((cell) =>
            cell.kind === 'null' ? '' : `"${gridValueText(cell).replace(/"/g, '""')}"`,
          )
          .join(','),
      )
      .join('\r\n');
  }
  if (copyFormat === 'tsv') return gridClipboardText(values);

  const columnNames = selectedColumns.map(
    (index) => context?.columns?.[index]?.name ?? `column_${index + 1}`,
  );
  if (copyFormat === 'sql-insert') {
    const target = tableReference(context?.editable);
    const cols = columnNames.map((name) => quoteIdentifier(name)).join(', ');
    return rawValues
      .map((row) => `INSERT INTO ${target} (${cols}) VALUES (${row.map(sqlLiteral).join(', ')});`)
      .join('\n');
  }
  if (copyFormat === 'sql-update') {
    const target = tableReference(context?.editable);
    const pkIndices =
      context?.editable?.columns
        .map((col, index) => (col.primaryKey ? index : -1))
        .filter((index) => index >= 0) ?? [];
    const keyColumns = pkIndices.length ? pkIndices : selectedColumns.slice(0, 1);
    return selectedRows
      .map((row, rowIndex) => {
        const setPairs = selectedColumns
          .filter((col) => !keyColumns.includes(col) || selectedColumns.length === 1)
          .map((col) => {
            const name = context?.columns?.[col]?.name ?? `column_${col + 1}`;
            const val = rawValues[rowIndex][selectedColumns.indexOf(col)];
            return `${quoteIdentifier(name)} = ${sqlLiteral(val)}`;
          });
        const wherePairs = keyColumns.map((col) => {
          const name = context?.columns?.[col]?.name ?? `column_${col + 1}`;
          const val = gridCellValue(draft, row, col, statementRows);
          return val.kind === 'null'
            ? `${quoteIdentifier(name)} IS NULL`
            : `${quoteIdentifier(name)} = ${sqlLiteral(val)}`;
        });
        return `UPDATE ${target} SET ${setPairs.join(', ')} WHERE ${wherePairs.join(' AND ')};`;
      })
      .join('\n');
  }
  if (copyFormat === 'sql-in') {
    if (selectedColumns.length <= 1) {
      const literals = rawValues.map((row) => sqlLiteral(row[0]));
      return `(${literals.join(', ')})`;
    }
    const tuples = rawValues.map((row) => `(${row.map(sqlLiteral).join(', ')})`);
    return `(${tuples.join(', ')})`;
  }
  if (copyFormat === 'markdown') {
    const header = `| ${columnNames.map((name) => escapeMarkdownText(name)).join(' | ')} |`;
    const divider = `| ${columnNames.map(() => '---').join(' | ')} |`;
    const body = rawValues.map((row) => `| ${row.map(formatMarkdownCell).join(' | ')} |`);
    return [header, divider, ...body].join('\n');
  }
  const keys = uniqueKeys(columnNames);
  const objects = rawValues.map((row) => rowToJsonObject(keys, row));
  if (copyFormat === 'json') return JSON.stringify(objects, null, 2);
  return objects.map((obj) => JSON.stringify(obj)).join('\n');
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
