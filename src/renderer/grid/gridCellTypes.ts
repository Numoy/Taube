import { format, parseTree, type Node as JsonNode, type ParseError } from 'jsonc-parser';
import type { GridColumn, GridValue } from '../../shared/types';
import { findGridColumnExtension } from '../extensions/registry';

export function gridEditorKind(
  column: GridColumn,
): 'json' | 'array' | 'enum' | 'date' | 'time' | 'timestamp' | 'extension' | 'text' {
  const type = column.dataType?.toLowerCase() ?? '';
  if (type.endsWith('[]')) return 'array';
  if (column.enumValues?.length) return 'enum';
  if (findGridColumnExtension(column)?.cellEditor) return 'extension';
  if (/^(json|jsonb)$/.test(type)) return 'json';
  if (type === 'date') return 'date';
  if (/^timestamp/.test(type)) return 'timestamp';
  if (/^time\b/.test(type)) return 'time';
  return 'text';
}

type ArrayValue = string | number | boolean | null | ArrayValue[];
const arrayBounds = /^(?:\[\s*[+-]?\d+\s*:\s*[+-]?\d+\s*\]\s*)+=\s*/;
const arrayWhitespace = /[ \t\r\n\f\v]/;

export function gridArrayDelimiter(column: GridColumn): string {
  return column.arrayDelimiter ?? (column.dataType === 'box[]' ? ';' : ',');
}

function jsonArrayElements(array: JsonNode, source: string): ArrayValue[] {
  return (array.children ?? []).map((node) => {
    switch (node.type) {
      case 'array':
        return jsonArrayElements(node, source);
      case 'number':
        return source.slice(node.offset, node.offset + node.length);
      case 'string':
      case 'boolean':
      case 'null':
        return node.value;
      default:
        throw new Error('Array elements must be strings, numbers, booleans, null, or arrays.');
    }
  });
}

export function parseGridArray(text: string, delimiter = ','): ArrayValue[] {
  const trimmed = text.trim();
  const source = trimmed.replace(arrayBounds, '');
  if (source === trimmed && source.startsWith('[')) {
    const errors: ParseError[] = [];
    const array = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
    if (errors.length || array?.type !== 'array')
      throw new Error('Enter a valid JSON array or PostgreSQL array literal.');
    const values = jsonArrayElements(array, text);
    validateArrayShape(values);
    return values;
  }
  let index = 0;
  function read(): ArrayValue[] {
    if (source[index++] !== '{') throw new Error('Enter a JSON array or PostgreSQL array literal.');
    const values: ArrayValue[] = [];
    while (arrayWhitespace.test(source[index] ?? '')) index++;
    if (source[index] === '}') {
      index++;
      return values;
    }
    while (index < source.length) {
      while (arrayWhitespace.test(source[index] ?? '')) index++;
      if (source[index] === '{') values.push(read());
      else {
        let value = '';
        let quoted = false;
        let escaped = false;
        if (source[index] === '"') {
          quoted = true;
          index++;
          let closed = false;
          while (index < source.length) {
            const character = source[index++];
            if (character === '\\') {
              if (index >= source.length) throw new Error('Unclosed array escape.');
              escaped = true;
              value += source[index++];
            } else if (character === '"') {
              closed = true;
              break;
            } else value += character;
          }
          if (!closed) throw new Error('Unclosed quoted array value.');
        } else {
          let end = 0;
          while (index < source.length && source[index] !== delimiter && source[index] !== '}') {
            const character = source[index++];
            if (character === '\\') {
              if (index >= source.length) throw new Error('Unclosed array escape.');
              escaped = true;
              value += source[index++];
            } else if (['{', '"'].includes(character))
              throw new Error('Quote array values containing braces or quotation marks.');
            else value += character;
            if (!arrayWhitespace.test(character)) end = value.length;
          }
          value = value.slice(0, end);
          if (!value) throw new Error('Quote empty array values as "".');
        }
        values.push(!quoted && !escaped && value.toUpperCase() === 'NULL' ? null : value);
      }
      while (arrayWhitespace.test(source[index] ?? '')) index++;
      if (source[index] === '}') {
        index++;
        return values;
      }
      if (source[index++] !== delimiter)
        throw new Error(`Expected "${delimiter}" between array elements.`);
    }
    throw new Error('Unclosed array literal.');
  }
  const values = read();
  if (index !== source.length) throw new Error('Unexpected text after the array.');
  validateArrayShape(values);
  return values;
}

function validateArrayShape(values: ArrayValue[]): number[] {
  const shape = values.map((value) => (Array.isArray(value) ? validateArrayShape(value) : []));
  if (shape.some((value) => JSON.stringify(value) !== JSON.stringify(shape[0])))
    throw new Error('Every nested array must have the same dimensions.');
  return [values.length, ...(shape[0] ?? [])];
}

export function gridArrayLiteral(values: ArrayValue[], delimiter = ','): string {
  return `{${values.map((value) => (Array.isArray(value) ? gridArrayLiteral(value, delimiter) : value === null ? 'NULL' : `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)).join(delimiter)}}`;
}

export function normalizeGridInput(column: GridColumn, value: string): string {
  const kind = gridEditorKind(column);
  if (kind === 'extension') {
    return findGridColumnExtension(column)?.cellEditor?.normalizeInput?.(value, column) ?? value;
  }
  const source = value.trimStart();
  return kind === 'array' && source.startsWith('[') && !arrayBounds.test(source)
    ? gridArrayLiteral(parseGridArray(value), gridArrayDelimiter(column))
    : value;
}

export function formatGridJson(text: string, kind: 'array' | 'json', delimiter = ','): string {
  if (kind === 'array') {
    const source = text.trimStart();
    if (arrayBounds.test(source))
      throw new Error(
        'Formatting would discard the explicit array bounds. Edit this PostgreSQL array literal directly to preserve its bounds.',
      );
    const values = parseGridArray(text, delimiter);
    if (!source.startsWith('[')) return JSON.stringify(values, null, 2);
  } else {
    JSON.parse(text);
  }
  const edits = format(text, undefined, { insertSpaces: true, tabSize: 2, eol: '\n' });
  const parts: string[] = [];
  let offset = 0;
  for (const edit of edits) {
    parts.push(text.slice(offset, edit.offset), edit.content);
    offset = edit.offset + edit.length;
  }
  parts.push(text.slice(offset));
  return parts.join('');
}

function validateTemporal(kind: string, text: string): string | null {
  if (/^(now|today|tomorrow|yesterday|epoch|[+-]?infinity)$/i.test(text)) return null;
  const date = /^(\d{4,})-(\d{2})-(\d{2})/.exec(text);
  if (kind !== 'time') {
    if (!date) return 'Use an ISO date (YYYY-MM-DD), optionally followed by a time and time zone.';
    const year = Number(date[1]),
      month = Number(date[2]),
      day = Number(date[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    if (
      year < 1 ||
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
    )
      return 'The date does not exist.';
    if (kind === 'date')
      return text === date[0] ? null : 'Use YYYY-MM-DD for a date without a time.';
  }
  const clock = kind === 'time' ? text : text.slice(date![0].length).trim().replace(/^T/, '');
  if (!clock && kind === 'timestamp') return null;
  const time =
    /^(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,6})?)?(?:\s*(Z|[+-]\d{2}(?::?\d{2})?|[a-z_]+\/[a-z_/]+|[a-z]{2,5}))?$/i.exec(
      clock,
    );
  if (!time) return 'Use HH:MM[:SS[.ffffff]], with an optional time zone.';
  const hour = Number(time[1]),
    minute = Number(time[2]),
    second = Number(time[3] ?? 0);
  if (
    hour > 24 ||
    minute > 59 ||
    second > 59 ||
    (hour === 24 && (minute !== 0 || second !== 0 || Number(time[4] ?? 0) !== 0))
  )
    return 'The time is outside the valid range.';
  if (time[5]?.startsWith('+') || time[5]?.startsWith('-')) {
    const zone = time[5].slice(1).replace(':', '');
    if (Number(zone.slice(0, 2)) > 15 || Number(zone.slice(2) || 0) > 59)
      return 'The time-zone offset is outside the valid range.';
  }
  return null;
}

export function validateGridValue(column: GridColumn, value: GridValue): string | null {
  if (value.kind === 'null') return column.nullable ? null : 'This column does not allow NULL.';
  if (value.kind === 'default') return null;
  const text = value.value;
  if (text.includes('\0') || new TextEncoder().encode(text).length > 2_000_000)
    return 'A cell must be smaller than 2 MB and cannot contain a zero byte.';
  const type = column.dataType?.toLowerCase() ?? '';
  try {
    const kind = gridEditorKind(column);
    if (kind === 'json') JSON.parse(text);
    if (kind === 'extension') {
      return findGridColumnExtension(column)?.cellEditor?.validateValue?.(text, column) ?? null;
    }
    if (kind === 'array') {
      const values = parseGridArray(text, gridArrayDelimiter(column));
      const element = {
        ...column,
        nullable: true,
        dataType: type.slice(0, -2),
        enumValues: undefined,
      };
      const check = (value: ArrayValue): string | null =>
        Array.isArray(value)
          ? (value.map(check).find(Boolean) ?? null)
          : validateGridValue(
              element,
              value === null ? { kind: 'null' } : { kind: 'value', value: String(value) },
            );
      const failure = values.map(check).find(Boolean);
      if (failure) return `Array element: ${failure}`;
    }
    if (kind === 'enum' && !column.enumValues?.includes(text))
      return 'Choose a value from the enum list.';
    const integer = /^(smallint|integer|bigint|int2|int4|int8|serial|bigserial|smallserial)$/.test(
      type,
    );
    if (integer) {
      if (!/^[+-]?\d+$/.test(text)) return 'Enter a whole number.';
      const bits = /^(smallint|int2|smallserial)$/.test(type)
        ? 16n
        : /^(bigint|int8|bigserial)$/.test(type)
          ? 64n
          : 32n;
      const number = BigInt(text),
        limit = 1n << (bits - 1n);
      if (number < -limit || number >= limit) return `The value is outside the ${type} range.`;
    }
    if (
      /^(numeric|decimal|real|double precision|float4|float8)(\(|$)/.test(type) &&
      !/^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|infinity|nan)$/i.test(text)
    )
      return 'Enter a number.';
    if (/^(boolean|bool)$/.test(type) && !/^(true|false|t|f|yes|no|y|n|on|off|1|0)$/i.test(text))
      return 'Enter true or false.';
    if (
      type === 'uuid' &&
      !/^(?:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}|[a-f\d]{32})$/i.test(text)
    )
      return 'Enter a UUID.';
    if (['date', 'time', 'timestamp'].includes(kind)) return validateTemporal(kind, text.trim());
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid value.';
  }
}
