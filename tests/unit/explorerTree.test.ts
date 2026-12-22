import { describe, expect, it, vi } from 'vitest';
import {
  explorerWindow,
  indexExplorerSchema,
  parseExplorerTreeState,
} from '../../src/renderer/explorer/explorerTree';
import { buildExplorerRows } from '../../src/renderer/explorer/buildExplorerRows';
import {
  extensionKey,
  publicationKey,
  roleKey,
  rowReference,
  sequenceKey,
  tableKey,
  tableObjectKey,
} from '../../src/renderer/explorer/explorerPersistence';

describe('database explorer indexing and windowing', () => {
  it('indexes each object under its own schema while retaining empty schemas and catalog order', () => {
    const table = { schema: 'other', name: 'sample', kind: 'table' as const, columns: [] };
    const routine = { schema: 'public', name: 'run', arguments: '', returnType: 'void' };
    const type = { schema: 'types', name: 'status', kind: 'enum', values: ['ready'] };
    const indexed = indexExplorerSchema({
      schemas: ['empty', 'public'],
      searchPath: ['public'],
      tables: [table],
      routines: [routine],
      types: [type],
    });
    expect([...indexed.keys()]).toEqual(['empty', 'public', 'other', 'types']);
    expect(indexed.get('empty')).toEqual({ tables: [], routines: [], types: [], sequences: [] });
    expect(indexed.get('other')?.tables).toEqual([table]);
    expect(indexed.get('public')?.routines).toEqual([routine]);
    expect(indexed.get('types')?.types).toEqual([type]);
  });

  it('bounds rendered rows in large trees while retaining an offscreen selected row', () => {
    const offsets = Array.from({ length: 100001 }, (_, index) => index * 24);
    const indices = explorerWindow(offsets, 1200000, 720, [0, 50003, 99999]);
    expect(indices.length).toBeLessThan(55);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    expect(indices).toEqual(expect.arrayContaining([0, 50000, 50003, 50030, 99999]));
    expect(new Set(indices).size).toBe(indices.length);
  });

  it('accounts for taller source errors and clamps empty or overscrolled ranges', () => {
    expect(explorerWindow([0, 84, 108, 132], 90, 24)).toEqual([0, 1, 2]);
    expect(explorerWindow([0], 10000, 500, [-1, 0, 1])).toEqual([]);
    expect(explorerWindow([0, 24, 48], 10000, 500, [1])).toEqual([0, 1]);
  });

  it('restores only valid navigation fields and excludes unexpected data', () => {
    const restored = parseExplorerTreeState(
      JSON.stringify({
        sources: ['alpha', 'alpha', 42],
        schemas: ['alpha:public'],
        selection: ['table', 'source'],
        scrollTop: 120,
        password: 'never retained',
      }),
    );
    expect(restored.sources).toEqual(['alpha']);
    expect(restored.selection).toEqual(['table', 'source']);
    expect(restored.scrollTop).toBe(120);
    expect(restored).not.toHaveProperty('password');
    for (const input of ['invalid', 'null', '42', '{"sources":true,"scrollTop":-5}'])
      expect(parseExplorerTreeState(input).scrollTop).toBe(0);
  });

  it('renders installed extensions with native support details in explorer rows', () => {
    const schemaInfo = {
      schemas: ['public'],
      searchPath: ['public'],
      tables: [],
      routines: [],
      extensions: [
        { name: 'postgis', schema: 'public', version: '3.4.2' },
        { name: 'pg_trgm', schema: 'public', version: '1.6' },
        { name: 'uuid-ossp', schema: 'public', version: '1.1' },
      ],
    };
    const { rows } = buildExplorerRows({
      profiles: [
        {
          id: 'src-1',
          sourcePath: null,
          sourceId: null,
          warnings: [],
          requiresPassword: false,
          config: {
            name: 'Spatial DB',
            host: 'localhost',
            port: 5432,
            database: 'gis',
            user: 'postgres',
            password: '',
            tls: 'disable',
          },
        },
      ],
      profileId: 'src-1',
      connection: null,
      loadingTables: new Set(),
      loadingSchemas: new Set(),
      busy: false,
      cache: { 'src-1': schemaInfo },
      servers: new Map(),
      schemaIndices: new WeakMap(),
      expandedSources: new Set(['src-1']),
      expandedDatabases: new Set(['src-1']),
      expandedSchemas: new Set(),
      expandedFolders: new Set(['src-1:extensions']),
      expandedTables: new Set(),
      filter: '',
      showGroups: true,
      closedKey: (k) => `${k}:closed`,
      toggle: vi.fn(),
      setExpandedSources: vi.fn(),
      setExpandedDatabases: vi.fn(),
      setExpandedSchemas: vi.fn(),
      setExpandedFolders: vi.fn(),
      setExpandedTables: vi.fn(),
      toggleSource: vi.fn(),
      onExpandSource: vi.fn(),
      onOpenTable: vi.fn(),
      onInsert: vi.fn(),
    });
    const folder = rows.find((row) => row.kind === 'folder' && row.label === 'extensions');
    expect(folder?.count).toBe('3');
    const postgisRow = rows.find((row) => row.key === extensionKey('src-1', 'postgis'));
    expect(postgisRow?.kind).toBe('extension');
    expect(postgisRow?.detail).toBe('3.4.2 · public');
    expect(postgisRow?.nativeBadge).toBe('Native');
    expect(postgisRow?.tooltip).toContain('PostGIS');
    const trgmRow = rows.find((row) => row.key === extensionKey('src-1', 'pg_trgm'));
    expect(trgmRow?.detail).toBe('1.6 · public');
    expect(trgmRow?.nativeBadge).toBe('Native');
    const uuidRow = rows.find((row) => row.key === extensionKey('src-1', 'uuid-ossp'));
    expect(uuidRow?.detail).toBe('1.1 · public');
    expect(uuidRow?.nativeBadge).toBeUndefined();
  });

  it('renders roles, publications, sequences, table sizes, and sub-object folders with filter support', () => {
    const onInsert = vi.fn();
    const toggle = vi.fn();
    const ordersKey = tableKey('src-1', 'public', 'orders');
    const schemaInfo = {
      schemas: ['public'],
      searchPath: ['public'],
      tables: [
        {
          schema: 'public',
          name: 'orders',
          kind: 'table' as const,
          estimatedRows: 42,
          totalBytes: 512,
          columns: [{ name: 'id', dataType: 'bigint', nullable: false, primaryKey: true }],
          indexes: [
            {
              name: 'orders_pkey',
              method: 'btree',
              unique: true,
              primary: true,
              columns: ['id'],
              definition: 'CREATE UNIQUE INDEX orders_pkey',
            },
            {
              name: 'idx_orders_note',
              method: 'gin',
              unique: false,
              primary: false,
              columns: ['id'],
              definition: 'CREATE INDEX idx_orders_note',
            },
          ],
          constraints: [{ name: 'orders_chk', kind: 'CHECK', definition: 'CHECK (id > 0)' }],
          triggers: [
            {
              name: 'trg_orders',
              timing: 'AFTER',
              events: ['INSERT', 'UPDATE'],
              functionName: 'audit_fn',
              enabled: true,
            },
            {
              name: 'trg_disabled',
              timing: 'BEFORE',
              events: ['DELETE'],
              functionName: 'noop_fn',
              enabled: false,
            },
          ],
          policies: [
            {
              name: 'pol_tenant',
              command: 'ALL',
              permissive: false,
              roles: ['app_user'],
              usingExpr: 'tenant_id = 1',
              checkExpr: 'tenant_id = 1',
            },
          ],
          partitions: ['orders_2026'],
        },
        {
          schema: 'public',
          name: 'medium_tbl',
          kind: 'table' as const,
          totalBytes: 4096,
          columns: [],
        },
        {
          schema: 'public',
          name: 'large_tbl',
          kind: 'table' as const,
          totalBytes: 3 * 1024 * 1024,
          columns: [],
        },
      ],
      routines: [],
      sequences: [{ schema: 'public', name: 'orders_id_seq', dataType: 'bigint' }],
      roles: [
        { name: 'postgres', superuser: true, canLogin: true, canCreateDb: true },
        { name: 'readonly_group', superuser: false, canLogin: false, canCreateDb: false },
      ],
      publications: [
        { name: 'all_pub', allTables: true },
        { name: 'subset_pub', allTables: false },
      ],
    };
    const baseInput = {
      profiles: [
        {
          id: 'src-1',
          sourcePath: null,
          sourceId: null,
          warnings: [],
          requiresPassword: false,
          config: {
            name: 'App DB',
            host: 'localhost',
            port: 5432,
            database: 'app',
            user: 'postgres',
            password: '',
            tls: 'disable' as const,
          },
        },
      ],
      profileId: 'src-1',
      connection: null,
      loadingTables: new Set<string>(),
      loadingSchemas: new Set<string>(),
      busy: false,
      cache: { 'src-1': schemaInfo },
      servers: new Map(),
      schemaIndices: new WeakMap(),
      expandedSources: new Set(['src-1']),
      expandedDatabases: new Set(['src-1']),
      expandedSchemas: new Set(['src-1:public']),
      expandedFolders: new Set([
        'src-1:roles',
        'src-1:publications',
        'src-1:public:tables',
        'src-1:public:sequences',
        `${ordersKey}:indexes`,
        `${ordersKey}:constraints`,
        `${ordersKey}:triggers`,
        `${ordersKey}:policies`,
        `${ordersKey}:partitions`,
      ]),
      expandedTables: new Set([ordersKey]),
      filter: '',
      showGroups: true,
      closedKey: (k: string) => `${k}:closed`,
      toggle,
      setExpandedSources: vi.fn(),
      setExpandedDatabases: vi.fn(),
      setExpandedSchemas: vi.fn(),
      setExpandedFolders: vi.fn(),
      setExpandedTables: vi.fn(),
      toggleSource: vi.fn(),
      onExpandSource: vi.fn(),
      onOpenTable: vi.fn(),
      onInsert,
    };

    const { rows } = buildExplorerRows(baseInput);
    const roleRow = rows.find((r) => r.key === roleKey('src-1', 'postgres'));
    expect(roleRow?.detail).toBe('superuser, login, createdb');
    roleRow?.activate?.();
    const pubRow = rows.find((r) => r.key === publicationKey('src-1', 'all_pub'));
    expect(pubRow?.detail).toBe('all tables');
    pubRow?.activate?.();
    const seqRow = rows.find((r) => r.key === sequenceKey('src-1', 'public', 'orders_id_seq'));
    expect(seqRow?.detail).toBe('bigint');
    expect(rowReference(seqRow!)).toBe('"public"."orders_id_seq"');
    seqRow?.activate?.();
    const idxRow = rows.find(
      (r) => r.key === tableObjectKey('src-1', 'index', 'public', 'orders', 'orders_pkey'),
    );
    expect(idxRow?.detail).toBe('btree · unique');
    idxRow?.activate?.();
    expect(
      rows.find(
        (r) => r.key === tableObjectKey('src-1', 'constraint', 'public', 'orders', 'orders_chk'),
      )?.detail,
    ).toBe('CHECK');
    expect(
      rows.find(
        (r) => r.key === tableObjectKey('src-1', 'trigger', 'public', 'orders', 'trg_disabled'),
      )?.tooltip,
    ).toContain('(disabled)');
    expect(
      rows.find(
        (r) => r.key === tableObjectKey('src-1', 'policy', 'public', 'orders', 'pol_tenant'),
      )?.detail,
    ).toContain('restrictive');
    expect(
      rows.find(
        (r) => r.key === tableObjectKey('src-1', 'partition', 'public', 'orders', 'orders_2026'),
      )?.kind,
    ).toBe('partition');
    expect(rows.find((r) => r.label === 'orders')?.detail).toContain('512 B');
    expect(rows.find((r) => r.label === 'medium_tbl')?.detail).toContain('4.0 KiB');
    expect(rows.find((r) => r.label === 'large_tbl')?.detail).toContain('3.0 MiB');
    for (const folderLabel of ['roles', 'publications', 'sequences', 'indexes']) {
      rows.find((r) => r.kind === 'folder' && r.label === folderLabel)?.toggle?.();
    }
    expect(toggle).toHaveBeenCalled();
    expect(onInsert).toHaveBeenCalled();

    const filtered = buildExplorerRows({ ...baseInput, filter: 'orders_id_seq' });
    expect(filtered.rows.some((r) => r.label === 'orders_id_seq')).toBe(true);
    expect(filtered.rows.some((r) => r.label === 'postgres')).toBe(false);
    expect(filtered.rows.some((r) => r.label === 'all_pub')).toBe(false);
  });
});
