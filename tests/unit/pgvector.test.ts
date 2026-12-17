import { describe, expect, it } from 'vitest';
import { bindSqlParameters, sqlParameters } from '../../src/renderer/editor/sqlParameters';
import {
  findColumnExtension,
  findColumnSqlActions,
  findExtensionByName,
  findResultExtensionViews,
  installedExtensionPlugins,
} from '../../src/renderer/extensions/registry';
import {
  compactNumber,
  isVectorType,
  measure,
  parseEmbedding,
  peakBins,
  rankNeighbors,
} from '../../src/renderer/extensions/pgvector/vector';
import type { StatementResult } from '../../src/shared/types';

describe('pgvector', () => {
  it('recognizes declared pgvector types without mistaking JSON arrays or search vectors for embeddings', () => {
    for (const type of [
      'vector',
      'extensions.halfvec( 768 )',
      '"a.""b".sparsevec(4000)',
      ' VECTOR(1536) ',
    ])
      expect(isVectorType(type)).toBe(true);
    for (const type of [
      undefined,
      'int2vector',
      'vector[]',
      'bit(10)',
      'jsonb',
      'tsvector',
      'vector(1,2)',
      'vector(3);',
    ])
      expect(isVectorType(type)).toBe(false);
    const statement: StatementResult = {
      command: 'SELECT',
      columns: [{ name: 'embedding', dataType: 'jsonb', dataTypeId: 3802 }],
      rows: [['[3,4]']],
      rowCount: 1,
      truncated: false,
    };
    expect(findResultExtensionViews(statement)).toEqual([]);
    statement.columns[0].dataType = 'vector(2)';
    expect(findResultExtensionViews(statement).map((view) => view.label)).toEqual(['Neighbors']);
    const context = { column: statement.columns[0] };
    const plugin = findColumnExtension(context);
    expect(plugin?.id).toBe('pgvector');
    expect(findExtensionByName('VECTOR')).toBe(plugin);
    expect(
      installedExtensionPlugins({
        schemas: [],
        searchPath: [],
        tables: [],
        routines: [],
        extensions: [{ name: 'vector', schema: 'public', version: '0.8.0' }],
      }),
    ).toEqual([plugin]);
    expect(plugin?.formatCellSummary?.('[3,-4]', context)).toEqual({
      label: '2D · norm 5',
      title: '2 dimensions · 2 nonzero · L2 norm 5',
    });
    expect(plugin?.formatCellSummary?.('bad', context)).toBeNull();
    expect(compactNumber(1.23456789)).toBe('1.2346');
  });

  it('keeps sparse vectors compact and plots signed peak values in dimension order', () => {
    const dense = parseEmbedding(' [ -3.0,0,+4e0 ] ')!;
    expect(dense).toEqual({ dimensions: 3, indices: [0, 2], values: [-3, 4], norm: 5 });
    expect(parseEmbedding('{1:-3, 3: 4}/3')).toEqual(dense);
    expect(peakBins(dense)).toEqual([-3, 0, 4]);
    const sparse = parseEmbedding('{1:1, 2:-2, 1000000000:3}/1000000000')!;
    expect(sparse.indices).toEqual([0, 1, 999999999]);
    expect(peakBins(sparse)).toEqual([-2, ...Array(78).fill(0), 3]);
    expect(parseEmbedding('{}/8')?.norm).toBe(0);
  });

  it('rejects malformed, non-finite, oversized and out-of-range values', () => {
    for (const value of [
      null,
      1,
      'x'.repeat(1_000_001),
      '[1,]',
      '[]',
      '[0x01]',
      '[1e52]',
      '[1e999]',
      '[NaN]',
      '{1:1}/0',
      '{1:1,1:2}/3',
      '{2:1,1:2}/3',
      '{1:1}/1000000001',
      '{0:2}/3',
      '{2:1}/1',
      '{bad}/2',
      '[' + '0,'.repeat(16000) + '0]',
    ])
      expect(parseEmbedding(value)).toBeNull();
  });

  it('compares matching dimensions with stable distances and excludes zero norms only in cosine mode', () => {
    const a = parseEmbedding('[3,4,0]')!;
    const b = parseEmbedding('{2:-1,3:5}/3')!;
    const zero = parseEmbedding('[0,0,0]')!;
    expect(measure(a, b, 'cosine')).toBeCloseTo(-4 / (5 * Math.sqrt(26)));
    expect(measure(a, b, 'inner')).toBe(-4);
    expect(measure(a, b, 'l2')).toBeCloseTo(Math.sqrt(59));
    expect(measure(a, a, 'l2')).toBe(0);
    expect(measure(zero, b, 'cosine')).toBeNull();
    expect(measure(a, zero, 'cosine')).toBeNull();
    expect(measure(a, zero, 'l2')).toBe(5);
    expect(measure(a, parseEmbedding('[1]')!, 'l2')).toBeNull();
  });

  it('ranks displayed rows without mutating them, retaining original row order on ties', () => {
    const rows = [[null], ['[1,0]'], ['[0,1]'], ['[4,0]'], ['[0,0]'], ['[0,-1]'], ['[1]'], ['bad']];
    const ranking = rankNeighbors(rows, 0, 0, 'cosine')!;
    expect(ranking.referenceIndex).toBe(1);
    expect(ranking.skipped).toEqual({ missing: 2, dimensions: 1, zero: 1 });
    expect(ranking.neighbors.map(({ index }) => index)).toEqual([3, 2, 5]);
    expect(rankNeighbors(rows, 0, 1, 'l2')?.neighbors.map(({ index }) => index)).toEqual([
      4, 2, 5, 3,
    ]);
    expect(rankNeighbors(rows, 0, 1, 'inner')?.neighbors.map(({ index }) => index)).toEqual([
      3, 2, 4, 5,
    ]);
    expect(rankNeighbors(rows, 0, 4, 'cosine')?.neighbors).toEqual([]);
    expect(rankNeighbors([[null]], 0, null, 'cosine')).toBeNull();
    expect(rows[1]).toEqual(['[1,0]']);
  });

  it('quotes identifiers and prepares the same vector parameter for scoring and index-friendly ordering', () => {
    const { actions } = findColumnSqlActions({ name: 'select', dataType: 'sparsevec' })[0];
    const context = { schema: 'a.b', table: 'my"table', column: 'select' };
    const sql = actions[0].buildSql({ ...context, extensionSchema: 'my"ext' });
    expect(sql).toContain('FROM "a.b"."my""table" AS item');
    expect(sql).toContain(
      'ORDER BY item."select" OPERATOR("my""ext".<=>) :query_vector\nLIMIT 20;',
    );
    expect(sqlParameters(sql).map((p) => p.name)).toEqual(['query_vector', 'query_vector']);
    expect(bindSqlParameters(sql, { query_vector: { mode: 'value', text: '{1:2}/3' } })).toContain(
      "'{1:2}/3' AS cosine_distance",
    );
    expect(actions[1].buildSql(context)).toContain(
      'item."select" <-> :query_vector AS l2_distance',
    );
    expect(actions[2].buildSql(context)).toContain(
      'item."select" <#> :query_vector AS negative_inner_product',
    );
  });
});
