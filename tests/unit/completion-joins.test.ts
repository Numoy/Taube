import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { SchemaInfo, TableInfo } from '../../src/shared/types';
import {
  analyzeSqlScopes,
  indexSchema,
  scopeAt,
  type ScopeRelation,
} from '../../src/renderer/editor/completionScope';
import { joinConditions, joinTargets } from '../../src/renderer/editor/completionJoins';
const table = (schema: string, name: string, columns: string[]): TableInfo => ({
  schema,
  name,
  kind: 'table',
  columns: columns.map((name) => ({
    name,
    dataType: 'integer',
    nullable: true,
    primaryKey: false,
  })),
});
const orders = table('public', 'orders', ['id', 'tenant_id', 'customer_id']);
const customers = table('public', 'customers', ['tenant_id', 'id']);
const audited = table('audit', 'customers', ['tenant_id', 'id']);
const employees = table('public', 'employees', ['id', 'manager_id']);
const metadata: SchemaInfo = {
  schemas: ['public', 'audit'],
  searchPath: ['public', 'audit'],
  tables: [orders, customers, audited, employees],
  routines: [],
  foreignKeys: [
    {
      schema: 'public',
      table: 'orders',
      columns: ['tenant_id', 'customer_id'],
      referencedSchema: 'public',
      referencedTable: 'customers',
      referencedColumns: ['tenant_id', 'id'],
    },
    {
      schema: 'public',
      table: 'orders',
      columns: ['tenant_id', 'customer_id'],
      referencedSchema: 'audit',
      referencedTable: 'customers',
      referencedColumns: ['tenant_id', 'id'],
    },
    {
      schema: 'public',
      table: 'employees',
      columns: ['manager_id'],
      referencedSchema: 'public',
      referencedTable: 'employees',
      referencedColumns: ['id'],
    },
  ],
};
const render = (value: string) =>
  /^[a-z_][a-z0-9_]*$/.test(value) ? value : `"${value.replaceAll('"', '""')}"`;
function analyze(marked: string, schema = metadata) {
  const position = marked.indexOf('|'),
    query = marked.replace('|', '');
  const state = EditorState.create({ doc: query, extensions: [sql({ dialect: PostgreSQL })] });
  const scope = scopeAt(analyzeSqlScopes(state, position, indexSchema(schema)), position)!;
  return { position, scope };
}
function conditions(marked: string, schema = metadata) {
  const { scope } = analyze(marked, schema);
  return joinConditions(schema, scope.relations, scope.relations.at(-1), render);
}
function targets(marked: string, schema = metadata) {
  const { position, scope } = analyze(marked, schema);
  return joinTargets(schema, scope, position, render);
}

describe('verified foreign-key JOIN completion', () => {
  it('preserves composite ordinality and supports forward and reverse joins', () => {
    expect(
      conditions('SELECT * FROM orders o JOIN customers c ON |').map((value) => value.insert),
    ).toEqual(['o.tenant_id = c.tenant_id AND o.customer_id = c.id']);
    expect(
      conditions('SELECT * FROM customers c JOIN orders o ON |').map((value) => value.insert),
    ).toEqual(['o.tenant_id = c.tenant_id AND o.customer_id = c.id']);
    expect(conditions('SELECT * FROM orders o JOIN audit.customers c ON |')[0].detail).toContain(
      'audit.customers',
    );
  });
  it('uses exact projected original columns including renamed and quoted aliases', () => {
    expect(
      conditions(
        'SELECT * FROM orders o(order_key, tenant_key, customer_key) JOIN customers c(tenant_key, customer_key) ON |',
      )[0].insert,
    ).toBe('o.tenant_key = c.tenant_key AND o.customer_key = c.customer_key');
    expect(
      conditions('SELECT * FROM orders "Order Items" JOIN customers "A""B" ON |')[0].insert,
    ).toBe('"Order Items".tenant_id = "A""B".tenant_id AND "Order Items".customer_id = "A""B".id');
    const { scope } = analyze('SELECT * FROM orders o JOIN customers c ON |');
    const first = scope.relations[0],
      joined = scope.relations[1];
    const hidden = {
      ...first,
      columns: first.columns.filter((column) => column.name !== 'customer_id'),
    };
    expect(joinConditions(metadata, [hidden, joined], joined, render)).toEqual([]);
    const unverified = {
      ...first,
      columns: first.columns.map((column) => ({ name: column.name, dataType: column.dataType })),
    };
    expect(joinConditions(metadata, [unverified, joined], joined, render)).toEqual([]);
  });
  it('rejects malformed constraints, ambiguous projected names and unrelated earlier pairs', () => {
    for (const key of [
      { ...metadata.foreignKeys![0], referencedColumns: ['id'] },
      { ...metadata.foreignKeys![0], columns: [] },
      { ...metadata.foreignKeys![0], columns: ['tenant_id', 'tenant_id'] },
    ]) {
      expect(
        conditions('SELECT * FROM orders o JOIN customers c ON |', {
          ...metadata,
          foreignKeys: [key],
        }),
      ).toEqual([]);
    }
    expect(
      conditions('SELECT * FROM orders o JOIN customers c ON true JOIN employees e ON |'),
    ).toEqual([]);
    expect(
      conditions('SELECT * FROM orders o(x, duplicate, duplicate) JOIN customers c ON |'),
    ).toEqual([]);
  });
  it('distinguishes identical table names in separate schemas and suppresses ambiguous relation names', () => {
    const joined = conditions('SELECT * FROM orders o JOIN audit.customers a ON |');
    expect(joined).toHaveLength(1);
    expect(joined[0].detail).toContain('audit.customers');
    expect(conditions('SELECT * FROM public.customers JOIN audit.customers ON |')).toEqual([]);
    expect(targets('SELECT * FROM public.customers, audit.customers JOIN |')).toEqual([]);
    const suggestions = targets('SELECT * FROM orders o JOIN |');
    expect(suggestions.map((value) => [value.table.schema, value.table.name])).toEqual([
      ['public', 'customers'],
      ['audit', 'customers'],
    ]);
    expect(new Set(suggestions.map((value) => value.identity)).size).toBe(2);
  });
  it('generates connected target aliases without collisions and preserves CTE shadowed table identities', () => {
    const suggestions = targets('WITH customers AS (SELECT 1 AS id) SELECT * FROM orders o JOIN |');
    expect(suggestions[0].table).toBe(customers);
    expect(suggestions[0].condition).toBe('o.tenant_id = c.tenant_id AND o.customer_id = c.id');
    const repeated = targets(
      'SELECT * FROM orders o JOIN customers c ON true JOIN audit.customers c2 ON true JOIN |',
    );
    expect(
      repeated
        .filter((value) => value.table.name === 'customers')
        .every((value) => value.alias === 'c3'),
    ).toBe(true);
    const reverse = targets('SELECT * FROM customers c JOIN |');
    expect(reverse).toHaveLength(1);
    expect(reverse[0].alias).toBe('o');
    expect(reverse[0].condition).toBe('o.tenant_id = c.tenant_id AND o.customer_id = c.id');
  });
  it('keeps generated aliases stable across replacement prefixes while reserving later JOIN aliases', () => {
    const empty = targets('SELECT * FROM customers c JOIN |');
    const prefix = targets('SELECT * FROM customers c JOIN o|');
    expect(prefix.map((value) => [value.alias, value.condition, value.identity])).toEqual(
      empty.map((value) => [value.alias, value.condition, value.identity]),
    );
    expect(targets('SELECT * FROM orders o JOIN c|').map((value) => value.alias)).toEqual([
      'c',
      'c',
    ]);
    const later = targets('SELECT * FROM customers c JOIN o| JOIN orders o ON true');
    expect(later[0].alias).toBe('o2');
    expect(later[0].condition).toBe('o2.tenant_id = c.tenant_id AND o2.customer_id = c.id');
  });
  it('supports two directions of self joins as distinct newly aliased occurrences', () => {
    expect(
      conditions('SELECT * FROM employees e JOIN employees e2 ON |').map((value) => value.insert),
    ).toEqual(['e.manager_id = e2.id', 'e2.manager_id = e.id']);
    const suggestions = targets('SELECT * FROM employees e JOIN |');
    expect(suggestions.map((value) => [value.alias, value.condition])).toEqual([
      ['e2', 'e.manager_id = e2.id'],
      ['e2', 'e2.manager_id = e.id'],
    ]);
    expect(new Set(suggestions.map((value) => value.identity)).size).toBe(2);
    const { scope } = analyze('SELECT * FROM employees e JOIN |');
    expect(
      joinConditions(
        metadata,
        [scope.relations[0], { ...scope.relations[0] }],
        scope.relations[0],
        render,
      ),
    ).toEqual([]);
  });
  it('limits target sources to local preceding relations and verifies target metadata', () => {
    expect(
      targets('SELECT * FROM orders o WHERE EXISTS (SELECT * FROM employees e JOIN |)').map(
        (value) => value.table.name,
      ),
    ).toEqual(['employees', 'employees']);
    const local = targets('SELECT * FROM employees e WHERE EXISTS (SELECT * FROM orders o JOIN |)');
    expect(local.map((value) => value.table.name)).toEqual(['customers', 'customers']);
    expect(targets('SELECT * FROM employees e JOIN | orders o')).toHaveLength(2);
    expect(targets('SELECT * FROM orders o |')).toEqual([]);
    expect(targets('SELECT * FROM orders o JOIN |', { ...metadata, tables: [orders] })).toEqual([]);
    expect(
      targets('SELECT * FROM orders o JOIN |', {
        ...metadata,
        tables: [
          orders,
          { ...customers, columns: customers.columns.filter((column) => column.name !== 'id') },
        ],
      }),
    ).toEqual([]);
  });
  it('limits ON sources to the current top-level comma branch without crossing query scopes', () => {
    expect(
      targets('SELECT * FROM customers c, employees e JOIN |').map((value) => value.table.name),
    ).toEqual(['employees', 'employees']);
    expect(
      targets('SELECT * FROM employees e, customers c JOIN |').map((value) => value.table.name),
    ).toEqual(['orders']);
    const sameBranch = targets('SELECT * FROM customers c, orders o JOIN |');
    expect(sameBranch.map((value) => value.alias)).toEqual(['c2', 'c2']);
    expect(sameBranch.every((value) => value.condition.includes('o.customer_id = c2.id'))).toBe(
      true,
    );
    expect(
      targets('SELECT id, label FROM customers c JOIN |').map((value) => value.table.name),
    ).toEqual(['orders']);
    const nested = targets(
      'SELECT * FROM orders outer_orders WHERE EXISTS (SELECT 1, 2 FROM customers c, employees e JOIN |)',
    );
    expect(nested.map((value) => value.table.name)).toEqual(['employees', 'employees']);
    expect(
      nested.every(
        (value) => !value.condition.includes('outer_orders') && !value.condition.includes('c.'),
      ),
    ).toBe(true);
  });
  it('uses safe deterministic aliases for compound names and deduplicates repeated metadata', () => {
    const compound = table('public', 'Order Items', ['id']);
    const schema = {
      ...metadata,
      tables: [orders, compound],
      foreignKeys: [
        {
          schema: 'public',
          table: 'orders',
          columns: ['customer_id'],
          referencedSchema: 'public',
          referencedTable: 'Order Items',
          referencedColumns: ['id'],
        },
      ],
    };
    expect(targets('SELECT * FROM orders o JOIN |', schema)[0].alias).toBe('oi');
    expect(
      conditions('SELECT * FROM orders o JOIN customers c ON |', {
        ...metadata,
        foreignKeys: [...metadata.foreignKeys!, metadata.foreignKeys![0]],
      }),
    ).toHaveLength(1);
    const suggestions = targets('SELECT * FROM orders o JOIN |', {
      ...metadata,
      foreignKeys: [...metadata.foreignKeys!, metadata.foreignKeys![0]],
    });
    expect(suggestions).toHaveLength(2);
    expect(joinTargets(null, undefined, 0, render)).toEqual([]);
    expect(joinConditions(metadata, [] as ScopeRelation[], undefined, render)).toEqual([]);
  });
});
