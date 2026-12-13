import { describe, expect, it } from 'vitest';
import {
  CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { schemaCompletionSource, sql } from '@codemirror/lang-sql';
import {
  buildSqlConfig,
  identifierSql,
  quoteIdentifier,
  sqlCompletionSource,
} from '../../src/renderer/editor/completion';
import type { SchemaInfo } from '../../src/shared/types';
const metadata: SchemaInfo = {
  schemas: ['public', 'analytics'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', nullable: false, primaryKey: true },
        { name: 'display_name', dataType: 'text', nullable: true, primaryKey: false },
      ],
    },
    {
      schema: 'public',
      name: 'orders',
      kind: 'table',
      columns: [
        { name: 'order_id', dataType: 'bigint', nullable: false, primaryKey: true },
        { name: 'customer_id', dataType: 'integer', nullable: false, primaryKey: false },
      ],
    },
    {
      schema: 'public',
      name: 'unrelated',
      kind: 'table',
      columns: [{ name: 'secret_value', dataType: 'text', nullable: true, primaryKey: false }],
    },
    {
      schema: 'analytics',
      name: 'events',
      kind: 'view',
      columns: [{ name: 'event_id', dataType: 'bigint', nullable: false, primaryKey: false }],
    },
  ],
  routines: [
    { schema: 'public', name: 'customer_label', arguments: 'id integer', returnType: 'text' },
    {
      schema: 'public',
      name: 'customer_label',
      arguments: 'id integer, prefix text',
      returnType: 'text',
    },
    { schema: 'analytics', name: 'customer_label', arguments: 'id integer', returnType: 'text' },
    { schema: 'pg_catalog', name: 'lower', arguments: 'text', returnType: 'text' },
    { schema: 'public', name: 'lower', arguments: 'text', returnType: 'text' },
    {
      schema: 'public',
      name: 'refresh_customers',
      arguments: '',
      returnType: 'void',
      kind: 'procedure',
    },
  ],
  foreignKeys: [
    {
      schema: 'public',
      table: 'orders',
      columns: ['customer_id'],
      referencedSchema: 'public',
      referencedTable: 'customers',
      referencedColumns: ['id'],
    },
  ],
  types: [
    { schema: 'pg_catalog', name: 'integer', kind: 'base', values: [] },
    { schema: 'public', name: 'status', kind: 'enum', values: ['active', 'paused'] },
    { schema: 'analytics', name: 'Event State', kind: 'enum', values: ['seen'] },
  ],
};
function context(marked: string, data: SchemaInfo | null = metadata) {
  const pos = marked.indexOf('|');
  const doc = marked.replace('|', '');
  const state = EditorState.create({
    doc,
    selection: { anchor: pos },
    extensions: [sql(buildSqlConfig(data))],
  });
  return new CompletionContext(state, pos, true);
}
function result(
  marked: string,
  data: SchemaInfo | null = metadata,
  source: CompletionSource = sqlCompletionSource(data),
): CompletionResult | null {
  return source(context(marked, data)) as CompletionResult | null;
}
const labels = (marked: string, type?: string, data: SchemaInfo | null = metadata) =>
  result(marked, data)
    ?.options.filter((option) => !type || option.type === type)
    .map((option) => option.label) ?? [];
function applied(marked: string, label: string, data: SchemaInfo | null = metadata, smart = false) {
  const ctx = context(marked, data);
  const completions = sqlCompletionSource(data, smart)(ctx) as CompletionResult;
  const option = completions.options.find((option) => option.label === label)!;
  expect(option).toBeDefined();
  let state = ctx.state;
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      state = state.update(spec).state;
    },
  } as EditorView;
  expect(typeof option.apply).toBe('function');
  if (typeof option.apply === 'function')
    option.apply(view, option, completions.from, completions.to ?? ctx.pos);
  return {
    doc: state.doc.toString(),
    anchor: state.selection.main.anchor,
    head: state.selection.main.head,
  };
}

describe('contextual PostgreSQL completion', () => {
  it('preserves the legacy schema config and safely quotes arbitrary names', async () => {
    const config = buildSqlConfig(metadata);
    const source = schemaCompletionSource(config);
    const ctx = context('SELECT * FROM analytics.|');
    expect((await source(ctx))?.options.map((option) => option.label)).toContain('events');
    expect(quoteIdentifier('A"B')).toBe('"A""B"');
    expect(identifierSql('customers')).toBe('customers');
    for (const name of ['User', 'select', 'Full Name', 'sales.archive', 'A"B'])
      expect(identifierSql(name)).toBe(quoteIdentifier(name));
  });
  it('offers relations and schemas after FROM and JOIN, with no loose column dump', () => {
    expect(labels('SELECT * FROM |', 'class')).toContain('customers');
    expect(labels('SELECT * FROM |', 'property')).toEqual([]);
    expect(labels('SELECT * FROM analytics.|', 'class')).toEqual(['events']);
    expect(labels('SELECT * FROM customers c JOIN |', 'class')[0]).toBe('orders');
  });
  it('resolves aliases declared later and offers only columns in the current FROM scope', () => {
    expect(labels('SELECT c.| FROM public.customers AS c;', 'property')).toEqual([
      'id',
      'display_name',
    ]);
    expect(labels('SELECT | FROM customers;', 'property')).toEqual(['id', 'display_name']);
    expect(labels('SELECT | FROM orders;', 'property')).not.toContain('display_name');
    expect(labels('SELECT |', 'property')).toEqual([]);
  });
  it('supports quoted aliases, exact quoted case, embedded quotes, and dotted table names', () => {
    expect(labels('SELECT "C".| FROM customers AS "C";', 'property')).toEqual([
      'id',
      'display_name',
    ]);
    expect(labels('SELECT c.| FROM customers AS "C";', 'property')).toEqual([]);
    const special: SchemaInfo = {
      ...metadata,
      tables: [
        {
          ...metadata.tables[0],
          schema: 'analytics',
          name: 'sales.archive',
          columns: [{ name: 'A"B', dataType: 'text', primaryKey: false, nullable: true }],
        },
      ],
    };
    expect(labels('SELECT a.| FROM analytics."sales.archive" a;', 'property', special)).toEqual([
      'A"B',
    ]);
    expect(applied('SELECT a.| FROM analytics."sales.archive" a;', 'A"B', special).doc).toBe(
      'SELECT a."A""B" FROM analytics."sales.archive" a;',
    );
  });
  it('never leaks aliases between same-line statements when moving the caret without editing', () => {
    const doc = 'SELECT c. FROM customers c; SELECT o. FROM orders o;';
    const state = EditorState.create({ doc, extensions: [sql(buildSqlConfig(metadata))] });
    const source = sqlCompletionSource(metadata);
    const first = source(
      new CompletionContext(state, doc.indexOf('c.') + 2, true),
    ) as CompletionResult;
    const second = source(
      new CompletionContext(state, doc.indexOf('o.') + 2, true),
    ) as CompletionResult;
    expect(first.options.map((option) => option.label)).toEqual(['id', 'display_name']);
    expect(second.options.map((option) => option.label)).toEqual(['order_id', 'customer_id']);
    expect(labels('SELECT c.id FROM customers c; SELECT c.|', 'property')).toEqual([]);
  });
  it('ignores fake FROM clauses in strings, dollar strings and comments, and suppresses completion inside them', () => {
    for (const quoted of ["'FROM orders o'", '$tag$ FROM orders o $tag$', '/* FROM orders o */']) {
      expect(labels(`SELECT c.|, ${quoted} FROM customers c;`, 'property')).toEqual([
        'id',
        'display_name',
      ]);
    }
    for (const marked of [
      "SELECT 'FROM customers |'",
      'SELECT $$FROM customers |$$',
      'SELECT 1 -- FROM customers |',
      '/* FROM customers | */',
    ])
      expect(result(marked)).toBeNull();
  });
  it('allows scalar correlation while inner aliases shadow outer aliases', () => {
    expect(labels('SELECT (SELECT c.| FROM orders c) FROM customers c;', 'property')).toEqual([
      'order_id',
      'customer_id',
    ]);
    expect(labels('SELECT (SELECT c.| FROM orders o) FROM customers c;', 'property')).toEqual([
      'id',
      'display_name',
    ]);
    expect(
      labels('SELECT o.| FROM customers c WHERE EXISTS (SELECT 1 FROM orders o);', 'property'),
    ).toEqual([]);
  });
  it('does not correlate ordinary derived tables and limits LATERAL to preceding sources', () => {
    expect(labels('SELECT * FROM customers c JOIN (SELECT c.|) d ON true;', 'property')).toEqual(
      [],
    );
    expect(
      labels('SELECT * FROM customers c JOIN LATERAL (SELECT c.|) d ON true;', 'property'),
    ).toEqual(['id', 'display_name']);
    expect(
      labels('SELECT * FROM LATERAL (SELECT c.|) d JOIN customers c ON true;', 'property'),
    ).toEqual([]);
  });
  it('infers CTE and derived outputs, including partial explicit column aliases', () => {
    expect(
      labels(
        'WITH recent AS (SELECT id AS customer_key, display_name FROM customers) SELECT r.| FROM recent r;',
        'property',
      ),
    ).toEqual(['customer_key', 'display_name']);
    expect(
      labels(
        'WITH recent(x) AS (SELECT id, display_name FROM customers) SELECT r.| FROM recent r;',
        'property',
      ),
    ).toEqual(['x', 'display_name']);
    expect(labels('SELECT c.| FROM customers AS c(x);', 'property')).toEqual(['x', 'display_name']);
    expect(
      labels(
        'SELECT d.| FROM (SELECT id AS customer_key, display_name FROM customers) d;',
        'property',
      ),
    ).toEqual(['customer_key', 'display_name']);
  });
  it('does not fabricate derived output names from arbitrary expression operands', () => {
    expect(
      labels('SELECT d.| FROM (SELECT id + display_name FROM customers) d;', 'property'),
    ).toEqual([]);
    expect(
      labels(
        'SELECT d.| FROM (SELECT id + 1 AS next_id, display_name label FROM customers) d;',
        'property',
      ),
    ).toEqual(['next_id', 'label']);
    expect(labels('SELECT d.| FROM (SELECT c.* FROM customers c) d;', 'property')).toEqual([
      'id',
      'display_name',
    ]);
  });
  it('resolves sequential and recursive CTEs while preventing forward CTE and outer-column leakage', () => {
    expect(
      labels(
        'WITH a AS (SELECT id FROM customers), b AS (SELECT a.* FROM a) SELECT b.| FROM b;',
        'property',
      ),
    ).toEqual(['id']);
    expect(
      labels(
        'WITH a AS (SELECT b.| FROM b), b AS (SELECT id FROM customers) SELECT * FROM a;',
        'property',
      ),
    ).toEqual([]);
    expect(
      labels(
        'WITH RECURSIVE r(id) AS (SELECT id FROM customers UNION ALL SELECT r.| FROM r) SELECT * FROM r;',
        'property',
      ),
    ).toEqual(['id']);
    expect(
      labels(
        'SELECT * FROM customers c WHERE EXISTS (WITH x AS (SELECT c.|) SELECT * FROM x);',
        'property',
      ),
    ).toEqual(['id', 'display_name']);
  });
  it('keeps UNION arm relations separate and exposes result aliases only in ORDER BY or GROUP BY', () => {
    expect(
      labels('SELECT id FROM customers c UNION SELECT o.| FROM orders o;', 'property'),
    ).toEqual(['order_id', 'customer_id']);
    expect(
      labels('SELECT display_name AS label FROM customers WHERE la|', 'property'),
    ).not.toContain('label');
    expect(
      labels('SELECT display_name AS label FROM customers ORDER BY la|', 'property'),
    ).toContain('label');
  });
  it('retains distinct real routine overloads and qualifies shadowed schema routines', () => {
    const functions = result('SELECT customer_l|')!.options.filter(
      (option) => option.type === 'function',
    );
    expect(functions.filter((option) => option.label === 'customer_label')).toHaveLength(2);
    expect(
      functions.find((option) => option.label === 'analytics.customer_label')?.detail,
    ).toContain('id integer');
    expect(labels('SELECT |', 'function')).toContain('public.lower');
    expect(labels('SELECT public.lo|', 'function')).toEqual(['lower']);
    const reversed: SchemaInfo = { ...metadata, searchPath: ['public', 'pg_catalog'] };
    expect(labels('SELECT |', 'function', reversed)).toContain('pg_catalog.lower');
  });
  it('shows procedures after CALL and excludes them from expression completion', () => {
    expect(labels('SELECT |', 'function')).not.toContain('refresh_customers');
    expect(labels('CALL |', 'function')).toEqual(['refresh_customers']);
    expect(labels('CALL public.|', 'function')).toEqual(['refresh_customers']);
  });
  it('completes actual types for :: and lowercase CAST AS, including schema-qualified and enum details', () => {
    expect(labels('SELECT id::| FROM customers', 'type')).toContain('integer');
    expect(labels('SELECT id::analytics.| FROM customers', 'type')).toEqual(['Event State']);
    expect(labels('SELECT cast(id as |) FROM customers', 'type')).toContain('status');
    expect(
      result('SELECT id::sta| FROM customers')?.options.find((option) => option.label === 'status')
        ?.detail,
    ).toContain('active, paused');
    expect(labels('SELECT cast(id as integer) as | FROM customers', 'type')).toEqual([]);
  });
  it('uses actual FK provenance for JOIN ON and avoids unrelated earlier-pair conditions in later joins', () => {
    expect(labels('SELECT * FROM orders o JOIN customers c ON |')).toContain(
      'o.customer_id = c.id',
    );
    expect(
      labels('SELECT * FROM orders o JOIN customers c ON o.customer_id=c.id JOIN unrelated x ON |'),
    ).not.toContain('o.customer_id = c.id');
    expect(labels('SELECT * FROM customers c JOIN orders o ON |')).toContain(
      'o.customer_id = c.id',
    );
  });
  it('supports composite FK predicates and USING intersections without name guessing', () => {
    const composite: SchemaInfo = {
      ...metadata,
      foreignKeys: [
        {
          ...metadata.foreignKeys![0],
          columns: ['order_id', 'customer_id'],
          referencedColumns: ['id', 'display_name'],
        },
      ],
    };
    expect(labels('SELECT * FROM orders o JOIN customers c ON |', undefined, composite)).toContain(
      'o.order_id = c.id AND o.customer_id = c.display_name',
    );
    expect(labels('SELECT * FROM customers c JOIN customers d USING (|)', 'property')).toEqual([
      'id',
      'display_name',
    ]);
  });
  it('inserts a verified table, alias and FK predicate through smart JOIN completion only', () => {
    expect(applied('SELECT * FROM customers c JOIN ord|;', 'orders', metadata, true).doc).toBe(
      'SELECT * FROM customers c JOIN orders AS o ON o.customer_id = c.id;',
    );
    expect(applied('SELECT * FROM customers c JOIN ord|;', 'orders').doc).toBe(
      'SELECT * FROM customers c JOIN orders;',
    );
    expect(
      applied('SELECT * FROM orders o JOIN public.cus|;', 'customers', metadata, true).doc,
    ).toBe('SELECT * FROM orders o JOIN public.customers AS c ON o.customer_id = c.id;');
    const shadowed =
      'WITH orders AS (SELECT id FROM customers) SELECT * FROM customers c JOIN ord|;';
    expect(applied(shadowed, 'public.orders', metadata, true).doc).toContain(
      'JOIN public.orders AS o ON o.customer_id = c.id;',
    );
  });
  it('keeps existing join aliases and predicates and never adds ON to CROSS or NATURAL joins', () => {
    for (const marked of [
      'SELECT * FROM customers c JOIN ord| o ON o.customer_id=c.id;',
      'SELECT * FROM customers c JOIN ord| ON true;',
      'SELECT * FROM customers c JOIN ord| USING (id);',
      'SELECT * FROM customers c CROSS JOIN ord|;',
      'SELECT * FROM customers c NATURAL LEFT JOIN ord|;',
      'SELECT * FROM customers c NATURAL LEFT OUTER JOIN ord|;',
    ]) {
      const options = result(marked, metadata, sqlCompletionSource(metadata, true))!.options;
      expect(options.some((option) => option.detail?.startsWith('AS '))).toBe(false);
      expect(applied(marked, 'orders', metadata, true).doc).toBe(marked.replace('ord|', 'orders'));
    }
  });
  it('never inserts a whole FK predicate into an equality or function argument', () => {
    for (const marked of [
      'SELECT * FROM orders o JOIN customers c ON o.customer_id = |',
      'SELECT * FROM orders o JOIN customers c ON coalesce(|)',
      'SELECT * FROM orders o JOIN customers c ON c.id BETWEEN 1 AND |',
      'SELECT * FROM orders o JOIN customers c ON |c.id=o.customer_id',
      'SELECT * FROM orders o JOIN customers c ON |1=1',
    ]) {
      expect(labels(marked)).not.toContain('o.customer_id = c.id');
    }
    expect(labels('SELECT * FROM orders o JOIN customers c ON (|)')).toContain(
      'o.customer_id = c.id',
    );
    const stale = {
      ...metadata,
      foreignKeys: [{ ...metadata.foreignKeys![0], referencedColumns: ['missing'] }],
    };
    expect(
      result('SELECT * FROM orders o JOIN customers c ON |', stale)!.options.some((option) =>
        option.detail?.includes('foreign key'),
      ),
    ).toBe(false);
  });
  it('keeps whole join snippets out of partial identifiers and inaccessible comma branches', () => {
    for (const marked of [
      'SELECT * FROM customers c JOIN ord|ers;',
      'SELECT * FROM customers c, unrelated x JOIN |;',
    ])
      expect(
        result(marked, metadata, sqlCompletionSource(metadata, true))!.options.some((option) =>
          option.detail?.startsWith('AS '),
        ),
      ).toBe(false);
    expect(labels('SELECT * FROM customers c, unrelated x JOIN orders o ON |')).not.toContain(
      'o.customer_id = c.id',
    );
  });
  it('does not promote unrelated same-named tables in other schemas', () => {
    const duplicates = {
      ...metadata,
      tables: [
        ...metadata.tables,
        { ...metadata.tables[0], schema: 'analytics', name: 'unlinked' },
        { ...metadata.tables[1], schema: 'analytics' },
      ],
    };
    const options = labels('SELECT * FROM customers c JOIN |', 'class', duplicates);
    expect(options.indexOf('analytics.unlinked')).toBeLessThan(options.indexOf('analytics.orders'));
  });
  it('keeps INSERT target columns and infers limited smart comparison, UPDATE and INSERT value types', () => {
    expect(labels('INSERT INTO customers (|)', 'property')).toEqual(['id', 'display_name']);
    const smart = sqlCompletionSource(metadata, true);
    expect(result('SELECT * FROM customers WHERE id = |', metadata, smart)?.options[0].label).toBe(
      'id',
    );
    expect(result('UPDATE customers SET display_name = |', metadata, smart)?.options[0].label).toBe(
      'display_name',
    );
    expect(
      result('INSERT INTO customers(id,display_name) VALUES (1, |)', metadata, smart)?.options[0]
        .label,
    ).toBe('display_name');
  });
  it('preserves offline statement keywords and built-ins without schema metadata', () => {
    for (const keyword of ['SHOW', 'CREATE', 'COMMIT', 'CALL'])
      expect(labels(`${keyword.slice(0, 2)}|`, 'keyword', null)).toContain(keyword);
    expect(labels('SELECT low|', 'function', null)).toContain('lower');
  });
  it('inserts safe bare names, paired function calls and reuses existing parentheses', () => {
    expect(applied('SELECT c.di| FROM customers c;', 'display_name').doc).toBe(
      'SELECT c.display_name FROM customers c;',
    );
    const fn = applied('SELECT customer_l|', 'customer_label');
    expect(fn.doc).toBe('SELECT customer_label()');
    expect(fn.anchor).toBe(fn.doc.length - 1);
    const existing = applied('SELECT customer_l|(1)', 'customer_label');
    expect(existing.doc).toBe('SELECT customer_label(1)');
    expect(existing.anchor).toBe(existing.doc.indexOf('(') + 1);
    expect(applied('SELECT no|', 'now').anchor).toBe('SELECT now()'.length);
  });
  it('preserves an existing closing quote and escapes identifiers containing embedded quotes', () => {
    expect(applied('SELECT c."dis|" FROM customers c;', 'display_name').doc).toBe(
      'SELECT c."display_name" FROM customers c;',
    );
    const quoted: SchemaInfo = {
      ...metadata,
      tables: [
        {
          ...metadata.tables[0],
          columns: [{ name: 'A"B', dataType: 'text', nullable: true, primaryKey: false }],
        },
      ],
    };
    expect(applied('SELECT c.| FROM customers c;', 'A"B', quoted).doc).toBe(
      'SELECT c."A""B" FROM customers c;',
    );
  });
  it('keeps shadowed tables and types available through explicit schema-qualified insertion', () => {
    const shadowed: SchemaInfo = {
      ...metadata,
      searchPath: ['public', 'analytics'],
      tables: [...metadata.tables, { ...metadata.tables[0], schema: 'analytics' }],
      types: [
        ...metadata.types!,
        { schema: 'analytics', name: 'status', kind: 'enum', values: ['other'] },
      ],
    };
    expect(labels('SELECT * FROM |', 'class', shadowed)).toContain('analytics.customers');
    expect(applied('SELECT * FROM analytics.cus|', 'customers', shadowed).doc).toBe(
      'SELECT * FROM analytics.customers',
    );
    expect(
      labels('WITH customers AS (SELECT order_id FROM orders) SELECT * FROM |', 'class', shadowed),
    ).toContain('public.customers');
    expect(labels('SELECT id::| FROM customers', 'type', shadowed)).toContain('analytics.status');
    expect(applied('SELECT id::analytics.sta| FROM customers', 'status', shadowed).doc).toBe(
      'SELECT id::analytics.status FROM customers',
    );
  });
  it('preserves escaped quoted prefixes and never changes a user zero-argument count function to count-star', () => {
    const quoted: SchemaInfo = {
      ...metadata,
      tables: [
        {
          ...metadata.tables[0],
          columns: [{ name: 'A"B', dataType: 'text', nullable: true, primaryKey: false }],
        },
      ],
      routines: [
        ...metadata.routines,
        { schema: 'public', name: 'count', arguments: '', returnType: 'integer', kind: 'function' },
        {
          schema: 'pg_catalog',
          name: 'count',
          arguments: '',
          returnType: 'bigint',
          kind: 'aggregate',
        },
      ],
    };
    expect(labels('SELECT "A""|" FROM customers', 'property', quoted)).toEqual(['A"B']);
    expect(applied('SELECT "A""|" FROM customers', 'A"B', quoted).doc).toBe(
      'SELECT "A""B" FROM customers',
    );
    expect(applied('SELECT public.cou|', 'count', quoted).doc).toBe('SELECT public.count()');
    expect(applied('SELECT cou|', 'count', quoted).doc).toBe('SELECT count(*)');
  });

  it('never assigns a computed projection the unrelated type of its first operand', () => {
    expect(
      labels(
        'SELECT d.| FROM (SELECT id::text, display_name COLLATE "C" FROM customers) d',
        'property',
      ),
    ).toEqual(['id', 'display_name']);
    expect(
      labels(
        'SELECT d.| FROM (SELECT id::text text_id, display_name COLLATE "C" label FROM customers) d',
        'property',
      ),
    ).toEqual(['text_id', 'label']);
    const computed = result(
      'WITH d AS (SELECT id > 0 AS flag, id::text AS text_id, id AS direct_id FROM customers) SELECT d.| FROM d',
    )!;
    expect(computed.options.find((option) => option.label === 'flag')?.detail).toContain('boolean');
    expect(computed.options.find((option) => option.label === 'text_id')?.detail).toContain('text');
    expect(computed.options.find((option) => option.label === 'direct_id')?.detail).toContain(
      'integer',
    );
    const smart = result(
      'WITH d AS (SELECT id > 0 AS flag FROM customers) SELECT * FROM d WHERE flag = |',
      metadata,
      sqlCompletionSource(metadata, true),
    );
    expect(smart?.options.find((option) => option.label === 'flag')?.detail).toContain('boolean');
  });
  it('merges SQL type aliases with actual internal catalog names and inserts multiword aliases as syntax', () => {
    const real: SchemaInfo = {
      ...metadata,
      types: [
        { schema: 'pg_catalog', name: 'int4', kind: 'base', values: [] },
        { schema: 'pg_catalog', name: 'bool', kind: 'base', values: [] },
        { schema: 'pg_catalog', name: 'timestamptz', kind: 'base', values: [] },
      ],
    };
    expect(labels('SELECT id::inte| FROM customers', 'type', real)).toContain('integer');
    expect(applied('SELECT id::dou| FROM customers', 'double precision', real).doc).toBe(
      'SELECT id::double precision FROM customers',
    );
    expect(
      applied('SELECT cast(id as tim|) FROM customers', 'timestamp with time zone', real).doc,
    ).toBe('SELECT cast(id as timestamp with time zone) FROM customers');
    expect(labels('SELECT id::pg_catalog.| FROM customers', 'type', real)).toEqual([
      'int4',
      'bool',
      'timestamptz',
    ]);
    expect(labels('|', 'function')).toEqual([]);
  });

  it('places calls outside retained quoted function names and reuses their existing parentheses', () => {
    const existing = applied('SELECT "customer_l|"(1)', 'customer_label');
    expect(existing.doc).toBe('SELECT "customer_label"(1)');
    expect(existing.anchor).toBe(existing.doc.indexOf('(') + 1);
    const fresh = applied('SELECT "customer_l|"', 'customer_label');
    expect(fresh.doc).toBe('SELECT "customer_label"()');
    expect(fresh.anchor).toBe(fresh.doc.length - 1);
    expect(applied('SELECT "customer_l|TAIL"', 'customer_label').doc).toBe(
      'SELECT "customer_labelTAIL"()',
    );
    const unquotedTail = applied('SELECT customer_l|TAIL(7)', 'customer_label');
    expect(unquotedTail.doc).toBe('SELECT customer_labelTAIL(7)');
    expect(unquotedTail.anchor).toBe(unquotedTail.doc.indexOf('(') + 1);
    expect(applied('SELECT customer_l|TAIL', 'customer_label').doc).toBe(
      'SELECT customer_labelTAIL()',
    );
    expect(applied('SELECT public."customer_l|"(1)', 'customer_label').doc).toBe(
      'SELECT public."customer_label"(1)',
    );
    expect(applied('SELECT "customer_l|"(1)', 'analytics.customer_label').doc).toBe(
      'SELECT analytics."customer_label"(1)',
    );
    const noArguments = applied('SELECT "no|"()', 'now');
    expect(noArguments.doc).toBe('SELECT "now"()');
    expect(noArguments.anchor).toBe(noArguments.doc.length);
    const named: SchemaInfo = {
      ...metadata,
      routines: [
        { schema: 'public', name: 'CustomerLabel', arguments: 'id integer', returnType: 'text' },
        { schema: 'public', name: 'A"B', arguments: 'id integer', returnType: 'text' },
      ],
    };
    expect(applied('SELECT "Cust|"(1)', 'CustomerLabel', named).doc).toBe(
      'SELECT "CustomerLabel"(1)',
    );
    expect(applied('SELECT "A""|"(1)', 'A"B', named).doc).toBe('SELECT "A""B"(1)');
  });

  it('ranks function argument types for partial calls and narrows overloads using known arguments', () => {
    const typed: SchemaInfo = {
      ...metadata,
      routines: [
        ...metadata.routines,
        {
          schema: 'public',
          name: 'choose_value',
          arguments: 'key integer, fallback text',
          returnType: 'text',
        },
        {
          schema: 'public',
          name: 'choose_value',
          arguments: 'key text, fallback numeric',
          returnType: 'numeric',
        },
      ],
    };
    for (const smart of [false, true]) {
      const source = sqlCompletionSource(typed, smart);
      const unconstrained = result(
        'SELECT coalesce(|) FROM customers',
        typed,
        source,
      )!.options.filter((option) => option.type === 'property');
      expect(unconstrained.map((option) => option.label)).toEqual(['id', 'display_name']);
      const options = result('SELECT choose_value(1, |) FROM customers', typed, source)!.options;
      expect(options.findIndex((option) => option.label === 'display_name')).toBeLessThan(
        options.findIndex((option) => option.label === 'id'),
      );
      const nested = result(
        'SELECT choose_value(coalesce(id, 0), |) FROM customers',
        typed,
        source,
      )!.options;
      expect(nested.findIndex((option) => option.label === 'display_name')).toBeLessThan(
        nested.findIndex((option) => option.label === 'id'),
      );
      const numeric = result(
        "SELECT choose_value('key'::text, |) FROM customers",
        typed,
        source,
      )!.options;
      expect(numeric.findIndex((option) => option.label === 'id')).toBeLessThan(
        numeric.findIndex((option) => option.label === 'display_name'),
      );
    }
  });
  it('honors named, optional and variadic parameters without treating commas in nested calls as argument boundaries', () => {
    const typed: SchemaInfo = {
      ...metadata,
      routines: [
        {
          schema: 'public',
          name: 'render',
          arguments: "key integer, title text DEFAULT 'untitled'::text",
          returnType: 'text',
        },
        {
          schema: 'public',
          name: 'combine',
          arguments: 'VARIADIC values text[]',
          returnType: 'text',
        },
      ],
    };
    const invalid = result(
      'SELECT render(true, |) FROM customers',
      typed,
      sqlCompletionSource(typed, true),
    )!.options.filter((option) => option.type === 'property');
    expect(invalid.map((option) => option.label)).toEqual(['id', 'display_name']);
    for (const marked of [
      'SELECT render(title => |) FROM customers',
      'SELECT render(1, |) FROM customers',
      'SELECT combine(display_name, |) FROM customers',
    ]) {
      const options = result(marked, typed, sqlCompletionSource(typed, true))!.options;
      expect(options.findIndex((option) => option.label === 'display_name')).toBeLessThan(
        options.findIndex((option) => option.label === 'id'),
      );
    }
  });
  it('uses typed expressions and function results for comparison and nested scalar SELECT expectations', () => {
    const typed: SchemaInfo = {
      ...metadata,
      routines: [
        ...metadata.routines,
        { schema: 'public', name: 'number_value', arguments: 'key integer', returnType: 'integer' },
      ],
    };
    for (const marked of [
      'SELECT * FROM customers WHERE id::text = |',
      'SELECT * FROM customers WHERE customer_label(id) = |',
      'SELECT * FROM customers WHERE id::text = (SELECT | FROM orders)',
    ]) {
      const options = result(marked, typed, sqlCompletionSource(typed, true))!.options;
      const text = options.findIndex((option) => option.label === 'display_name');
      const numeric = options.findIndex((option) => ['id', 'order_id'].includes(option.label));
      expect(text).toBeGreaterThanOrEqual(0);
      expect(text).toBeLessThan(numeric);
    }
  });
  it('propagates IN, BETWEEN and CASE expectations without leaking argument or nested-query aliases', () => {
    const typed: SchemaInfo = {
      ...metadata,
      tables: [
        {
          ...metadata.tables[0],
          columns: [
            ...metadata.tables[0].columns,
            { name: 'active', dataType: 'boolean', nullable: false, primaryKey: false },
          ],
        },
        ...metadata.tables.slice(1),
      ],
    };
    for (const marked of [
      'SELECT * FROM customers WHERE id IN (|)',
      'SELECT * FROM customers WHERE id BETWEEN 1 AND |',
      'SELECT * FROM customers WHERE CASE WHEN active THEN id ELSE 0 END = |',
    ]) {
      const options = result(marked, typed, sqlCompletionSource(typed, true))!.options;
      expect(options.findIndex((option) => option.label === 'id')).toBeLessThan(
        options.findIndex((option) => option.label === 'display_name'),
      );
    }
    const options = result(
      'SELECT CASE WHEN | THEN display_name ELSE NULL END FROM customers',
      typed,
      sqlCompletionSource(typed, true),
    )!.options;
    expect(options[0].label).toBe('active');
    const branches = result(
      "SELECT CASE WHEN id > 0 THEN 'yes' ELSE | END FROM customers",
      typed,
      sqlCompletionSource(typed, true),
    )!.options;
    expect(branches.findIndex((option) => option.label === 'display_name')).toBeLessThan(
      branches.findIndex((option) => option.label === 'id'),
    );
  });
  it('prefers the nearest lexical columns and suppresses shadowed outer unqualified names', () => {
    const options = result(
      'SELECT * FROM customers c WHERE EXISTS (SELECT | FROM orders o)',
    )!.options;
    expect(options.filter((option) => option.label === 'customer_id')).toHaveLength(1);
    expect(options.findIndex((option) => option.label === 'customer_id')).toBeLessThan(
      options.findIndex((option) => option.label === 'display_name'),
    );
    const repeated: SchemaInfo = {
      ...metadata,
      tables: [...metadata.tables, { ...metadata.tables[0], name: 'inner_customers' }],
    };
    const nested = result(
      'SELECT * FROM customers c WHERE EXISTS (SELECT | FROM inner_customers i)',
      repeated,
    )!.options;
    expect(nested.filter((option) => option.label === 'id')).toHaveLength(1);
    expect(nested.filter((option) => option.label === 'c.id')).toHaveLength(0);
    expect(
      labels(
        'SELECT * FROM customers c WHERE EXISTS (SELECT c.| FROM inner_customers i)',
        'property',
        repeated,
      ),
    ).toContain('id');
  });
  it('promotes identifier word initials over incidental fuzzy subsequences while preserving prefix matches', () => {
    const typed: SchemaInfo = {
      ...metadata,
      tables: [
        {
          ...metadata.tables[0],
          columns: [
            { name: 'added_note', dataType: 'text', nullable: true, primaryKey: false },
            ...metadata.tables[0].columns,
          ],
        },
      ],
    };
    expect(labels('SELECT dn| FROM customers', 'property', typed)[0]).toBe('display_name');
    expect(labels('SELECT dis| FROM customers', 'property', typed)[0]).toBe('display_name');
  });

  it('boosts curated PostGIS routines and demotes internal _st_ helpers when PostGIS is installed', () => {
    const postgisSchema: SchemaInfo = {
      ...metadata,
      extensions: [{ name: 'postgis', schema: 'public', version: '3.4.2' }],
      routines: [
        ...metadata.routines,
        {
          schema: 'public',
          name: '_st_distance',
          arguments: 'geometry, geometry',
          returnType: 'double precision',
        },
        {
          schema: 'public',
          name: 'st_distance',
          arguments: 'geometry, geometry',
          returnType: 'double precision',
        },
      ],
    };
    const options = labels('SELECT st_|', 'function', postgisSchema);
    expect(options.indexOf('st_distance')).toBeLessThan(options.indexOf('_st_distance'));
  });
});
