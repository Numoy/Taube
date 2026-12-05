import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { sql } from '@codemirror/lang-sql';
import { buildSqlConfig } from '../../src/renderer/editor/completion';
import { sqlSemanticDiagnostics } from '../../src/renderer/editor/sqlSemanticDiagnostics';
import type { SchemaInfo } from '../../src/shared/types';

const schema: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  routines: [
    {
      schema: 'public',
      name: 'search_items',
      arguments: 'needle text, take integer DEFAULT 20',
      returnType: 'text',
    },
  ],
  tables: ['items', 'orders'].map((name) => ({
    schema: 'public',
    name,
    kind: 'table',
    columns: [
      { name: 'id', dataType: 'integer', nullable: false, primaryKey: true },
      { name: 'title', dataType: 'text', nullable: false, primaryKey: false },
    ],
  })),
};
const diagnostics = (doc: string, metadata: SchemaInfo | null = schema) =>
  sqlSemanticDiagnostics(
    EditorState.create({ doc, extensions: [sql(buildSqlConfig(metadata))] }),
    metadata,
  );

describe('schema-aware SQL diagnostics', () => {
  it('marks the exact missing column on a resolved alias and handles quoted identifiers', () => {
    const doc = 'SELECT i.missing FROM items i WHERE i.id = 1';
    expect(diagnostics(doc)).toEqual([
      {
        from: 9,
        to: 16,
        severity: 'warning',
        message: 'Column “missing” does not exist on “i” in the loaded schema.',
      },
    ]);
    expect(diagnostics('SELECT "I"."Title" FROM items "I"')[0].message).toContain('“Title”');
    expect(diagnostics('SELECT i.title, i.id FROM items i')).toEqual([]);
  });
  it('flags ambiguous unqualified columns while respecting nested shadowing and output aliases', () => {
    expect(
      diagnostics('SELECT id FROM items i JOIN orders o ON i.id = o.id').map(
        (item) => item.message,
      ),
    ).toEqual(['Column “id” is ambiguous. Qualify it with “i” or “o”.']);
    expect(
      diagnostics(
        'SELECT i.title AS title FROM items i JOIN orders o ON i.id = o.id ORDER BY title',
      ),
    ).toEqual([]);
    expect(
      diagnostics(
        'SELECT i.id FROM items i WHERE EXISTS (SELECT id FROM orders o WHERE o.id = i.id)',
      ),
    ).toEqual([]);
    expect(diagnostics('SELECT id FROM items JOIN orders USING (id)')).toEqual([]);
    expect(diagnostics('SELECT id FROM items NATURAL JOIN orders')).toEqual([]);
  });
  it('does not speculate about unloaded, stale, unknown, derived or CTE columns', () => {
    for (const metadata of [
      null,
      { ...schema, catalog: { complete: false, loadedTables: [], loadedSchemas: [] } },
      { ...schema, catalog: { complete: true, loadedTables: [], loadedSchemas: [], stale: true } },
    ])
      expect(diagnostics('SELECT i.missing FROM items i', metadata)).toEqual([]);
    for (const doc of [
      'SELECT u.missing FROM unavailable u',
      'WITH q AS (SELECT * FROM unavailable) SELECT q.id FROM q',
      'SELECT q.id FROM (SELECT * FROM unavailable) q',
      'SELECT i. FROM items i',
      "SELECT 'i.missing' FROM items i",
      'SELECT public.items FROM items i',
      'SELECT i.id::public.custom FROM items i',
    ])
      expect(diagnostics(doc), doc).toEqual([]);
    expect(
      diagnostics('SELECT i.missing FROM items i', {
        ...schema,
        catalog: {
          complete: false,
          loadedTables: [JSON.stringify(['public', 'items'])],
          loadedSchemas: [],
        },
      }),
    ).toHaveLength(1);
  });
  it('checks supported call arity, defaults and explicit schema without inventing type failures', () => {
    expect(diagnostics('SELECT lower(), nullif(1), now(1)').map((item) => item.message)).toEqual([
      '“lower” expects 1 argument; this call has 0.',
      '“nullif” expects 2 arguments; this call has 1.',
      '“now” expects 0 arguments; this call has 1.',
    ]);
    expect(diagnostics('SELECT search_items()')[0].message).toBe(
      'No loaded overload of “search_items” accepts 0 arguments. Check its signature.',
    );
    for (const doc of [
      "SELECT search_items('a')",
      "SELECT search_items('a', 10)",
      'SELECT lower(title) FROM items',
      'SELECT nullif(1, 1), now()',
      'SELECT extension.lower()',
      'SELECT lower(title,',
      "SELECT search_items(take => 1, needle => 'a')",
      'SELECT count(*) FROM items',
    ])
      expect(diagnostics(doc), doc).toEqual([]);
    const partial = {
      ...schema,
      catalog: { complete: false, loadedTables: [], loadedSchemas: [] },
    };
    expect(diagnostics('SELECT search_items()', partial)).toEqual([]);
    expect(diagnostics('SELECT lower()', partial)).toEqual([]);
  });
  it('limits diagnostics to expressions and does not annotate relation or projection declarations', () => {
    for (const doc of [
      'SELECT * FROM public.items',
      'SELECT i.id title FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.id AS id FROM items i JOIN orders o ON i.id = o.id',
      'CREATE TABLE next (id integer)',
      'SELECT i.id FROM items i; SELECT o.id FROM orders o;',
    ])
      expect(diagnostics(doc), doc).toEqual([]);
    expect(diagnostics('SELECT i.bad FROM items i; SELECT o.bad FROM orders o;')).toHaveLength(2);
  });

  it('ignores multi-word type casts and avoids false ambiguity on UPDATE SET targets', () => {
    const extended: SchemaInfo = {
      ...schema,
      tables: schema.tables.map((t) => ({
        ...t,
        columns: [
          ...t.columns,
          { name: 'time', dataType: 'text', nullable: true, primaryKey: false },
          { name: 'zone', dataType: 'text', nullable: true, primaryKey: false },
        ],
      })),
    };
    for (const doc of [
      'SELECT i.id::double precision FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.title::timestamp with time zone FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.id::pg_catalog.int4[] FROM items i JOIN orders o ON i.id = o.id',
      'UPDATE items SET title = o.title FROM orders o WHERE items.id = o.id',
      'UPDATE items SET (title, time) = (o.title, o.time) FROM orders o WHERE items.id = o.id',
    ])
      expect(diagnostics(doc, extended), doc).toEqual([]);

    expect(
      diagnostics(
        'UPDATE items SET title = title FROM orders o WHERE items.id = o.id',
        extended,
      ).map((d) => d.message),
    ).toEqual(['Column “title” is ambiguous. Qualify it with “items” or “o”.']);

    for (const doc of [
      'SELECT i.id::character varying(20), i.id::numeric(10, 2) FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.id::pg_catalog.int4 FROM items i WHERE i.id IS NOT NULL',
      'UPDATE items SET title = lower(i.title) FROM orders o, items i WHERE i.id = o.id',
    ])
      expect(diagnostics(doc, extended), doc).toEqual([]);

    expect(
      diagnostics(
        'UPDATE items SET title = lower(title) FROM orders o WHERE items.id = o.id',
        extended,
      ).map((d) => d.message),
    ).toEqual(['Column “title” is ambiguous. Qualify it with “items” or “o”.']);

    expect(diagnostics('SELECT title FROM items i WHERE i.id = 1 AND i.id = 2', extended)).toEqual(
      [],
    );

    const overloadSchema: SchemaInfo = {
      ...extended,
      routines: [
        {
          schema: 'public',
          name: 'pick_one',
          arguments: 'only_id integer',
          returnType: 'text',
        },
      ],
    };
    expect(diagnostics('SELECT pick_one(1, 2)', overloadSchema).map((d) => d.message)).toEqual([
      'No loaded overload of “pick_one” accepts 2 arguments. Check its signature.',
    ]);
    expect(diagnostics('SELECT greatest()', overloadSchema).map((d) => d.message)).toEqual([
      '“greatest” expects at least 1 arguments; this call has 0.',
    ]);

    for (const doc of [
      'SELECT i.id::title FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.id::public.title FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.id::character varying(20)[] FROM items i JOIN orders o ON i.id = o.id',
      'SELECT i.id::timestamp(6) with time zone FROM items i JOIN orders o ON i.id = o.id',
    ])
      expect(diagnostics(doc, extended), doc).toEqual([]);
  });
});
