import { describe, expect, it, vi } from 'vitest';
import {
  explorerWindow,
  indexExplorerSchema,
  parseExplorerTreeState,
} from '../../src/renderer/explorer/explorerTree';
import { buildExplorerRows } from '../../src/renderer/explorer/buildExplorerRows';
import { extensionKey } from '../../src/renderer/explorer/explorerPersistence';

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
    expect(indexed.get('empty')).toEqual({ tables: [], routines: [], types: [] });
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
    expect(folder?.count).toBe('2');
    const postgisRow = rows.find((row) => row.key === extensionKey('src-1', 'postgis'));
    expect(postgisRow?.kind).toBe('extension');
    expect(postgisRow?.detail).toBe('3.4.2 · public');
    expect(postgisRow?.nativeBadge).toBe('Native');
    expect(postgisRow?.tooltip).toContain('PostGIS');
    const trgmRow = rows.find((row) => row.key === extensionKey('src-1', 'pg_trgm'));
    expect(trgmRow?.detail).toBe('1.6 · public');
    expect(trgmRow?.nativeBadge).toBeUndefined();
  });
});
