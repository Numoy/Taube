import type { StatementResult } from '../../shared/types';
import { parseStatNumber } from './gridStats';

export type ChartKind = 'bar' | 'line' | 'scatter' | 'histogram';
export type ChartAggregation = 'none' | 'sum' | 'avg' | 'count';

export interface ChartPoint {
  label: string;
  x: number;
  y: number;
  rowIndex: number | null;
}

export interface ChartSeries {
  kind: ChartKind;
  xLabel: string;
  yLabel: string;
  points: ChartPoint[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  skipped: number;
}

export interface ChartColumnClassification {
  numericColumns: number[];
  categoryColumns: number[];
  defaultX: number;
  defaultY: number;
}

function cellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : String(value);
}

export function classifyChartColumns(
  statement: StatementResult,
  rows: unknown[][],
): ChartColumnClassification {
  const numericColumns: number[] = [];
  const categoryColumns: number[] = [];
  const sample = rows.slice(0, 200);

  statement.columns.forEach((column, index) => {
    const type = (column.dataType ?? '').toLowerCase();
    const numericByType =
      /\b(int|int2|int4|int8|smallint|integer|bigint|numeric|decimal|real|double|float|money)\b/.test(
        type,
      );
    let nonNull = 0;
    let numeric = 0;
    for (const row of sample) {
      const text = cellText(row[index]);
      if (text === null) continue;
      nonNull += 1;
      if (parseStatNumber(text) !== null) numeric += 1;
    }
    if (numericByType || (nonNull > 0 && numeric / nonNull >= 0.8)) numericColumns.push(index);
    else categoryColumns.push(index);
  });

  const defaultX = categoryColumns[0] ?? 0;
  const defaultY =
    numericColumns.find((index) => index !== defaultX) ??
    numericColumns[0] ??
    (statement.columns.length > 1 ? 1 : 0);

  return { numericColumns, categoryColumns, defaultX, defaultY };
}

export function buildChartSeries(input: {
  statement: StatementResult;
  rows: unknown[][];
  kind: ChartKind;
  xColumn: number;
  yColumn: number;
  aggregation: ChartAggregation;
  bins?: number;
  maxPoints?: number;
}): ChartSeries {
  const { statement, rows, kind, xColumn, yColumn, aggregation } = input;
  const maxPoints = input.maxPoints ?? 500;
  const xLabel = statement.columns[xColumn]?.name ?? 'X';
  const yLabel =
    kind === 'histogram'
      ? 'Count'
      : aggregation === 'count'
        ? 'Count'
        : (statement.columns[yColumn]?.name ?? 'Y');

  if (kind === 'histogram') {
    const values: number[] = [];
    let skipped = 0;
    for (const row of rows) {
      const text = cellText(row[yColumn]);
      const parsed = text === null ? null : parseStatNumber(text);
      if (parsed === null) skipped += 1;
      else values.push(parsed);
    }
    if (!values.length) {
      return {
        kind,
        xLabel: statement.columns[yColumn]?.name ?? 'Value',
        yLabel: 'Count',
        points: [],
        minX: 0,
        maxX: 1,
        minY: 0,
        maxY: 1,
        skipped,
      };
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const binCount = Math.max(3, Math.min(24, input.bins ?? Math.ceil(Math.sqrt(values.length))));
    const span = max - min || 1;
    const width = span / binCount;
    const counts = new Array<number>(binCount).fill(0);
    for (const value of values) {
      const index = Math.min(binCount - 1, Math.floor((value - min) / width));
      counts[index] += 1;
    }
    const points: ChartPoint[] = counts.map((count, index) => {
      const start = min + index * width;
      const end = start + width;
      return {
        label: `${Number(start.toFixed(2))}–${Number(end.toFixed(2))}`,
        x: index,
        y: count,
        rowIndex: null,
      };
    });
    return {
      kind,
      xLabel: statement.columns[yColumn]?.name ?? 'Value',
      yLabel: 'Count',
      points,
      minX: 0,
      maxX: Math.max(1, points.length - 1),
      minY: 0,
      maxY: Math.max(1, ...counts),
      skipped,
    };
  }

  if (kind === 'scatter') {
    const points: ChartPoint[] = [];
    let skipped = 0;
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const xText = cellText(rows[rowIndex][xColumn]);
      const yText = cellText(rows[rowIndex][yColumn]);
      const x = xText === null ? null : parseStatNumber(xText);
      const y = yText === null ? null : parseStatNumber(yText);
      if (x === null || y === null) {
        skipped += 1;
        continue;
      }
      if (points.length < maxPoints) {
        points.push({ label: `${xText}, ${yText}`, x, y, rowIndex });
      }
    }
    return finalizeBounds(kind, xLabel, yLabel, points, skipped, false);
  }

  if (aggregation !== 'none') {
    const groups = new Map<string, { sum: number; count: number; firstRow: number }>();
    let skipped = 0;
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const label = cellText(rows[rowIndex][xColumn]) ?? 'NULL';
      const existing = groups.get(label);
      if (aggregation === 'count') {
        if (existing) existing.count += 1;
        else groups.set(label, { sum: 1, count: 1, firstRow: rowIndex });
        continue;
      }
      const yText = cellText(rows[rowIndex][yColumn]);
      const y = yText === null ? null : parseStatNumber(yText);
      if (y === null) {
        skipped += 1;
        continue;
      }
      if (existing) {
        existing.sum += y;
        existing.count += 1;
      } else {
        groups.set(label, { sum: y, count: 1, firstRow: rowIndex });
      }
    }
    const points: ChartPoint[] = [];
    let index = 0;
    for (const [label, group] of groups) {
      if (points.length >= maxPoints) break;
      const y =
        aggregation === 'count'
          ? group.count
          : aggregation === 'avg'
            ? group.sum / group.count
            : group.sum;
      points.push({ label, x: index, y, rowIndex: group.firstRow });
      index += 1;
    }
    return finalizeBounds(kind, xLabel, yLabel, points, skipped, kind === 'bar');
  }

  const points: ChartPoint[] = [];
  let skipped = 0;
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const label = cellText(rows[rowIndex][xColumn]) ?? `#${rowIndex + 1}`;
    const yText = cellText(rows[rowIndex][yColumn]);
    const y = yText === null ? null : parseStatNumber(yText);
    if (y === null) {
      skipped += 1;
      continue;
    }
    if (points.length < maxPoints) {
      points.push({ label, x: points.length, y, rowIndex });
    }
  }
  return finalizeBounds(kind, xLabel, yLabel, points, skipped, kind === 'bar');
}

function finalizeBounds(
  kind: ChartKind,
  xLabel: string,
  yLabel: string,
  points: ChartPoint[],
  skipped: number,
  includeZeroY: boolean,
): ChartSeries {
  if (!points.length) {
    return { kind, xLabel, yLabel, points, minX: 0, maxX: 1, minY: 0, maxY: 1, skipped };
  }
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  let minY = Math.min(...ys);
  let maxY = Math.max(...ys);
  if (includeZeroY) {
    minY = Math.min(0, minY);
    maxY = Math.max(0, maxY);
  }
  if (minY === maxY) {
    minY -= 1;
    maxY += 1;
  }
  let minX = Math.min(...xs);
  let maxX = Math.max(...xs);
  if (minX === maxX) {
    minX -= 1;
    maxX += 1;
  }
  return { kind, xLabel, yLabel, points, minX, maxX, minY, maxY, skipped };
}
