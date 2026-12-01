import { describe, expect, it } from 'vitest';
import type { GridColumn } from '../src/shared/types';
import { parseGridImport, validateGridImport } from '../src/renderer/gridImport';
import { gridArrayLiteral, normalizeGridInput, parseGridArray, validateGridValue } from '../src/renderer/gridCellTypes';

const column = (dataType: string, extra: Partial<GridColumn> = {}): GridColumn => ({ name: 'value', nullable: true, generated: false, hasDefault: false, primaryKey: false, dataType, ...extra });

describe('grid import validation', () => {
  it('preserves embedded newlines, escaped quotes, empty strings and quoted sentinels', () => {
    const rows = parseGridImport('\uFEFFid,text,optional\r\n1,"a, b\n""quoted""",\r\n2,"\\N",\\N\r\n', ',');
    expect(rows).toHaveLength(3);
    expect(rows[1][1].text).toBe('a, b\n"quoted"');
    const result = validateGridImport(rows.slice(1), [0, 1, 2], [column('integer'), column('text'), column('text')], '\\N', 'DEFAULT');
    expect(result.errors).toEqual([]);
    expect(result.values[0][2].value).toEqual({ kind: 'value', value: '' });
    expect(result.values[1][1].value).toEqual({ kind: 'value', value: '\\N' });
    expect(result.values[1][2].value).toEqual({ kind: 'null' });
  });

  it('rejects malformed and ragged input without dropping rows', () => {
    for (const text of ['a,b\n1', 'a,b\n"unclosed,b', 'a,b\n"closed"tail,2', 'a,b\nnot"quoted,2']) expect(() => parseGridImport(text, ',')).toThrow();
    expect(parseGridImport('a\tb\r1\t2\r', '\t')).toHaveLength(2);
  });

  it('can import CSV export nulls without confusing quoted empty strings', () => {
    const result = validateGridImport(parseGridImport(',""', ','), [0, 1], [column('text'), column('text')], '', '', true);
    expect(result.errors).toEqual([]);
    expect(result.values[0].map(cell => cell.value)).toEqual([{ kind: 'null' }, { kind: 'value', value: '' }]);
  });

  it('reports each invalid row and prevents ambiguous column mapping', () => {
    const rows = parseGridImport('1,abc\n2,2147483648\n3,\\N', ',');
    const result = validateGridImport(rows, [-1, 0], [column('integer', { nullable: false })], '\\N', '');
    expect(result.errors).toHaveLength(3);
    expect(result.errors[0]).toContain('Row 1');
    expect(result.errors[2]).toContain('does not allow NULL');
    expect(validateGridImport(rows, [0, 0], [column('text')], '', '').errors[0]).toContain('only be mapped once');
    expect(validateGridImport(rows, [-1, -1], [column('text')], '', '').errors[0]).toContain('Map at least');
  });

  it('keeps literal DEFAULT distinct and normalizes array input before staging', () => {
    const rows = parseGridImport('DEFAULT\t"DEFAULT"\t[1,null,2]', '\t');
    const result = validateGridImport(rows, [0, 1, 2], [column('text'), column('text'), column('integer[]')], '\\N', 'DEFAULT');
    expect(result.errors).toEqual([]);
    expect(result.values[0].map(value => value.value)).toEqual([{ kind: 'default' }, { kind: 'value', value: 'DEFAULT' }, { kind: 'value', value: '{"1",NULL,"2"}' }]);
  });

  it('rejects row limits instead of silently truncating', () => {
    expect(() => parseGridImport(Array.from({ length: 5003 }, () => 'value').join('\n'), ',')).toThrow('5,000');
  });
});

describe('typed grid values', () => {
  it('validates JSON, integer ranges and enum members while preserving sentinel intents', () => {
    expect(validateGridValue(column('jsonb'), { kind: 'value', value: '{"x":}' })).toBeTruthy();
    expect(validateGridValue(column('jsonb'), { kind: 'value', value: 'null' })).toBeNull();
    expect(validateGridValue(column('bigint'), { kind: 'value', value: '9223372036854775807' })).toBeNull();
    expect(validateGridValue(column('bigint'), { kind: 'value', value: '9223372036854775808' })).toContain('range');
    expect(validateGridValue(column('status', { enumValues: ['open', 'closed'] }), { kind: 'value', value: 'missing' })).toContain('enum');
    expect(validateGridValue(column('integer'), { kind: 'value', value: '' })).toContain('whole number');
    expect(validateGridValue(column('integer'), { kind: 'default' })).toBeNull();
    expect(validateGridValue(column('text'), { kind: 'value', value: '' })).toBeNull();
  });

  it('round-trips PostgreSQL array escaping, NULL, dimensions and nested values', () => {
    const values = [['NULL', null, 'a,b'], ['"quoted"', 'back\\slash', '']];
    expect(parseGridArray(gridArrayLiteral(values))).toEqual(values);
    expect(parseGridArray('[0:1]={a,b}')).toEqual(['a', 'b']);
    expect(parseGridArray('{ "NULL" , N\\ULL , NULL }')).toEqual(['NULL', 'NULL', null]);
    expect(parseGridArray('{ }')).toEqual([]);
    expect(normalizeGridInput(column('text[]'), '["NULL",null,""]')).toBe('{"NULL",NULL,""}');
    expect(() => parseGridArray('[[1],[2,3]]')).toThrow('dimensions');
    expect(validateGridValue(column('integer[]'), { kind: 'value', value: '{1,bad}' })).toContain('Array element');
    expect(() => parseGridArray('{"open}')).toThrow('Unclosed');
    expect(() => parseGridArray('{a,}')).toThrow('empty');
  });

  it('checks temporal ranges without converting a specified time zone or the original text', () => {
    for (const value of ['2024-02-29', '2026-11-12 10:00:00+02', '2026-11-12T10:00:00.123456Z']) expect(validateGridValue(column('timestamp with time zone'), { kind: 'value', value })).toBeNull();
    expect(validateGridValue(column('date'), { kind: 'value', value: '2026-02-29' })).toContain('does not exist');
    expect(validateGridValue(column('date'), { kind: 'value', value: '2026-11-31' })).toContain('does not exist');
    expect(validateGridValue(column('time without time zone'), { kind: 'value', value: '25:00' })).toContain('range');
    expect(validateGridValue(column('timestamp with time zone'), { kind: 'value', value: '2026-11-12 10:00+16' })).toContain('offset');
    expect(normalizeGridInput(column('timestamp with time zone'), '2026-11-12 10:00:00+02')).toBe('2026-11-12 10:00:00+02');
  });
});
