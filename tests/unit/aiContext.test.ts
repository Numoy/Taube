import { describe, expect, it } from 'vitest';
import { aiInlineRequest, aiSchemaContext } from '../../src/renderer/assistant/aiContext';
import { catalogTableKey } from '../../src/renderer/explorer/catalogCache';
import type { SchemaInfo, TableInfo } from '../../src/shared/types';

function table(name: string, schema = 'public', count = 2): TableInfo {
  return {
    schema,
    name,
    kind: 'table',
    columns: Array.from({ length: count }, (_, at) => ({
      name: at ? `column_${at}` : 'id',
      dataType: 'integer',
      nullable: false,
      primaryKey: at === 0,
    })),
  };
}
function metadata(tables: TableInfo[]): SchemaInfo {
  return {
    schemas: [...new Set(tables.map((table) => table.schema))],
    searchPath: ['public'],
    tables,
    routines: [],
    foreignKeys: [],
  };
}
const names = (value: ReturnType<typeof aiSchemaContext>) =>
  value.tables.map((table) => `${table.schema}.${table.name}`);

describe('bounded AI schema relevance', () => {
  it('finds referenced JOIN and nested CTE tables and excludes unrelated tables', () => {
    const schema = metadata([
      table('unrelated'),
      table('customers'),
      table('orders'),
      table('events', 'audit'),
    ]);
    const context = aiSchemaContext(
      'WITH recent AS (SELECT * FROM public.orders) SELECT c.id FROM public.customers c JOIN recent r ON r.id = c.id WHERE EXISTS (SELECT 1 FROM audit.events e WHERE e.id = c.id)',
      schema,
      'session-a',
    );
    expect(new Set(names(context))).toEqual(
      new Set(['public.customers', 'public.orders', 'audit.events']),
    );
    expect(context.connectionId).toBe('session-a');
    expect(context.searchPath).toEqual(['public']);
  });

  it('does not treat strings, dollar strings, comments, aliases or CTE names as table references', () => {
    const schema = metadata([table('customers'), table('private_records'), table('recent')]);
    const context = aiSchemaContext(
      "WITH recent AS (SELECT * FROM customers) SELECT 'FROM private_records', $$JOIN private_records$$, recent.id FROM recent /* FROM private_records */ -- FROM private_records",
      schema,
      null,
    );
    expect(names(context)).toEqual(['public.customers']);
  });

  it('resolves quoted names and search path priority instead of guessing same-name tables', () => {
    const schema = {
      ...metadata([
        table('customers'),
        table('customers', 'archive'),
        table('Order Lines', 'Sales'),
      ]),
      searchPath: ['archive', 'public'],
    };
    expect(names(aiSchemaContext('SELECT * FROM customers', schema, null))).toEqual([
      'archive.customers',
    ]);
    expect(names(aiSchemaContext('SELECT * FROM "Sales"."Order Lines"', schema, null))).toEqual([
      'Sales.Order Lines',
    ]);
  });

  it('uses relevant prompt names and one-hop FK neighbors with complete composite keys', () => {
    const schema = metadata([
      table('unrelated'),
      table('user_accounts'),
      table('orders'),
      table('audit'),
    ]);
    schema.foreignKeys = [
      {
        schema: 'public',
        table: 'orders',
        columns: ['id', 'column_1'],
        referencedSchema: 'public',
        referencedTable: 'user_accounts',
        referencedColumns: ['id', 'column_1'],
      },
      {
        schema: 'public',
        table: 'audit',
        columns: ['id'],
        referencedSchema: 'public',
        referencedTable: 'orders',
        referencedColumns: ['id'],
      },
    ];
    const context = aiSchemaContext('', schema, null, 'Find each user account');
    expect(names(context)).toEqual(['public.user_accounts', 'public.orders']);
    expect(context.foreignKeys).toEqual([schema.foreignKeys[0]]);
    schema.foreignKeys[0].referencedColumns[1] = 'missing';
    expect(aiSchemaContext('', schema, null, 'Find each user account').foreignKeys).toEqual([]);
  });

  it('includes only loaded, fresh, entire table definitions and omits dangling FK edges', () => {
    const schema = metadata([table('customers'), table('orders'), table('wide', 'public', 161)]);
    schema.catalog = {
      complete: false,
      loadedSchemas: [],
      loadedTables: [catalogTableKey(schema.tables[0]), catalogTableKey(schema.tables[2])],
    };
    schema.foreignKeys = [
      {
        schema: 'public',
        table: 'orders',
        columns: ['id'],
        referencedSchema: 'public',
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
    ];
    const context = aiSchemaContext(
      'SELECT * FROM customers c JOIN orders o ON o.id = c.id JOIN wide w ON w.id = c.id',
      schema,
      null,
    );
    expect(names(context)).toEqual(['public.customers']);
    expect(context.tables[0].columns).toEqual(schema.tables[0].columns);
    expect(context.foreignKeys).toEqual([]);
    schema.catalog.stale = true;
    expect(aiSchemaContext('SELECT * FROM customers', schema, 'live').tables).toEqual([]);
  });

  it('limits context to eight tables,160 columns and a bounded byte budget without chopping columns', () => {
    const schema = metadata(
      Array.from({ length: 15 }, (_, index) => table(`table_${index}`, 'public', 20)),
    );
    const context = aiSchemaContext('', schema, null);
    expect(context.tables).toHaveLength(8);
    expect(context.tables.reduce((count, table) => count + table.columns.length, 0)).toBe(160);
    expect(context.tables.every((table) => table.columns.length === 20)).toBe(true);
    const huge = table('huge');
    huge.columns[0].dataType = '界'.repeat(10_000);
    const hugeContext = aiSchemaContext('SELECT * FROM huge', metadata([huge]), null);
    expect(hugeContext.tables).toEqual([]);
    expect(new TextEncoder().encode(JSON.stringify(hugeContext)).length).toBeLessThanOrEqual(
      16_000,
    );
  });
});

describe('inline SQL context windows', () => {
  it('preserves both caret sides and selects tables from the current statement only', () => {
    const schema = metadata([table('old_table'), table('customers')]);
    const document = 'SELECT * FROM old_table;\nSELECT c. FROM customers c;';
    const caret = document.indexOf('c.') + 2;
    const request = aiInlineRequest(document, caret, schema, 'session-b')!;
    expect(request.prefix + request.suffix).toBe(document);
    expect(request.prefix).toBe(document.slice(0, caret));
    expect(request.suffix).toBe(document.slice(caret));
    expect(names(request)).toEqual(['public.customers']);
  });

  it('keeps CTE ownership when a long statement extends before the transmitted prefix', () => {
    const schema = metadata([table('customers'), table('decoy')]);
    const document = `WITH c AS (SELECT * FROM customers) SELECT ${' '.repeat(7_000)}c.id FROM c`;
    const request = aiInlineRequest(document, document.length, schema, null)!;
    expect(request.prefix.length).toBeLessThanOrEqual(4000);
    expect(request.prefix).not.toContain('customers');
    expect(names(request)).toEqual(['public.customers']);
  });

  it('bounds Unicode by UTF-8 bytes without cutting a surrogate pair', () => {
    const document = 'SELECT ' + '界😀'.repeat(2_000) + ' FROM customers ' + '界😀'.repeat(1_000);
    const caret = document.indexOf(' FROM');
    const request = aiInlineRequest(document, caret, null, null)!;
    expect(new TextEncoder().encode(request.prefix).length).toBeLessThanOrEqual(4000);
    expect(new TextEncoder().encode(request.suffix).length).toBeLessThanOrEqual(1000);
    expect(new TextDecoder().decode(new TextEncoder().encode(request.prefix))).toBe(request.prefix);
    expect(new TextDecoder().decode(new TextEncoder().encode(request.suffix))).toBe(request.suffix);
    expect(document.slice(0, caret).endsWith(request.prefix)).toBe(true);
    expect(document.slice(caret).startsWith(request.suffix)).toBe(true);
    expect(aiInlineRequest('SELECT 😀', 8, null, null)).toBeNull();
  });

  it('refuses invalid carets, empty prefixes and oversized documents', () => {
    for (const caret of [-1, 100, 1.5, Number.NaN])
      expect(aiInlineRequest('SELECT 1', caret, null, null)).toBeNull();
    expect(aiInlineRequest('SELECT 1', 0, null, null)).toBeNull();
    expect(aiInlineRequest('  SELECT', 2, null, null)).toBeNull();
    expect(aiInlineRequest('x'.repeat(100_001), 100_001, null, null)).toBeNull();
  });

  it('uses a smaller inline schema budget without truncating any included definition', () => {
    const schema = metadata(
      Array.from({ length: 10 }, (_, index) => table(`table_${index}`, 'public', 20)),
    );
    const request = aiInlineRequest('SELECT ', 7, schema, null)!;
    const context = {
      tables: request.tables,
      foreignKeys: request.foreignKeys,
      searchPath: request.searchPath,
      connectionId: request.connectionId,
    };
    expect(context.tables.length).toBeGreaterThan(0);
    expect(
      context.tables.reduce((count, table) => count + table.columns.length, 0),
    ).toBeLessThanOrEqual(80);
    expect(context.tables.every((table) => table.columns.length === 20)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(context)).length).toBeLessThanOrEqual(6000);
  });
});
