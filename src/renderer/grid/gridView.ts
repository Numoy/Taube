import type { ResultColumn } from '../../shared/types';
import type { GridDisplayRow } from './gridDrafts';

export interface GridSort {
  column: number;
  direction: 'ascending' | 'descending';
}
const numericTypes = new Set([20, 21, 23, 26, 700, 701, 1700]);
const timestampTypes = new Set([1082, 1114, 1184]);
const textOrder = new Intl.Collator('en', { sensitivity: 'variant' });

function decimal(value: string) {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match || !(match[2] || match[3])) return null;
  const exponent = Number(match[4] ?? 0) - (match[3]?.length ?? 0);
  if (!Number.isSafeInteger(exponent)) return null;
  const digits = (match[2] + (match[3] ?? '')).replace(/^0+/, '') || '0';
  return { sign: digits === '0' ? 0 : match[1] === '-' ? -1 : 1, digits, exponent };
}

function compareNumbers(left: string, right: string): number | null {
  const special = (value: string) =>
    /^nan$/i.test(value)
      ? 3
      : /^\+?infinity$/i.test(value)
        ? 2
        : /^-infinity$/i.test(value)
          ? 0
          : 1;
  const leftSpecial = special(left),
    rightSpecial = special(right);
  if (leftSpecial !== rightSpecial) return leftSpecial - rightSpecial;
  if (leftSpecial !== 1) return 0;
  const a = decimal(left),
    b = decimal(right);
  if (!a || !b) return null;
  if (a.sign !== b.sign) return a.sign - b.sign;
  if (!a.sign) return 0;
  const magnitude = a.digits.length + a.exponent - b.digits.length - b.exponent;
  if (magnitude) return Math.sign(magnitude) * a.sign;
  const length = Math.max(a.digits.length, b.digits.length);
  const first = a.digits.padEnd(length, '0'),
    second = b.digits.padEnd(length, '0');
  return (first < second ? -1 : first > second ? 1 : 0) * a.sign;
}

export function compareGridValues(left: unknown, right: unknown, type: number): number {
  if (left == null || right == null) return left == null ? (right == null ? 0 : 1) : -1;
  const a = String(left),
    b = String(right);
  if (numericTypes.has(type)) {
    const comparison = compareNumbers(a, b);
    if (comparison !== null) return comparison;
  }
  if (type === 16) {
    const boolean = (value: string) =>
      /^(true|t|1)$/i.test(value) ? 1 : /^(false|f|0)$/i.test(value) ? 0 : null;
    const first = boolean(a),
      second = boolean(b);
    if (first !== null && second !== null) return first - second;
  }
  if (timestampTypes.has(type)) {
    const first = Date.parse(a),
      second = Date.parse(b);
    if (Number.isFinite(first) && Number.isFinite(second)) {
      if (first !== second) return first - second;
      const fraction = (value: string) => /\d{2}:\d{2}:\d{2}\.(\d+)/.exec(value)?.[1] ?? '';
      const leftFraction = fraction(a),
        rightFraction = fraction(b);
      const length = Math.max(leftFraction.length, rightFraction.length);
      const leftDigits = leftFraction.padEnd(length, '0'),
        rightDigits = rightFraction.padEnd(length, '0');
      return leftDigits < rightDigits ? -1 : leftDigits > rightDigits ? 1 : 0;
    }
  }
  return textOrder.compare(a, b);
}

export function changeGridSort(
  current: GridSort[],
  column: number,
  direction: GridSort['direction'] | null,
  additive = false,
): GridSort[] {
  if (direction === null) return current.filter((item) => item.column !== column);
  if (!additive) return [{ column, direction }];
  const existing = current.findIndex((item) => item.column === column);
  return existing < 0
    ? [...current, { column, direction }]
    : current.map((item, index) => (index === existing ? { column, direction } : item));
}

export function sortGridRows(
  displayed: GridDisplayRow[],
  values: unknown[][],
  columns: ResultColumn[],
  order: GridSort[],
): GridDisplayRow[] {
  if (!order.length) return displayed;
  return displayed
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (a.row.inserted || b.row.inserted)
        return a.row.inserted ? (b.row.inserted ? a.index - b.index : 1) : -1;
      for (const sort of order) {
        const left = values[a.row.sourceIndex!][sort.column],
          right = values[b.row.sourceIndex!][sort.column];
        const comparison = compareGridValues(left, right, columns[sort.column]?.dataTypeId ?? 25);
        if (comparison)
          return left == null || right == null
            ? comparison
            : comparison * (sort.direction === 'ascending' ? 1 : -1);
      }
      return a.index - b.index;
    })
    .map((item) => item.row);
}
