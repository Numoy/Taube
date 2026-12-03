import type { StatementResult } from '../../shared/types';
export function displayValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
export function toCsv(result: StatementResult): string {
  const cell = (value: unknown) =>
    '"' + (value == null ? '' : displayValue(value)).replaceAll('"', '""') + '"';
  return [
    result.columns.map((column) => cell(column.name)).join(','),
    ...result.rows.map((row) => row.map(cell).join(',')),
  ].join('\r\n');
}
