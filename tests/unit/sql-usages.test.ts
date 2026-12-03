import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { SchemaInfo } from '../../src/shared/types';
import {
  createSqlSymbolResolver,
  resolveSqlSymbols,
} from '../../src/renderer/editor/sqlNavigation';
import {
  findSqlUsages,
  findSqlUsagesAsync,
  mergeSqlUsageDocuments,
  relocateSqlUsage,
  sqlFileTabName,
  type SqlUsageDocument,
  type SqlUsageTarget,
} from '../../src/renderer/editor/sqlUsages';
const metadata: SchemaInfo = {
  schemas: ['public', 'audit'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', nullable: false, primaryKey: true },
        { name: 'A"B', dataType: 'text', nullable: true, primaryKey: false },
      ],
    },
    {
      schema: 'audit',
      name: 'customers',
      kind: 'table',
      columns: [{ name: 'id', dataType: 'bigint', nullable: false, primaryKey: true }],
    },
    {
      schema: 'public',
      name: 'orders',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'bigint', nullable: false, primaryKey: true },
        { name: 'customer_id', dataType: 'integer', nullable: false, primaryKey: false },
      ],
    },
  ],
  routines: [
    { schema: 'public', name: 'render', arguments: 'key integer', returnType: 'text' },
    { schema: 'public', name: 'render', arguments: 'key text', returnType: 'text' },
  ],
  types: [{ schema: 'public', name: 'status', kind: 'enum', values: ['active'] }],
};
function document(id: string, sql: string, sourceId: string | null = 'alpha'): SqlUsageDocument {
  return { id, name: `${id}.sql`, sql, sourceId, metadata, kind: 'file' };
}
function target(
  marked: string,
  documentId = 'one',
  sourceId: string | null = 'alpha',
): SqlUsageTarget {
  const from = marked.indexOf('|'),
    text = marked.replace('|', '');
  const state = EditorState.create({
    doc: text,
    selection: EditorSelection.cursor(from),
    extensions: [sql({ dialect: PostgreSQL })],
  });
  const symbol = resolveSqlSymbols(state, metadata)[0];
  expect(symbol).toBeDefined();
  return { documentId, sourceId, symbol };
}
const references = (result: ReturnType<typeof findSqlUsages>, documents: SqlUsageDocument[]) =>
  result.usages.map((usage) =>
    documents.find((document) => document.id === usage.documentId)!.sql.slice(usage.from, usage.to),
  );
describe('scope-aware SQL usages over supplied project documents', () => {
  it('matches exact physical column identities across aliases while excluding comments, strings, other schemas and sources', () => {
    const docs = [
      document(
        'one',
        "SELECT c.id, c.id FROM customers c; -- c.id\nSELECT 'id', x.id FROM audit.customers x;",
      ),
      document('two', 'SELECT renamed.id FROM public.customers renamed WHERE renamed.id=1;'),
      document('other', 'SELECT id FROM customers;', 'beta'),
    ];
    const result = findSqlUsages(target('SELECT c.i|d FROM customers c;'), docs);
    expect(references(result, docs)).toEqual(['id', 'id', 'id', 'id']);
    expect(result.searchedDocuments).toBe(2);
    expect(result.skippedDocuments).toBe(1);
    expect(result.usages.every((usage) => !usage.ambiguous)).toBe(true);
    expect(result.usages.at(-1)).toMatchObject({
      documentId: 'two',
      documentName: 'two.sql',
      kind: 'file',
      line: 1,
      column: 63,
    });
  });
  it('catalog column targets include renamed references while local alias targets keep their exact declaration', () => {
    const query = 'SELECT c.client_key FROM customers c(client_key);';
    const docs = [document('one', query)];
    const physical = findSqlUsages(target('SELECT c.i|d FROM customers c;'), docs);
    expect(references(physical, docs)).toEqual(['client_key']);
    const catalogTarget = target('SELECT c.i|d FROM customers c;');
    catalogTarget.symbol = { ...catalogTarget.symbol, tableInfo: undefined, columnInfo: undefined };
    expect(references(findSqlUsages(catalogTarget, docs), docs)).toEqual(['client_key']);
    const local = findSqlUsages(target('SELECT c.client_k|ey FROM customers c(client_key);'), docs);
    expect(references(local, docs)).toEqual(['client_key']);
    expect(local.usages[0].from).toBe(query.indexOf('client_key'));
  });
  it('excludes verified DDL declaration ranges while retaining references in its SELECT body', () => {
    const query = 'CREATE VIEW id AS SELECT id FROM public.customers;';
    const ddl = {
      ...document('view', query),
      kind: 'ddl' as const,
      declarations: [{ from: query.indexOf('id'), to: query.indexOf('id') + 2 }],
    };
    const result = findSqlUsages(target('SELECT c.i|d FROM customers c;'), [ddl]);
    expect(result.usages.map((usage) => usage.from)).toEqual([query.indexOf('SELECT id') + 7]);
    expect(result.usages[0].kind).toBe('ddl');
  });
  it('keeps nested local aliases shadow-aware and excludes their declarations and independent documents', () => {
    const query = 'SELECT c.id, (SELECT c.id FROM orders c) FROM customers c WHERE c.id=1;';
    const docs = [document('one', query), document('two', query)];
    const result = findSqlUsages(
      target('SELECT |c.id, (SELECT c.id FROM orders c) FROM customers c WHERE c.id=1;'),
      docs,
    );
    expect(references(result, docs)).toEqual(['c', 'c']);
    expect(result.usages.map((usage) => usage.from)).toEqual([7, query.lastIndexOf('c.id')]);
    expect(result.searchedDocuments).toBe(1);
    expect(result.skippedDocuments).toBe(1);
  });
  it('isolates CTE and projected column declarations from nested same-name CTEs and finds local references without metadata', () => {
    const query =
      'WITH named AS (SELECT 1 AS key) SELECT n.key FROM named n WHERE EXISTS (WITH named AS (SELECT 2 AS key) SELECT 1 FROM named);';
    const docs = [document('one', query, null)];
    docs[0].metadata = null;
    const result = findSqlUsages(
      target(
        'WITH named AS (SELECT 1 AS key) SELECT n.key FROM nam|ed n WHERE EXISTS (WITH named AS (SELECT 2 AS key) SELECT 1 FROM named);',
        'one',
        null,
      ),
      docs,
    );
    expect(references(result, docs)).toEqual(['named']);
    expect(result.usages[0].from).toBe(query.indexOf('FROM named') + 5);
    const column = findSqlUsages(
      target('WITH named AS (SELECT 1 AS key) SELECT n.k|ey FROM named n;', 'one', null),
      [document('one', 'WITH named AS (SELECT 1 AS key) SELECT n.key FROM named n;', null)],
    );
    expect(column.usages).toHaveLength(1);
  });
  it('distinguishes exact routine overloads and types while preserving quoted identifier spans', () => {
    const docs = [
      document(
        'one',
        'SELECT render(1), render(\'text\'::text), \'active\'::status, c."A""B" FROM customers c;',
      ),
    ];
    expect(references(findSqlUsages(target('SELECT ren|der(1);'), docs), docs)).toEqual(['render']);
    expect(references(findSqlUsages(target("SELECT 'active'::sta|tus;"), docs), docs)).toEqual([
      'status',
    ]);
    expect(
      references(findSqlUsages(target('SELECT c."A""|B" FROM customers c;'), docs), docs),
    ).toEqual(['"A""B"']);
  });
  it('marks possible ambiguous references instead of presenting them as definite bindings', () => {
    const docs = [
      document('one', 'SELECT id FROM customers c JOIN orders o ON c.id=o.customer_id;'),
    ];
    const result = findSqlUsages(target('SELECT c.i|d FROM customers c;'), docs);
    expect(result.usages).toHaveLength(2);
    expect(result.usages.map((usage) => usage.ambiguous)).toEqual([true, false]);
  });
  it('reports bounded and unsupported searches explicitly without scanning an unrelated document', () => {
    const large = document('large', ' '.repeat(1_048_577));
    const wanted = target('SELECT * FROM cust|omers;');
    const result = findSqlUsages(wanted, [large, document('one', 'SELECT * FROM customers;')], {
      maxBytes: 1024,
    });
    expect(result).toMatchObject({ searchedDocuments: 1, skippedDocuments: 1, truncated: true });
    expect(result.usages).toHaveLength(1);
    expect(
      findSqlUsages({ ...wanted, sourceId: null }, [
        document('one', 'SELECT * FROM customers;', null),
      ]).unsupportedReason,
    ).toBeTruthy();
    expect(
      findSqlUsages({ ...wanted, symbol: { id: 'unknown', kind: 'column', name: 'unknown' } }, [])
        .unsupportedReason,
    ).toBeTruthy();
  });
  it('batch resolution preserves single-caret results across statements and merges escaped quoted tokens', () => {
    const query = 'SELECT c."A""B", c.id FROM customers c; SELECT id FROM audit.customers;';
    const state = EditorState.create({ doc: query, extensions: [sql({ dialect: PostgreSQL })] });
    const resolver = createSqlSymbolResolver(state, metadata);
    const identifiers = resolver.identifiers();
    expect(
      identifiers.filter((token) => query.slice(token.from, token.to) === '"A""B"'),
    ).toHaveLength(1);
    for (const token of identifiers) {
      const at = Math.min(token.from + 1, token.to);
      expect(resolver.resolve(at)).toEqual(
        resolveSqlSymbols(state.update({ selection: EditorSelection.cursor(at) }).state, metadata),
      );
    }
    expect(resolver.resolve(-1)).toEqual([]);
    expect(resolver.resolve(query.length + 1)).toEqual([]);
  });
});

describe('project SQL file usage scope and exact refreshed locations', () => {
  it('canonical open buffers override disk without widening explicitly bound source scope', () => {
    const open = [
      document('unsaved', 'SELECT id FROM customers WHERE id=1;'),
      document('other', 'SELECT id FROM customers;', 'beta'),
    ].map((doc, at) => ({ ...doc, path: at ? '/sql/other.sql' : '/SQL/Edited.sql' }));
    const files = [
      { path: '/sql/edited.sql', name: 'edited.sql', sql: 'SELECT missing FROM customers;' },
      { path: '/sql/other.sql', name: 'other.sql', sql: 'SELECT id FROM customers;' },
      { path: '/sql/nested/edited.sql', name: 'edited.sql', sql: 'SELECT id FROM customers;' },
    ];
    const docs = mergeSqlUsageDocuments(
      open,
      files,
      { '/SQL/Edited.sql': '/sql/edited.sql' },
      'alpha',
      metadata,
    );
    expect(docs).toHaveLength(3);
    expect(docs[0]).toMatchObject({ path: '/sql/edited.sql', sql: open[0].sql, id: 'unsaved' });
    const result = findSqlUsages(target('SELECT i|d FROM customers;'), docs);
    expect(result.usages.map((usage) => usage.path)).toEqual([
      '/sql/edited.sql',
      '/sql/edited.sql',
      '/sql/nested/edited.sql',
    ]);
    const unbound = mergeSqlUsageDocuments(
      [{ ...open[0], sourceId: null, metadata: null }],
      [],
      {},
      'alpha',
      metadata,
    );
    expect(unbound[0]).toMatchObject({ sourceId: 'alpha', metadata });
  });
  it('searches more than 100 documents and over one MiB without the old silent cap', async () => {
    const docs = Array.from({ length: 130 }, (_, at) =>
      document(`file-${at}`, `${' '.repeat(9000)}SELECT id FROM customers;`),
    );
    const result = await findSqlUsagesAsync(target('SELECT i|d FROM customers;'), docs);
    expect(result.searchedDocuments).toBe(130);
    expect(result.usages).toHaveLength(130);
    expect(result.truncated).toBe(false);
  });
  it('caps actual references explicitly and cancels after a real asynchronous checkpoint', async () => {
    const docs = [document('one', 'SELECT id, id, id FROM customers;')];
    const capped = findSqlUsages(target('SELECT i|d FROM customers;'), docs, { maxUsages: 2 });
    expect(capped.usages).toHaveLength(2);
    expect(capped.truncated).toBe(true);
    expect(capped.warnings).toContain('The reference result limit was reached.');
    const controller = new AbortController();
    let checkpoints = 0;
    await expect(
      findSqlUsagesAsync(target('SELECT i|d FROM customers;'), docs, {
        signal: controller.signal,
        onProgress: () => {
          checkpoints++;
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(checkpoints).toBe(1);
  });
  it('revalidates unique moved CRLF/emoji references in the editor UTF16 coordinate space', () => {
    const previous = document('file', '-- 😀 original\r\nSELECT c.id FROM customers c;\r\n');
    const wanted = target('SELECT c.i|d FROM customers c;');
    const usage = findSqlUsages(wanted, [previous]).usages[0];
    const current = '-- inserted 😀\r\n' + previous.sql;
    const moved = relocateSqlUsage(wanted, previous, usage, current)!;
    const logical = current.replace(/\r\n?/g, '\n');
    expect(logical.slice(moved.from, moved.to)).toBe('id');
    expect(moved.from).toBe(logical.indexOf('c.id') + 2);
    expect(moved).toMatchObject({ line: 3, column: 10 });
    expect(relocateSqlUsage(wanted, previous, usage, '-- removed\r\nSELECT 1;')).toBeNull();
    const duplicated = document('duplicate', previous.sql + previous.sql);
    const ambiguous = findSqlUsages(wanted, [duplicated]).usages[0];
    expect(relocateSqlUsage(wanted, duplicated, ambiguous, current)).toBeNull();
  });
});

it('uses persistence-safe Unicode SQL file tab labels without changing file identities', () => {
  const name = 'unsafe\n' + '😀'.repeat(150) + '.sql';
  const label = sqlFileTabName(name);
  expect([...label]).toHaveLength(120);
  expect(label).not.toMatch(/\p{Cc}/u);
  expect(sqlFileTabName('\n.sql')).toBe('SQL file');
});
