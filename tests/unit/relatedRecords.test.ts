import { describe, expect, it } from 'vitest';
import type { ForeignKeyInfo, SchemaInfo, StatementResult } from '../../src/shared/types';
import {
  addGridRow,
  deleteGridRows,
  emptyGridDraft,
  gridDisplayRows,
  setGridCell,
} from '../../src/renderer/grid/gridDrafts';
import {
  relatedRecordChoices,
  relatedRecordFilters,
  relatedQuerySql,
} from '../../src/renderer/grid/relatedRecords';

const key: ForeignKeyInfo = {
  schema: 'sales',
  table: 'orders',
  columns: ['tenant_id', 'customer_id'],
  referencedSchema: 'people',
  referencedTable: 'customers',
  referencedColumns: ['tenant', 'id'],
};
const schema: SchemaInfo = {
  schemas: ['sales', 'people'],
  searchPath: ['sales'],
  routines: [],
  tables: [],
  foreignKeys: [key],
};
function result(
  table = 'orders',
  names = ['id', 'tenant_id', 'customer_id', 'description'],
  rows: unknown[][] = [[1, 'company', 'customer', 'unchanged']],
): StatementResult {
  return {
    command: 'SELECT',
    columns: names.map((name) => ({ name, dataTypeId: 25 })),
    rows,
    rowCount: rows.length,
    truncated: false,
    page: {
      token: 'page',
      offset: 0,
      limit: 100,
      totalRows: rows.length,
      hasNext: false,
      sort: [],
    },
    edit: {
      token: 'edit',
      resultId: 'result',
      schema: table === 'orders' ? 'sales' : 'people',
      table,
      columns: names.map((name) => ({
        name,
        nullable: true,
        primaryKey: name === 'id',
        generated: false,
        hasDefault: false,
      })),
    },
  };
}
function choices(statement = result(), draft = emptyGridDraft()) {
  return relatedRecordChoices(
    statement,
    gridDisplayRows(statement.rows, draft)[0],
    draft,
    schema,
    'console:result',
  );
}

describe('related-record navigation', () => {
  it('maps ordered composite keys using native base-column metadata despite display aliases', () => {
    const statement = result(
      'orders',
      ['customer_id', 'description', 'tenant_id', 'id'],
      [['user', 'text', 'org', 4]],
    );
    statement.columns[0].name = 'customer_alias';
    expect(choices(statement)[0]).toMatchObject({
      direction: 'referenced',
      sourceColumns: [2, 0],
      unavailable: null,
      request: {
        originSessionId: 'console:result',
        origin: { schema: 'sales', table: 'orders', row: 0 },
        target: { schema: 'people', table: 'customers' },
        filters: [
          { column: 'tenant', value: 'org' },
          { column: 'id', value: 'user' },
        ],
      },
    });
  });

  it('finds incoming records and preserves value text for native parameterized filters', () => {
    const statement = result(
      'customers',
      ['id', 'tenant'],
      [["x'\\; DROP TABLE customers;--", 'NULL']],
    );
    const request = choices(statement)[0].request!;
    expect(request.direction).toBe('referencing');
    expect(request.filters).toEqual([
      { column: 'tenant_id', value: 'NULL' },
      { column: 'customer_id', value: "x'\\; DROP TABLE customers;--" },
    ]);
    expect(relatedRecordFilters(request, result())).toEqual([
      { column: 1, operator: 'eq', value: 'NULL' },
      { column: 2, operator: 'eq', value: "x'\\; DROP TABLE customers;--" },
    ]);
  });

  it('requires a direct native relation descriptor instead of trusting matching column labels', () => {
    const statement = result();
    statement.edit = null;
    expect(choices(statement)).toEqual([]);
  });

  it('disables composite keys with a missing or duplicate source-column mapping', () => {
    expect(choices(result('orders', ['id', 'customer_id'], [[1, 2]]))[0]).toMatchObject({
      request: null,
      unavailable: 'Include tenant_id, customer_id in the result to browse this relationship.',
    });
    const duplicate = result('orders', ['id', 'customer_id', 'tenant_id', 'tenant_id']);
    expect(choices(duplicate)[0].request).toBeNull();
  });

  it('does not navigate NULL or missing key values while allowing empty strings and false', () => {
    expect(
      choices(result('orders', undefined, [[1, null, 'customer', 'description']]))[0].unavailable,
    ).toMatch(/NULL/);
    expect(choices(result('orders', undefined, [[1, 'tenant']]))[0].request).toBeNull();
    expect(
      choices(result('orders', undefined, [[1, '', false, 'description']]))[0].request?.filters,
    ).toEqual([
      { column: 'tenant', value: '' },
      { column: 'id', value: 'false' },
    ]);
  });

  it('does not silently navigate with unsubmitted relationship edits', () => {
    const statement = result();
    const row = gridDisplayRows(statement.rows, emptyGridDraft())[0];
    for (const value of [
      { kind: 'value' as const, value: 'changed' },
      { kind: 'null' as const },
      { kind: 'default' as const },
    ]) {
      const draft = setGridCell(emptyGridDraft(), row, 2, value, statement.rows);
      expect(choices(statement, draft)[0]).toMatchObject({
        request: null,
        unavailable: 'Submit or revert changes to the relationship columns first.',
      });
    }
    const draft = setGridCell(
      emptyGridDraft(),
      row,
      3,
      { kind: 'value', value: 'changed description' },
      statement.rows,
    );
    expect(choices(statement, draft)[0].request).not.toBeNull();
    expect(draft.updated[0][3]).toEqual({ kind: 'value', value: 'changed description' });
  });

  it('keeps deleted and unsaved new rows from pretending to have a server identity', () => {
    const statement = result();
    expect(
      choices(statement, deleteGridRows(emptyGridDraft(), new Set(['row-0'])))[0].unavailable,
    ).toMatch(/deletion/);
    const draft = addGridRow(emptyGridDraft(), 4);
    const row = gridDisplayRows(statement.rows, draft).at(-1)!;
    expect(relatedRecordChoices(statement, row, draft, schema, 'result')[0].unavailable).toMatch(
      /new row/,
    );
  });

  it('rejects values whose PostgreSQL key text cannot be represented safely', () => {
    for (const value of [{ a: 1 }, ['a'], Number.POSITIVE_INFINITY, Number.NaN, 9007199254740992])
      expect(choices(result('orders', undefined, [[1, 'tenant', value]]))[0].request).toBeNull();
    expect(
      choices(result('orders', undefined, [[1, 'tenant', '9007199254740993']]))[0].request
        ?.filters[1].value,
    ).toBe('9007199254740993');
  });

  it('deduplicates loaded keys and skips malformed metadata without changing direction', () => {
    const statement = result();
    const keys = {
      ...schema,
      foreignKeys: [
        key,
        key,
        { ...key, columns: [] },
        { ...key, columns: ['tenant_id'] },
        { ...key, columns: ['tenant_id', 'tenant_id'] },
      ],
    };
    expect(
      relatedRecordChoices(
        statement,
        gridDisplayRows(statement.rows, emptyGridDraft())[0],
        emptyGridDraft(),
        keys,
        'result',
      ),
    ).toHaveLength(1);
  });

  it('supports both directions for self-referencing relationships', () => {
    const selfKey = {
      schema: 'sales',
      table: 'orders',
      columns: ['parent'],
      referencedSchema: 'sales',
      referencedTable: 'orders',
      referencedColumns: ['id'],
    };
    const statement = result('orders', ['id', 'parent'], [[2, 1]]);
    expect(
      relatedRecordChoices(
        statement,
        gridDisplayRows(statement.rows, emptyGridDraft())[0],
        emptyGridDraft(),
        { ...schema, foreignKeys: [selfKey] },
        'result',
      ).map((choice) => choice.direction),
    ).toEqual(['referenced', 'referencing']);
  });

  it('validates the actual target table and filter capability before building parameters', () => {
    const request = choices()[0].request!;
    const target = result('customers', ['tenant', 'id'], [['company', 'customer']]);
    expect(relatedRecordFilters(request, target)).toEqual([
      { column: 0, operator: 'eq', value: 'company' },
      { column: 1, operator: 'eq', value: 'customer' },
    ]);
    expect(() => relatedRecordFilters(request, result())).toThrow(/safe database filter/);
    expect(() => relatedRecordFilters(request, { ...target, page: null })).toThrow(
      /safe database filter/,
    );
    expect(() => relatedRecordFilters(request, result('customers', ['id']))).toThrow(/tenant/);
    expect(() => relatedRecordFilters({ ...request, filters: [] }, target)).toThrow(/unambiguous/);
  });

  it('retains safe relationship mappings for a source protected by read-only policy', () => {
    const statement = result();
    statement.edit!.readOnly = true;
    const request = choices(statement)[0].request!;
    const target = result('customers', ['tenant', 'id']);
    target.edit!.readOnly = true;
    expect(relatedRecordFilters(request, target)).toEqual([
      { column: 0, operator: 'eq', value: 'company' },
      { column: 1, operator: 'eq', value: 'customer' },
    ]);
  });

  it('renders repeatable SQL with quoted identifiers and escape strings independent of session string settings', () => {
    const request = choices()[0].request!;
    const sql = relatedQuerySql({
      ...request,
      target: { schema: 'tenant"schema', table: 'select' },
      filters: [
        { column: 'strange"key', value: "O'Reilly\\path\n\r\tGrüße 🐦" },
        { column: 'id', value: "'); DROP TABLE x;--" },
      ],
    });
    expect(sql).toBe(
      'SELECT *\nFROM "tenant""schema"."select"\nWHERE "strange""key" = E\'O\'\'Reilly\\\\path\\u000a\\u000d\\u0009Grüße 🐦\'\n  AND "id" = E\'\'\'); DROP TABLE x;--\';',
    );
    expect(
      relatedQuerySql({ ...request, filters: [{ column: 'id', value: '\b\f\v\x01\x7f' }] }),
    ).toContain("E'\\u0008\\u000c\\u000b\\u0001\\u007f'");
  });

  it('does not render an unfiltered query or a zero-byte SQL token', () => {
    const request = choices()[0].request!;
    expect(() => relatedQuerySql({ ...request, filters: [] })).toThrow(/unambiguous/);
    expect(() =>
      relatedQuerySql({ ...request, filters: [{ column: 'id', value: 'a\0b' }] }),
    ).toThrow(/zero byte/);
    expect(() => relatedQuerySql({ ...request, target: { schema: 'a\0b', table: 'x' } })).toThrow(
      /identifier/,
    );
    expect(() => relatedQuerySql({ ...request, target: { schema: 'a', table: '' } })).toThrow(
      /identifier/,
    );
  });
});
