import type { GridColumn, GridValue, StatementResult } from '../../shared/types';
import { normalizeGridInput, validateGridValue } from './gridCellTypes';
import { recordGridCellChange, type GridDisplayRow, type GridDraft } from './gridDrafts';

export interface GridImportCell {
  text: string;
  quoted: boolean;
}
export const gridImportByteLimit = 32 * 1024 * 1024;
export const gridImportRowLimit = 5000;

export interface GridPasteTarget {
  available: number;
  rowAt(offset: number): GridDisplayRow | undefined;
}

export function gridPasteTarget(page: readonly GridDisplayRow[], start: number): GridPasteTarget {
  return { available: page.length - start, rowAt: (offset) => page[start + offset] };
}

export function stageGridImport(
  draft: GridDraft,
  values: { column: number; value: GridValue }[][],
  owner: StatementResult,
  current: StatementResult,
  target: GridPasteTarget | 'append' | undefined,
): GridDraft | string {
  if (owner !== current)
    return 'The result changed. Select a destination and paste or import again.';
  if (target === 'append') {
    const added = values.map((fields, index) => {
      const cells: GridValue[] = Array.from({ length: owner.columns.length }, () => ({
        kind: 'default',
      }));
      for (const { column, value } of fields) cells[column] = value;
      return { id: `new-${draft.nextId + index}`, cells };
    });
    return {
      ...draft,
      nextId: draft.nextId + added.length,
      inserted: [...draft.inserted, ...added],
    };
  }

  const changedTarget =
    'The destination rows changed or include a deleted row. Choose another selection.';
  if (!target || values.length > target.available) return changedTarget;
  const updated = { ...draft.updated };
  const inserted = [...draft.inserted];
  const insertedIndices = new Map(inserted.map((row, index) => [row.id, index]));
  const deleted = new Set(draft.deleted);
  for (const [offset, fields] of values.entries()) {
    const row = target.rowAt(offset);
    if (!row) return changedTarget;
    if (row.sourceIndex === null) {
      const index = insertedIndices.get(row.id);
      if (index === undefined) return changedTarget;
      const cells = [...inserted[index].cells];
      for (const { column, value } of fields) cells[column] = value;
      inserted[index] = { ...inserted[index], cells };
    } else {
      const index = row.sourceIndex;
      const original = owner.rows[index];
      if (!original || deleted.has(index)) return changedTarget;
      const changes = { ...updated[index] };
      for (const { column, value } of fields)
        recordGridCellChange(changes, column, value, original[column]);
      if (Object.keys(changes).length) updated[index] = changes;
      else delete updated[index];
    }
  }
  return { ...draft, updated, inserted };
}

export function parseGridImport(text: string, delimiter: string): GridImportCell[][] {
  if (new TextEncoder().encode(text).length > gridImportByteLimit)
    throw new Error('Import is limited to 32 MiB. Use PostgreSQL restore for larger files.');
  const source = text.replace(/^\uFEFF/, '');
  const rows: GridImportCell[][] = [];
  let row: GridImportCell[] = [],
    value = '',
    quoted = false,
    closed = false,
    inside = false;
  let cells = 0;
  const push = () => {
    if (++cells > 500000)
      throw new Error(
        'Import is limited to 500,000 fields. Split the file or use PostgreSQL restore. No rows were imported.',
      );
    row.push({ text: value, quoted });
    value = '';
    quoted = false;
    closed = false;
  };
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (inside) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          value += '"';
          index++;
        } else {
          inside = false;
          closed = true;
        }
      } else value += character;
    } else if (character === delimiter) push();
    else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index++;
      push();
      rows.push(row);
      row = [];
      if (rows.length > gridImportRowLimit + 1)
        throw new Error(
          'Import is limited to 5,000 rows. Split the file or use PostgreSQL restore.',
        );
    } else if (character === '"' && !value && !closed) {
      inside = true;
      quoted = true;
    } else if (closed || character === '"')
      throw new Error(
        `Unexpected quotation mark or text after a quoted field on row ${rows.length + 1}.`,
      );
    else value += character;
  }
  if (inside) throw new Error('The imported text has an unclosed quoted value.');
  if (value || quoted || row.length || (source && !/[\r\n]$/.test(source))) {
    push();
    rows.push(row);
  }
  if (rows.some((row) => row.length !== rows[0].length))
    throw new Error(
      'Rows have different numbers of fields. Check the delimiter and quoted values. No rows were imported.',
    );
  if (!rows.length) throw new Error('There are no rows to import.');
  return rows;
}

export function validateGridImport(
  rows: GridImportCell[][],
  mapping: number[],
  columns: GridColumn[],
  nullMarker: string,
  defaultMarker: string,
  emptyAsNull = false,
) {
  const errors: string[] = [];
  const mapped = mapping.filter((index) => index >= 0);
  if (!mapped.length) errors.push('Map at least one source column.');
  if (new Set(mapped).size !== mapped.length)
    errors.push('Each destination column can only be mapped once.');
  if (rows.length > gridImportRowLimit)
    errors.push('Import is limited to 5,000 rows. No rows were imported.');
  if (nullMarker && nullMarker === defaultMarker)
    errors.push('NULL and DEFAULT markers must be different.');
  const values = rows.map((row, rowIndex) =>
    row.flatMap((cell, sourceIndex) => {
      const column = mapping[sourceIndex];
      if (column == null || column < 0) return [];
      const metadata = columns[column];
      if (!metadata || metadata.generated) {
        errors.push(`Row ${rowIndex + 1}: destination column is read-only.`);
        return [];
      }
      let value: GridValue;
      try {
        value =
          !cell.quoted && ((emptyAsNull && !cell.text) || (nullMarker && cell.text === nullMarker))
            ? { kind: 'null' }
            : !cell.quoted && defaultMarker && cell.text === defaultMarker
              ? { kind: 'default' }
              : { kind: 'value', value: normalizeGridInput(metadata, cell.text) };
        const error = validateGridValue(metadata, value);
        if (error) errors.push(`Row ${rowIndex + 1}, ${metadata.name}: ${error}`);
      } catch (error) {
        errors.push(
          `Row ${rowIndex + 1}, ${metadata.name}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
      return [{ column, value }];
    }),
  );
  return { values, errors };
}
