import type { StatementResult } from '../../shared/types';
import { gridCellValue, gridValueText, type GridDisplayRow, type GridDraft } from './gridDrafts';

export interface ValueFrequency {
  value: string;
  count: number;
  percent: number;
}

export interface ColumnStats {
  columnIndex: number;
  columnName: string;
  dataType?: string;
  total: number;
  nonNull: number;
  nullCount: number;
  nullPercent: number;
  distinctCount: number;
  numericCount: number;
  min: number | null;
  max: number | null;
  sum: number | null;
  mean: number | null;
  median: number | null;
  minLength: number | null;
  maxLength: number | null;
  topValues: ValueFrequency[];
}

export interface SelectionQuickStats {
  cellCount: number;
  nonNullCount: number;
  nullCount: number;
  distinctCount: number;
  numericCount: number;
  sum: number | null;
  mean: number | null;
  min: number | null;
  max: number | null;
}

const NUMERIC_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function parseStatNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || !NUMERIC_PATTERN.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

export function formatStatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) return value.toLocaleString();
  const abs = Math.abs(value);
  if (abs >= 1_000_000 || (abs > 0 && abs < 0.0001)) return value.toExponential(3);
  return Number(value.toFixed(4)).toLocaleString();
}

export function computeColumnStats(
  statement: StatementResult,
  rows: GridDisplayRow[],
  draft: GridDraft,
  columnIndex: number,
  topLimit = 6,
): ColumnStats {
  const column = statement.columns[columnIndex];
  let nonNull = 0;
  let nullCount = 0;
  let minLength: number | null = null;
  let maxLength: number | null = null;
  const frequencies = new Map<string, number>();
  const numbers: number[] = [];

  for (const row of rows) {
    if (row.deleted) continue;
    const cell = gridCellValue(draft, row, columnIndex, statement.rows);
    if (cell.kind === 'null') {
      nullCount += 1;
      continue;
    }
    const text = cell.kind === 'default' ? 'DEFAULT' : gridValueText(cell);
    nonNull += 1;
    minLength = minLength === null ? text.length : Math.min(minLength, text.length);
    maxLength = maxLength === null ? text.length : Math.max(maxLength, text.length);
    frequencies.set(text, (frequencies.get(text) ?? 0) + 1);
    if (cell.kind === 'value') {
      const numeric = parseStatNumber(text);
      if (numeric !== null) numbers.push(numeric);
    }
  }

  const total = nonNull + nullCount;
  const nullPercent = total > 0 ? (nullCount / total) * 100 : 0;
  let min: number | null = null;
  let max: number | null = null;
  let sum: number | null = null;
  let mean: number | null = null;
  let median: number | null = null;

  if (numbers.length > 0) {
    numbers.sort((a, b) => a - b);
    min = numbers[0];
    max = numbers[numbers.length - 1];
    sum = numbers.reduce((acc, item) => acc + item, 0);
    mean = sum / numbers.length;
    const middle = Math.floor(numbers.length / 2);
    median =
      numbers.length % 2 === 1 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
  }

  const topValues = [...frequencies.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topLimit)
    .map(([value, count]) => ({
      value,
      count,
      percent: nonNull > 0 ? (count / nonNull) * 100 : 0,
    }));

  return {
    columnIndex,
    columnName: column?.name ?? '',
    dataType: column?.dataType,
    total,
    nonNull,
    nullCount,
    nullPercent,
    distinctCount: frequencies.size,
    numericCount: numbers.length,
    min,
    max,
    sum,
    mean,
    median,
    minLength,
    maxLength,
    topValues,
  };
}

export function computeSelectionStats(
  statement: StatementResult,
  selectedRows: GridDisplayRow[],
  selectedColumns: number[],
  draft: GridDraft,
): SelectionQuickStats {
  let cellCount = 0;
  let nonNullCount = 0;
  let nullCount = 0;
  const distinct = new Set<string>();
  let numericCount = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;

  for (const row of selectedRows) {
    if (row.deleted) continue;
    for (const column of selectedColumns) {
      cellCount += 1;
      const cell = gridCellValue(draft, row, column, statement.rows);
      if (cell.kind === 'null') {
        nullCount += 1;
        continue;
      }
      nonNullCount += 1;
      const text = cell.kind === 'default' ? 'DEFAULT' : gridValueText(cell);
      distinct.add(text);
      if (cell.kind === 'value') {
        const parsed = parseStatNumber(text);
        if (parsed !== null) {
          numericCount += 1;
          sum += parsed;
          if (parsed < min) min = parsed;
          if (parsed > max) max = parsed;
        }
      }
    }
  }

  return {
    cellCount,
    nonNullCount,
    nullCount,
    distinctCount: distinct.size,
    numericCount,
    sum: numericCount > 0 ? sum : null,
    mean: numericCount > 0 ? sum / numericCount : null,
    min: numericCount > 0 ? min : null,
    max: numericCount > 0 ? max : null,
  };
}
