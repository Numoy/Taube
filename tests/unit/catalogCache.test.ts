import { describe, expect, it, vi } from 'vitest';
import type { SchemaInfo } from '../../src/shared/types';
import {
  CatalogRequestQueue,
  catalogForSql,
  catalogTableKey,
  mergeCatalogDetails,
  missingCatalogDetails,
  tableDetailsLoaded,
} from '../../src/renderer/explorer/catalogCache';

const summary = (): SchemaInfo => ({
  schemas: ['public'],
  searchPath: ['public'],
  tables: ['customers', 'orders', 'unrelated'].map((name) => ({
    schema: 'public',
    name,
    kind: 'table',
    columns: [],
  })),
  routines: [],
  catalog: { complete: false, loadedTables: [], loadedSchemas: [] },
});

describe('incremental catalog', () => {
  it('resolves aliases, CTEs and nested SQL to only referenced base tables', () => {
    const request = catalogForSql(
      'WITH c AS (SELECT * FROM public.customers) SELECT c.id FROM c WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);',
      summary(),
    );
    expect(request?.mode).toBe('details');
    if (request?.mode !== 'details') throw new Error('Expected catalog details');
    expect(request.tables.map((table) => table.name).sort()).toEqual(['customers', 'orders']);
    expect(request.schemas).toEqual(['public', 'pg_catalog']);
  });

  it('merges selected details without dropping unrelated object names and removes confirmed missing tables', () => {
    const base = summary();
    const key = catalogTableKey({ schema: 'public', name: 'customers' });
    const merged = mergeCatalogDetails(base, {
      schemas: [],
      searchPath: [],
      tables: [
        {
          ...base.tables[0],
          columns: [{ name: 'id', dataType: 'integer', nullable: false, primaryKey: true }],
        },
      ],
      routines: [],
      catalog: { complete: false, loadedTables: [key], loadedSchemas: [] },
    });
    expect(merged.tables).toHaveLength(3);
    expect(merged.tables[0].columns).toHaveLength(1);
    expect(tableDetailsLoaded(merged, base.tables[0])).toBe(true);
    expect(missingCatalogDetails(merged, [base.tables[0]])).toBeNull();
    const removed = mergeCatalogDetails(merged, {
      schemas: [],
      searchPath: [],
      tables: [],
      routines: [],
      catalog: { complete: false, loadedTables: [key], loadedSchemas: [] },
    });
    expect(removed.tables.map((table) => table.name)).toEqual(['orders', 'unrelated']);
    expect(removed.searchPath).toEqual(['public']);
  });

  it('treats legacy complete caches as complete without issuing redundant loads', () => {
    const schema = summary();
    delete schema.catalog;
    expect(catalogForSql('SELECT * FROM customers', schema)).toBeNull();
    expect(missingCatalogDetails(schema, schema.tables, ['public'])).toBeNull();
  });

  it('coalesces requests, serializes one source, and prevents responses after invalidation', async () => {
    const queue = new CatalogRequestQueue();
    let release!: () => void;
    let firstCurrent!: () => boolean;
    const first = vi.fn(async (isCurrent: () => boolean) => {
      firstCurrent = isCurrent;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const later = vi.fn(async () => {});
    const a = queue.enqueue('one', 'target', { mode: 'summary' }, first);
    const duplicate = queue.enqueue('one', 'target', { mode: 'summary' }, first);
    expect(a).toBe(duplicate);
    const b = queue.enqueue('one', 'target', { mode: 'full' }, later);
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    queue.clear();
    expect(firstCurrent()).toBe(false);
    release();
    await Promise.all([a, b]);
    expect(later).not.toHaveBeenCalled();
    await queue.enqueue('one', 'new-target', { mode: 'full' }, later);
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('requests extension schemas during incremental catalog loading and preserves extensions on merge', () => {
    const withExtensions: SchemaInfo = {
      ...summary(),
      extensions: [{ name: 'postgis', schema: 'extensions', version: '3.4.2' }],
    };
    const request = catalogForSql('SELECT * FROM customers', withExtensions);
    expect(request?.mode).toBe('details');
    if (request?.mode !== 'details') throw new Error('Expected catalog details');
    expect(request.schemas).toEqual(['public', 'pg_catalog', 'extensions']);
    const merged = mergeCatalogDetails(withExtensions, {
      schemas: [],
      searchPath: [],
      tables: [],
      routines: [],
      catalog: { complete: false, loadedTables: [], loadedSchemas: ['extensions'] },
    });
    expect(merged.extensions).toEqual([
      { name: 'postgis', schema: 'extensions', version: '3.4.2' },
    ]);
  });
});
