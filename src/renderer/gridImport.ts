import type { GridColumn, GridValue } from '../shared/types';
import { normalizeGridInput, validateGridValue } from './gridCellTypes';

export interface GridImportCell { text: string; quoted: boolean }
export const gridImportByteLimit = 32 * 1024 * 1024;
export const gridImportRowLimit = 5000;

export function parseGridImport(text: string, delimiter: string): GridImportCell[][] {
  if (new TextEncoder().encode(text).length > gridImportByteLimit) throw new Error('Import is limited to 32 MiB. Use PostgreSQL restore for larger files.');
  const source = text.replace(/^\uFEFF/, '');
  const rows: GridImportCell[][] = [];
  let row: GridImportCell[] = [], value = '', quoted = false, closed = false, inside = false;
  let cells = 0;
  const push = () => {
    if (++cells > 500000) throw new Error('Import is limited to 500,000 fields. Split the file or use PostgreSQL restore. No rows were imported.');
    row.push({ text: value, quoted }); value = ''; quoted = false; closed = false;
  };
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (inside) {
      if (character === '"') { if (source[index + 1] === '"') { value += '"'; index++; } else { inside = false; closed = true; } }
      else value += character;
    } else if (character === delimiter) push();
    else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index++;
      push(); rows.push(row); row = [];
      if (rows.length > gridImportRowLimit + 1) throw new Error('Import is limited to 5,000 rows. Split the file or use PostgreSQL restore.');
    } else if (character === '"' && !value && !closed) { inside = true; quoted = true; }
    else if (closed || character === '"') throw new Error(`Unexpected quotation mark or text after a quoted field on row ${rows.length + 1}.`);
    else value += character;
  }
  if (inside) throw new Error('The imported text has an unclosed quoted value.');
  if (value || quoted || row.length || source && !/[\r\n]$/.test(source)) { push(); rows.push(row); }
  if (rows.some(row => row.length !== rows[0].length)) throw new Error('Rows have different numbers of fields. Check the delimiter and quoted values. No rows were imported.');
  if (!rows.length) throw new Error('There are no rows to import.');
  return rows;
}

export function validateGridImport(rows: GridImportCell[][], mapping: number[], columns: GridColumn[], nullMarker: string, defaultMarker: string, emptyAsNull = false) {
  const errors: string[] = [];
  const mapped = mapping.filter(index => index >= 0);
  if (!mapped.length) errors.push('Map at least one source column.');
  if (new Set(mapped).size !== mapped.length) errors.push('Each destination column can only be mapped once.');
  if (rows.length > gridImportRowLimit) errors.push('Import is limited to 5,000 rows. No rows were imported.');
  if (nullMarker && nullMarker === defaultMarker) errors.push('NULL and DEFAULT markers must be different.');
  const values = rows.map((row, rowIndex) => row.flatMap((cell, sourceIndex) => {
    const column = mapping[sourceIndex];
    if (column == null || column < 0) return [];
    const metadata = columns[column];
    if (!metadata || metadata.generated) { errors.push(`Row ${rowIndex + 1}: destination column is read-only.`); return []; }
    let value: GridValue;
    try {
      value = !cell.quoted && (emptyAsNull && !cell.text || nullMarker && cell.text === nullMarker) ? { kind: 'null' } : !cell.quoted && defaultMarker && cell.text === defaultMarker ? { kind: 'default' } : { kind: 'value', value: normalizeGridInput(metadata, cell.text) };
      const error = validateGridValue(metadata, value);
      if (error) errors.push(`Row ${rowIndex + 1}, ${metadata.name}: ${error}`);
    } catch (error) { errors.push(`Row ${rowIndex + 1}, ${metadata.name}: ${error instanceof Error ? error.message : String(error)}`); return []; }
    return [{ column, value }];
  }));
  return { values, errors };
}
