import { describe, expect, it } from 'vitest';
import {
  explorerWindow,
  indexExplorerSchema,
  parseExplorerTreeState,
} from '../../src/renderer/explorer/explorerTree';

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
});
