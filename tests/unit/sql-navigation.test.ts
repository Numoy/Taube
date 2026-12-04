import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { SchemaInfo } from '../../src/shared/types';
import { resolveSqlSymbols } from '../../src/renderer/editor/sqlNavigation';
const column = (name: string, dataType: string) => ({
  name,
  dataType,
  nullable: name !== 'id',
  primaryKey: name === 'id',
});
const metadata: SchemaInfo = {
  schemas: ['public', 'audit'],
  searchPath: ['public', 'audit'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [column('id', 'integer'), column('name', 'text'), column('A"B', 'text')],
    },
    {
      schema: 'audit',
      name: 'customers',
      kind: 'table',
      columns: [column('id', 'bigint'), column('audit_value', 'text')],
    },
    {
      schema: 'public',
      name: 'orders',
      kind: 'table',
      columns: [
        column('id', 'bigint'),
        column('customer_id', 'integer'),
        column('amount', 'numeric'),
      ],
    },
  ],
  routines: [
    {
      schema: 'public',
      name: 'render',
      arguments: "key integer, title text DEFAULT 'x'",
      returnType: 'text',
    },
    {
      schema: 'public',
      name: 'render',
      arguments: 'key text, title numeric DEFAULT 0',
      returnType: 'numeric',
    },
    { schema: 'public', name: 'ambiguous', arguments: 'key bigint', returnType: 'bigint' },
    { schema: 'public', name: 'ambiguous', arguments: 'key numeric', returnType: 'numeric' },
    { schema: 'public', name: 'identity', arguments: 'value anyelement', returnType: 'anyelement' },
    {
      schema: 'public',
      name: 'refresh_customers',
      arguments: 'key integer',
      returnType: 'void',
      kind: 'procedure',
    },
    {
      schema: 'public',
      name: 'refresh_all',
      arguments: 'key integer DEFAULT 0',
      returnType: 'void',
      kind: 'procedure',
    },
    {
      schema: 'public',
      name: 'log_many',
      arguments: 'label text, VARIADIC counts integer[]',
      returnType: 'void',
      kind: 'procedure',
    },
    { schema: 'pg_catalog', name: 'count', arguments: '', returnType: 'bigint', kind: 'aggregate' },
    {
      schema: 'pg_catalog',
      name: 'count',
      arguments: '"any"',
      returnType: 'bigint',
      kind: 'aggregate',
    },
    { schema: 'pg_catalog', name: 'lower', arguments: 'text', returnType: 'text' },
  ],
  types: [
    { schema: 'pg_catalog', name: 'int4', kind: 'base', values: [] },
    { schema: 'pg_catalog', name: 'numeric', kind: 'base', values: [] },
    { schema: 'pg_catalog', name: 'text', kind: 'base', values: [] },
    { schema: 'public', name: 'status', kind: 'enum', values: ['active', 'paused'] },
    { schema: 'audit', name: 'status', kind: 'enum', values: ['audit'] },
    { schema: 'public', name: 'Event State', kind: 'enum', values: ['ready'] },
  ],
};
function resolve(marked: string, schema: SchemaInfo | null = metadata) {
  const from = marked.indexOf('|'),
    closing = marked.indexOf('|', from + 1),
    query = marked.replaceAll('|', '');
  const selection =
    closing < 0 ? EditorSelection.cursor(from) : EditorSelection.range(from, closing - 1);
  const state = EditorState.create({
    doc: query,
    selection,
    extensions: [sql({ dialect: PostgreSQL })],
  });
  return { symbols: resolveSqlSymbols(state, schema), query };
}
function symbols(marked: string, schema: SchemaInfo | null = metadata) {
  return resolve(marked, schema).symbols;
}
function declaration(marked: string) {
  const result = resolve(marked),
    symbol = result.symbols[0];
  return symbol?.range ? result.query.slice(symbol.range.from, symbol.range.to) : undefined;
}

describe('SQL symbol navigation from lexical scope and cached metadata', () => {
  it('resolves actual source tables with ordered search path and fully qualified identities', () => {
    expect(symbols('SELECT * FROM cust|omers')[0].tableInfo).toBe(metadata.tables[0]);
    expect(symbols('SELECT * FROM audit.cust|omers')[0].tableInfo).toBe(metadata.tables[1]);
    expect(symbols('SELECT * FROM |audit.customers|')[0].tableInfo).toBe(metadata.tables[1]);
    expect(symbols('SELECT * FROM miss|ing')).toEqual([]);
    expect(symbols('SELECT cust|omers')).toEqual([]);
  });
  it('resolves columns from their bound relation, including quoted escaped identifiers and whole selections', () => {
    const id = symbols('SELECT c.i|d FROM customers c')[0];
    expect(id.columnInfo).toBe(metadata.tables[0].columns[0]);
    expect(id.tableInfo).toBe(metadata.tables[0]);
    expect(id.dataType).toBe('integer');
    expect(id.range).toBeUndefined();
    expect(symbols('SELECT c."A""|B" FROM customers c')[0].columnInfo?.name).toBe('A"B');
    expect(symbols('SELECT |c.id| FROM customers c')[0].columnInfo?.name).toBe('id');
    expect(symbols('SELECT c.|id| FROM customers c')[0].columnInfo?.name).toBe('id');
    expect(symbols('SELECT c.|i|d FROM customers c')).toEqual([]);
    expect(symbols('SELECT "ID|" FROM customers')).toEqual([]);
  });
  it('returns actual ambiguous candidates and never searches unrelated tables for an unknown column', () => {
    expect(
      symbols('SELECT i|d FROM customers c JOIN orders o ON c.id=o.customer_id').map(
        (symbol) => symbol.table,
      ),
    ).toEqual(['customers', 'orders']);
    expect(symbols('SELECT audit_val|ue FROM customers')).toEqual([]);
    expect(symbols('SELECT x.i|d FROM customers c')).toEqual([]);
    expect(symbols('SELECT customers.i|d FROM customers c')).toEqual([]);
  });
  it('resolves alias declarations and uses the nearest scope while retaining legal correlation', () => {
    expect(declaration('SELECT |c.id FROM customers AS c')).toBe('c');
    expect(declaration('SELECT c.id FROM customers AS |c')).toBe('c');
    expect(symbols('SELECT (SELECT i|d FROM orders c) FROM customers c')[0].table).toBe('orders');
    expect(symbols('SELECT (SELECT c.i|d FROM orders x) FROM customers c')[0].table).toBe(
      'customers',
    );
    expect(symbols('SELECT (SELECT c.na|me FROM orders c) FROM customers c')).toEqual([]);
    expect(symbols('SELECT * FROM customers c, orders o JOIN orders x ON c.i|d = x.id')).toEqual(
      [],
    );
  });
  it('links CTE references and declared column lists to local declaration ranges', () => {
    expect(declaration('WITH active AS (SELECT id FROM customers) SELECT * FROM act|ive')).toBe(
      'active',
    );
    expect(declaration('WITH act|ive AS (SELECT id FROM customers) SELECT * FROM active')).toBe(
      'active',
    );
    expect(
      declaration('WITH active(key) AS (SELECT id FROM customers) SELECT a.k|ey FROM active a'),
    ).toBe('key');
    expect(
      declaration('WITH active(k|ey) AS (SELECT id FROM customers) SELECT key FROM active'),
    ).toBe('key');
    expect(symbols('WITH customers AS (SELECT 1 AS local) SELECT * FROM cust|omers')[0].kind).toBe(
      'cte',
    );
  });
  it('links projected CTE and derived outputs to their actual output aliases', () => {
    const query =
      'WITH active AS (SELECT id::text AS customer_key FROM customers) SELECT a.customer_k|ey FROM active a';
    expect(symbols(query)[0].dataType).toBe('text');
    expect(declaration(query)).toBe('customer_key');
    expect(declaration('SELECT d.k|ey FROM (SELECT id AS key FROM customers) d')).toBe('key');
    expect(declaration('SELECT d.k|ey FROM customers d(key)')).toBe('key');
    expect(
      symbols('SELECT d.name FROM (SELECT id FROM customers) d WHERE d.nam|e IS NULL'),
    ).toEqual([]);
  });
  it('links output aliases in declarations and ORDER BY without hiding GROUP BY input columns', () => {
    expect(declaration('SELECT id AS customer_k|ey FROM customers')).toBe('customer_key');
    expect(declaration('SELECT id customer_k|ey FROM customers')).toBe('customer_key');
    expect(declaration('SELECT id AS customer_key FROM customers ORDER BY customer_k|ey')).toBe(
      'customer_key',
    );
    expect(symbols('SELECT id AS name FROM customers GROUP BY na|me')[0].columnInfo?.name).toBe(
      'name',
    );
    expect(declaration('SELECT id AS name FROM customers ORDER BY na|me')).toBe('name');
  });
  it('resolves exact routine overloads and preserves tied candidates instead of inventing one signature', () => {
    expect(symbols('SELECT ren|der(1, name) FROM customers')[0].routineInfo?.arguments).toBe(
      "key integer, title text DEFAULT 'x'",
    );
    expect(symbols("SELECT public.ren|der('key'::text, 1.2)")[0].dataType).toBe('numeric');
    expect(symbols('SELECT ambig|uous(id) FROM customers')).toHaveLength(2);
    expect(symbols('SELECT ren|der(true)')).toEqual([]);
    expect(symbols('SELECT ident|ity(amount) FROM orders')[0].dataType).toBe('numeric');
    expect(symbols('SELECT lo|wer(name) FROM customers')[0].routineInfo?.schema).toBe('pg_catalog');
  });
  it('supports named routine arguments and procedures without resolving a procedure as a function', () => {
    expect(symbols('SELECT ren|der(title => name, key => id) FROM customers')[0].dataType).toBe(
      'text',
    );
    expect(symbols('CALL refresh_cust|omers(1)')[0].routineInfo?.kind).toBe('procedure');
    expect(symbols('SELECT refresh_cust|omers(1)')).toEqual([]);
    expect(symbols('SELECT ren|der(title => name) FROM customers')).toEqual([]);
    expect(symbols('SELECT ren|der()')).toEqual([]);
    expect(symbols('SELECT ren|der(key => id) FROM customers')[0].dataType).toBe('text');
    expect(symbols('CALL refresh_cust|omers()')).toEqual([]);
    expect(symbols('CALL refresh_a|ll()')[0].routineInfo?.name).toBe('refresh_all');
    expect(symbols('SELECT cou|nt(*) FROM customers')[0].routineInfo?.arguments).toBe('');
    expect(symbols('SELECT pg_catalog.cou|nt(*) FROM customers')[0].routineInfo?.arguments).toBe(
      '',
    );
  });
  it('resolves actual cached type aliases and quoted/schema-qualified enum declarations', () => {
    expect(symbols('SELECT id::inte|ger FROM customers')[0].typeInfo?.name).toBe('int4');
    expect(symbols('SELECT cast(id as num|eric(12,2)) FROM customers')[0].typeInfo?.name).toBe(
      'numeric',
    );
    expect(symbols("SELECT 'active'::sta|tus")[0].typeInfo).toBe(metadata.types![3]);
    expect(symbols("SELECT 'audit'::audit.sta|tus")[0].typeInfo).toBe(metadata.types![4]);
    expect(symbols('SELECT \'ready\'::"Event |State"')[0].typeInfo).toBe(metadata.types![5]);
    expect(symbols("SELECT ARRAY['active']::sta|tus[]")[0].dataType).toBe('status[]');
    expect(symbols('SELECT id::miss|ing FROM customers')).toEqual([]);
    expect(symbols('SELECT id::te|xt customer_key FROM customers')[0].typeInfo?.name).toBe('text');
    expect(declaration('SELECT id::text customer_k|ey FROM customers')).toBe('customer_key');
  });
  it('does not misidentify schema qualifiers as tables, routines or types', () => {
    for (const query of [
      'SELECT public|.customers.id FROM public.customers',
      'SELECT * FROM public|.customers',
      'SELECT pg_catalog|.lower(name) FROM customers',
      "SELECT 'active'::public|.status",
    ])
      expect(symbols(query)).toEqual([]);
    expect(symbols('SELECT |public.customers.id| FROM public.customers')[0].columnInfo?.name).toBe(
      'id',
    );
    expect(symbols('SELECT |pg_catalog.lower|(name) FROM customers')[0].routineInfo?.name).toBe(
      'lower',
    );
    expect(symbols("SELECT 'active'::|public.status|")[0].typeInfo?.name).toBe('status');
    expect(symbols('SELECT public.cust|omers.id FROM public.customers')[0].tableInfo?.name).toBe(
      'customers',
    );
  });
  it('does not resolve strings, comments, whitespace, arbitrary selections or other statements', () => {
    for (const query of [
      "SELECT 'cust|omers'",
      'SELECT 1 -- cust|omers',
      'SELECT /* cust|omers */ 1',
      'SELECT | 1',
      'SELECT |id + name| FROM customers',
      'SELECT c.i|d; SELECT * FROM customers c',
    ])
      expect(symbols(query)).toEqual([]);
    expect(symbols('SELECT * FROM cust|omers', null)).toEqual([]);
    expect(symbols('WITH c AS (SELECT 1 AS key) SELECT c.k|ey FROM c', null)[0].kind).toBe(
      'column',
    );
  });
  it('keeps symbol identities stable across independent resolution and overload identities distinct', () => {
    const first = symbols('SELECT c.i|d FROM customers c'),
      second = symbols('SELECT c.i|d FROM customers c');
    expect(first[0].id).toBe(second[0].id);
    const overloaded = symbols('SELECT ambig|uous(id) FROM customers');
    expect(new Set(overloaded.map((symbol) => symbol.id)).size).toBe(2);
    const selfJoin = symbols('SELECT i|d FROM customers c JOIN customers d ON c.id=d.id');
    expect(new Set(selfJoin.map((symbol) => symbol.id)).size).toBe(2);
    expect(selfJoin.map((symbol) => symbol.detail)).toEqual([
      'public.customers.id · c',
      'public.customers.id · d',
    ]);
  });

  it('resolves CALL procedures with multiple positional arguments bound to VARIADIC', () => {
    expect(symbols("CALL log_ma|ny('items', 1, 2, 3)")[0]?.routineInfo?.name).toBe('log_many');
    expect(symbols("CALL log_ma|ny('items', 1)")[0]?.routineInfo?.name).toBe('log_many');
  });
});
