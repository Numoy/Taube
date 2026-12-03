import { describe, expect, it } from 'vitest';
import type { GridColumn, StatementResult } from '../../src/shared/types';
import {
  gridPasteTarget,
  parseGridImport,
  stageGridImport,
  validateGridImport,
} from '../../src/renderer/grid/gridImport';
import {
  addGridRow,
  deleteGridRows,
  emptyGridDraft,
  gridDisplayRows,
  setGridCell,
} from '../../src/renderer/grid/gridDrafts';
import {
  formatGridJson,
  gridArrayLiteral,
  normalizeGridInput,
  parseGridArray,
  validateGridValue,
} from '../../src/renderer/grid/gridCellTypes';

const column = (dataType: string, extra: Partial<GridColumn> = {}): GridColumn => ({
  name: 'value',
  nullable: true,
  generated: false,
  hasDefault: false,
  primaryKey: false,
  dataType,
  ...extra,
});

describe('staging grid imports', () => {
  const field = (column: number, value: string) => ({
    column,
    value: { kind: 'value' as const, value },
  });

  function statement(rows: unknown[][], width: number): StatementResult {
    return {
      command: 'SELECT',
      columns: Array.from({ length: width }, (_, index) => ({
        name: String(index),
        dataTypeId: 25,
      })),
      rows,
      rowCount: rows.length,
      truncated: false,
    };
  }

  it('rejects replace and append when another statement occupies the same result slot', () => {
    const owner = statement([['original']], 1);
    const replacement = { ...owner, rows: [['replacement']] };
    const draft = emptyGridDraft();
    const target = gridPasteTarget(gridDisplayRows(owner.rows, draft), 0);
    for (const destination of [target, 'append' as const]) {
      expect(
        stageGridImport(draft, [[field(0, 'pasted')]], owner, replacement, destination),
      ).toContain('result changed');
    }
    expect(draft).toEqual(emptyGridDraft());
  });

  it('reads no destination rows to preview and visits each pasted row once on a large page', () => {
    const draft = emptyGridDraft();
    const rows = Array.from({ length: 20000 }, (_, index) => [index, 'original']);
    function trackRowReads<T>(items: T[]) {
      let reads = 0;
      const observed = new Proxy(items, {
        get(array, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
          return Reflect.get(array, key, receiver);
        },
      });
      return { observed, reads: () => reads };
    }
    const visible = trackRowReads(gridDisplayRows(rows, draft).reverse());
    const originals = trackRowReads(rows);
    const source = statement(originals.observed, 2);
    const target = gridPasteTarget(visible.observed, 10);
    expect(target.available).toBe(19990);
    expect(visible.reads()).toBe(0);
    for (const count of [2, 5000]) {
      const readsBefore = visible.reads();
      const values = Array.from({ length: count }, (_, index) => [field(1, String(index))]);
      const result = stageGridImport(draft, values, source, source, target);
      if (typeof result === 'string') throw new Error(result);
      expect(visible.reads() - readsBefore).toBe(count);
      expect(originals.reads() - readsBefore).toBe(count);
      expect(Object.keys(result.updated)).toHaveLength(count);
      expect(result.updated[19989][1]).toEqual(field(1, '0').value);
      expect(result.updated[19990 - count][1]).toEqual(field(1, String(count - 1)).value);
    }
  });

  it('merges pasted cells with the latest draft, reverts originals and keeps the prior draft intact', () => {
    const rows = [[null, 'old', 'untouched']];
    const source = statement(rows, 3);
    let draft = addGridRow(emptyGridDraft(), 3);
    const page = gridDisplayRows(rows, draft);
    const target = gridPasteTarget(page, 0);
    draft = setGridCell(draft, page[0], 0, field(0, 'before').value, rows);
    draft = setGridCell(draft, page[1], 2, field(2, 'keep').value, rows);
    const before = structuredClone(draft);
    const values = [
      [{ column: 0, value: { kind: 'null' as const } }, field(1, 'after')],
      [field(0, 'first'), field(1, 'second')],
    ];
    const result = stageGridImport(draft, values, source, source, target);
    expect(result).toEqual({
      ...draft,
      updated: { 0: { 1: field(1, 'after').value } },
      inserted: [
        { id: 'new-1', cells: ['first', 'second', 'keep'].map((value) => field(0, value).value) },
      ],
    });
    expect(draft).toEqual(before);
  });

  it('rejects the whole rectangle when a later target disappears or is marked for deletion', () => {
    const rows = [['first'], ['second']];
    const source = statement(rows, 1);
    const captured = addGridRow(emptyGridDraft(), 1);
    const page = gridDisplayRows(rows, captured);
    for (const id of ['row-1', 'new-1']) {
      const draft = deleteGridRows(captured, new Set([id]));
      const before = structuredClone(draft);
      const values = page.map(() => [field(0, 'replacement')]);
      expect(stageGridImport(draft, values, source, source, gridPasteTarget(page, 0))).toContain(
        'destination rows changed',
      );
      expect(draft).toEqual(before);
    }
  });
});

describe('grid import validation', () => {
  it('preserves embedded newlines, escaped quotes, empty strings and quoted sentinels', () => {
    const rows = parseGridImport(
      '\uFEFFid,text,optional\r\n1,"a, b\n""quoted""",\r\n2,"\\N",\\N\r\n',
      ',',
    );
    expect(rows).toHaveLength(3);
    expect(rows[1][1].text).toBe('a, b\n"quoted"');
    const result = validateGridImport(
      rows.slice(1),
      [0, 1, 2],
      [column('integer'), column('text'), column('text')],
      '\\N',
      'DEFAULT',
    );
    expect(result.errors).toEqual([]);
    expect(result.values[0][2].value).toEqual({ kind: 'value', value: '' });
    expect(result.values[1][1].value).toEqual({ kind: 'value', value: '\\N' });
    expect(result.values[1][2].value).toEqual({ kind: 'null' });
  });

  it('rejects malformed and ragged input without dropping rows', () => {
    for (const text of ['a,b\n1', 'a,b\n"unclosed,b', 'a,b\n"closed"tail,2', 'a,b\nnot"quoted,2'])
      expect(() => parseGridImport(text, ',')).toThrow();
    expect(parseGridImport('a\tb\r1\t2\r', '\t')).toHaveLength(2);
  });

  it('can import CSV export nulls without confusing quoted empty strings', () => {
    const result = validateGridImport(
      parseGridImport(',""', ','),
      [0, 1],
      [column('text'), column('text')],
      '',
      '',
      true,
    );
    expect(result.errors).toEqual([]);
    expect(result.values[0].map((cell) => cell.value)).toEqual([
      { kind: 'null' },
      { kind: 'value', value: '' },
    ]);
  });

  it('reports each invalid row and prevents ambiguous column mapping', () => {
    const rows = parseGridImport('1,abc\n2,2147483648\n3,\\N', ',');
    const result = validateGridImport(
      rows,
      [-1, 0],
      [column('integer', { nullable: false })],
      '\\N',
      '',
    );
    expect(result.errors).toHaveLength(3);
    expect(result.errors[0]).toContain('Row 1');
    expect(result.errors[2]).toContain('does not allow NULL');
    expect(validateGridImport(rows, [0, 0], [column('text')], '', '').errors[0]).toContain(
      'only be mapped once',
    );
    expect(validateGridImport(rows, [-1, -1], [column('text')], '', '').errors[0]).toContain(
      'Map at least',
    );
  });

  it('keeps literal DEFAULT distinct and normalizes array input before staging', () => {
    const rows = parseGridImport('DEFAULT\t"DEFAULT"\t[1,null,2]', '\t');
    const result = validateGridImport(
      rows,
      [0, 1, 2],
      [column('text'), column('text'), column('integer[]')],
      '\\N',
      'DEFAULT',
    );
    expect(result.errors).toEqual([]);
    expect(result.values[0].map((value) => value.value)).toEqual([
      { kind: 'default' },
      { kind: 'value', value: 'DEFAULT' },
      { kind: 'value', value: '{"1",NULL,"2"}' },
    ]);
  });

  it('rejects row limits instead of silently truncating', () => {
    expect(() =>
      parseGridImport(Array.from({ length: 5003 }, () => 'value').join('\n'), ','),
    ).toThrow('5,000');
  });
});

describe('typed grid values', () => {
  it('validates JSON, integer ranges and enum members while preserving sentinel intents', () => {
    expect(validateGridValue(column('jsonb'), { kind: 'value', value: '{"x":}' })).toBeTruthy();
    expect(validateGridValue(column('jsonb'), { kind: 'value', value: 'null' })).toBeNull();
    expect(
      validateGridValue(column('bigint'), { kind: 'value', value: '9223372036854775807' }),
    ).toBeNull();
    expect(
      validateGridValue(column('bigint'), { kind: 'value', value: '9223372036854775808' }),
    ).toContain('range');
    expect(
      validateGridValue(column('status', { enumValues: ['open', 'closed'] }), {
        kind: 'value',
        value: 'missing',
      }),
    ).toContain('enum');
    expect(validateGridValue(column('integer'), { kind: 'value', value: '' })).toContain(
      'whole number',
    );
    expect(validateGridValue(column('integer'), { kind: 'default' })).toBeNull();
    expect(validateGridValue(column('text'), { kind: 'value', value: '' })).toBeNull();
  });

  it('round-trips PostgreSQL array escaping, NULL, dimensions and nested values', () => {
    const values = [
      ['NULL', null, 'a,b'],
      ['"quoted"', 'back\\slash', ''],
    ];
    expect(parseGridArray(gridArrayLiteral(values))).toEqual(values);
    expect(parseGridArray('[0:1]={a,b}')).toEqual(['a', 'b']);
    expect(parseGridArray('{ "NULL" , N\\ULL , NULL }')).toEqual(['NULL', 'NULL', null]);
    expect(parseGridArray('{ }')).toEqual([]);
    expect(normalizeGridInput(column('text[]'), '["NULL",null,""]')).toBe('{"NULL",NULL,""}');
    expect(() => parseGridArray('[[1],[2,3]]')).toThrow('dimensions');
    expect(validateGridValue(column('integer[]'), { kind: 'value', value: '{1,bad}' })).toContain(
      'Array element',
    );
    expect(() => parseGridArray('{"open}')).toThrow('Unclosed');
    expect(() => parseGridArray('{a,}')).toThrow('empty');
  });

  it('keeps explicit PostgreSQL subscripts when editing or importing arrays', () => {
    const literal = '[-2:-1][0:1]={{a,b},{c,d}}';
    expect(normalizeGridInput(column('text[]'), literal)).toBe(literal);
    const imported = validateGridImport(
      [[{ text: literal, quoted: true }]],
      [0],
      [column('text[]')],
      '',
      '',
    );
    expect(imported.errors).toEqual([]);
    expect(imported.values[0][0].value).toEqual({ kind: 'value', value: literal });
    expect(() => formatGridJson(literal, 'array')).toThrow('explicit array bounds');
  });

  it('round-trips box coordinates through JSON editing and import without splitting commas', () => {
    const boxes = column('box[]', { arrayDelimiter: ';' });
    const literal = '{(1,1),(0,0);(3,3),(2,2)}';
    const formatted = formatGridJson(literal, 'array', boxes.arrayDelimiter);
    expect(JSON.parse(formatted)).toEqual(['(1,1),(0,0)', '(3,3),(2,2)']);
    const stored = '{"(1,1),(0,0)";"(3,3),(2,2)"}';
    expect(normalizeGridInput(boxes, formatted)).toBe(stored);
    expect(normalizeGridInput(column('box[]'), formatted)).toBe(stored);
    const imported = validateGridImport(
      [[{ text: formatted, quoted: true }]],
      [0],
      [boxes],
      '',
      '',
    );
    expect(imported.errors).toEqual([]);
    expect(imported.values[0][0].value).toEqual({ kind: 'value', value: stored });
  });

  it('uses the supplied delimiter for nested literals, escaped separators and typed element validation', () => {
    const custom = column('public.custom[]', { arrayDelimiter: '|' });
    const literal = '{{a,b|c\\|d}|{NULL|"x|y"}}';
    const elements = [
      ['a,b', 'c|d'],
      [null, 'x|y'],
    ];
    expect(parseGridArray(literal, '|')).toEqual(elements);
    expect(normalizeGridInput(custom, JSON.stringify(elements))).toBe(
      '{{"a,b"|"c|d"}|{NULL|"x|y"}}',
    );
    expect(
      validateGridValue(column('integer[]', { arrayDelimiter: '|' }), {
        kind: 'value',
        value: '{1|2}',
      }),
    ).toBeNull();
    expect(parseGridArray('[0:1]={a,b|c,d}', '|')).toEqual(['a,b', 'c,d']);
  });

  it('keeps the original numeric tokens when converting a JSON array to PostgreSQL', () => {
    const exact = normalizeGridInput(
      column('numeric[]'),
      '[9223372036854775807,0.123456789012345678901,-0,1e400]',
    );
    expect(exact).toBe('{"9223372036854775807","0.123456789012345678901","-0","1e400"}');
    expect(
      validateGridValue(column('bigint[]'), { kind: 'value', value: '[9223372036854775807]' }),
    ).toBeNull();
    expect(() => normalizeGridInput(column('numeric[]'), '[01,2]')).toThrow();
  });

  it('formats JSON without changing duplicate keys, escape sequences or numeric tokens', () => {
    const text = '{"id":9223372036854775807,"id":1.2300,"value":"\\u0031","large":1e400}';
    expect(formatGridJson(text, 'json')).toBe(
      '{\n  "id": 9223372036854775807,\n  "id": 1.2300,\n  "value": "\\u0031",\n  "large": 1e400\n}',
    );
    expect(formatGridJson('[9223372036854775807,1e400]', 'array')).toBe(
      '[\n  9223372036854775807,\n  1e400\n]',
    );
    expect(() => formatGridJson('{"id":1,}', 'json')).toThrow();
    expect(() => formatGridJson('[1,/* note */2]', 'array')).toThrow();
    expect(() => formatGridJson('\u00a0[1]', 'array')).toThrow();
  });

  it('preserves escaped spaces in PostgreSQL array elements when formatting as JSON', () => {
    expect(formatGridJson('{\\ lead,trail\\  ,\\ }', 'array')).toBe(
      JSON.stringify([' lead', 'trail ', ' '], null, 2),
    );
    expect(parseGridArray('{\u00a0lead,trail\u00a0}')).toEqual(['\u00a0lead', 'trail\u00a0']);
  });

  it('checks temporal ranges without converting a specified time zone or the original text', () => {
    for (const value of ['2024-02-29', '2026-11-12 10:00:00+02', '2026-11-12T10:00:00.123456Z'])
      expect(
        validateGridValue(column('timestamp with time zone'), { kind: 'value', value }),
      ).toBeNull();
    expect(validateGridValue(column('date'), { kind: 'value', value: '2026-02-29' })).toContain(
      'does not exist',
    );
    expect(validateGridValue(column('date'), { kind: 'value', value: '2026-11-31' })).toContain(
      'does not exist',
    );
    expect(
      validateGridValue(column('time without time zone'), { kind: 'value', value: '25:00' }),
    ).toContain('range');
    expect(
      validateGridValue(column('timestamp with time zone'), {
        kind: 'value',
        value: '2026-11-12 10:00+16',
      }),
    ).toContain('offset');
    expect(normalizeGridInput(column('timestamp with time zone'), '2026-11-12 10:00:00+02')).toBe(
      '2026-11-12 10:00:00+02',
    );
  });
});
