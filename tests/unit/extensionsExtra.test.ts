import { describe, expect, it } from 'vitest';
import type { SchemaInfo, StatementResult } from '../../src/shared/types';
import {
  findColumnExtension,
  findColumnSqlActions,
  findExtensionByName,
  findResultExtensionViews,
  installedExtensionPlugins,
  registeredExtensionUnqualifiedTypes,
} from '../../src/renderer/extensions/registry';
import { parseHstore } from '../../src/renderer/extensions/hstore/HstoreInspector';
import { describeCronExpression } from '../../src/renderer/extensions/pg_cron/PgCronView';

const fullExtSchema: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  tables: [],
  routines: [],
  extensions: [
    { name: 'timescaledb', schema: 'public', version: '2.16.0' },
    { name: 'pg_cron', schema: 'pg_catalog', version: '1.6' },
    { name: 'ltree', schema: 'public', version: '1.2' },
    { name: 'hstore', schema: 'public', version: '1.8' },
    { name: 'pg_trgm', schema: 'public', version: '1.6' },
    { name: 'pg_stat_statements', schema: 'public', version: '1.11' },
  ],
};

describe('Additional native PostgreSQL extension plugins', () => {
  it('registers all six new extensions and resolves installed plugins', () => {
    for (const id of [
      'timescaledb',
      'pg_cron',
      'ltree',
      'hstore',
      'pg_trgm',
      'pg_stat_statements',
    ]) {
      expect(findExtensionByName(id)?.id).toBe(id);
    }
    expect(installedExtensionPlugins(fullExtSchema).map((p) => p.id)).toEqual([
      'timescaledb',
      'pg_cron',
      'ltree',
      'hstore',
      'pg_trgm',
      'pg_stat_statements',
    ]);
    expect(registeredExtensionUnqualifiedTypes().has('ltree')).toBe(true);
    expect(registeredExtensionUnqualifiedTypes().has('hstore')).toBe(true);
  });

  it('formats ltree paths and builds ancestor/descendant SQL helpers', () => {
    const plugin = findColumnExtension({
      column: { name: 'path', dataTypeId: 0, dataType: 'public.ltree' },
    });
    expect(plugin?.id).toBe('ltree');
    const ltreeCtx = { column: { name: 'path', dataTypeId: 0, dataType: 'public.ltree' } };
    expect(plugin?.formatCellSummary?.('Top.Science.Astronomy.Cosmology', ltreeCtx)?.label).toBe(
      'Top › … › Cosmology (4)',
    );
    expect(plugin?.formatCellSummary?.('Top.Science', ltreeCtx)?.label).toBe('Top › Science');
    const actions = findColumnSqlActions({ name: 'path', dataType: 'ltree' }, fullExtSchema);
    expect(
      actions[0].actions[0].buildSql({ schema: 'public', table: 'nodes', column: 'path' }),
    ).toContain('<@ :parent_path::ltree');
    expect(
      actions[0].actions[1].buildSql({ schema: 'public', table: 'nodes', column: 'path' }),
    ).toContain('@> :child_path::ltree');
    expect(
      actions[0].actions[2].buildSql({ schema: 'public', table: 'nodes', column: 'path' }),
    ).toContain('~ :pattern::lquery');
  });

  it('parses hstore key-value pairs, handles escaped quotes and NULL, and copies JSON', () => {
    const parsed = parseHstore('"a"=>"1", "b"=>NULL, "quote"=>"hi \\"there\\"", bare\\,k=>ok\\=1');
    expect(parsed).toEqual([
      { key: 'a', value: '1' },
      { key: 'b', value: null },
      { key: 'quote', value: 'hi "there"' },
      { key: 'bare,k', value: 'ok=1' },
    ]);
    const plugin = findColumnExtension({
      column: { name: 'attrs', dataTypeId: 0, dataType: 'hstore' },
    });
    expect(plugin?.id).toBe('hstore');
    const hstoreCtx = { column: { name: 'attrs', dataTypeId: 0, dataType: 'hstore' } };
    expect(plugin?.formatCellSummary?.('"k"=>"v"', hstoreCtx)?.label).toBe('{1} k=v');
    const json = plugin?.copyFormats?.[0].format('"k"=>"v", "empty"=>NULL');
    expect(JSON.parse(json ?? '{}')).toEqual({ k: 'v', empty: null });
    const hstoreActions = findColumnSqlActions(
      { name: 'attrs', dataType: 'hstore' },
      fullExtSchema,
    );
    expect(
      hstoreActions[0].actions[0].buildSql({ schema: 'public', table: 'items', column: 'attrs' }),
    ).toContain('? :key_name');
    expect(
      hstoreActions[0].actions[1].buildSql({ schema: 'public', table: 'items', column: 'attrs' }),
    ).toContain('@> hstore(:key_name, :key_value)');
  });

  it('exposes TimescaleDB, pg_cron, and pg_trgm views and SQL actions', () => {
    const tsResult: StatementResult = {
      command: 'SELECT',
      columns: [
        { name: 'bucket', dataTypeId: 1184, dataType: 'timestamptz' },
        { name: 'avg_cpu', dataTypeId: 701, dataType: 'double precision' },
      ],
      rows: [['2026-12-21T00:00:00Z', '42.5']],
      rowCount: 1,
      truncated: false,
    };
    expect(findResultExtensionViews(tsResult, fullExtSchema).map((v) => v.id)).toContain(
      'timescaledb-series',
    );
    const tsActions = findColumnSqlActions({ name: 'ts', dataType: 'timestamptz' }, fullExtSchema);
    expect(
      tsActions[0].actions[0].buildSql({ schema: 'public', table: 'metrics', column: 'ts' }),
    ).toContain("time_bucket('1 hour'");

    const cronResult: StatementResult = {
      command: 'SELECT',
      columns: [
        { name: 'jobid', dataTypeId: 20, dataType: 'bigint' },
        { name: 'schedule', dataTypeId: 25, dataType: 'text' },
        { name: 'command', dataTypeId: 25, dataType: 'text' },
      ],
      rows: [['1', '*/5 * * * *', 'VACUUM ANALYZE']],
      rowCount: 1,
      truncated: false,
    };
    expect(findResultExtensionViews(cronResult, fullExtSchema).map((v) => v.id)).toContain(
      'pg-cron-jobs',
    );
    expect(describeCronExpression('* * * * *')).toBe('Every minute');
    expect(describeCronExpression('*/15 * * * *')).toBe('Every 15 minutes');
    expect(describeCronExpression('15 * * * *')).toBe('Hourly at minute 15');
    expect(describeCronExpression('30 2 * * *')).toBe('Daily at 02:30 UTC');
    expect(describeCronExpression('0 9 * * 1')).toBe('Weekly (day 1) at 9:00 UTC');
    expect(describeCronExpression('0 0 1 1 *')).toBe('At 0 0 1 1 *');
    expect(describeCronExpression('@daily')).toBe('@daily');
    expect(describeCronExpression('10 seconds')).toBe('Every 10 seconds');

    const trgmActions = findColumnSqlActions({ name: 'title', dataType: 'text' }, fullExtSchema);
    expect(trgmActions[0].plugin.id).toBe('pg_trgm');
    expect(
      trgmActions[0].actions[0].buildSql({ schema: 'public', table: 'articles', column: 'title' }),
    ).toContain('similarity("title", :search_term)');
    expect(
      trgmActions[0].actions[1].buildSql({ schema: 'public', table: 'articles', column: 'title' }),
    ).toContain('word_similarity(:search_term, "title")');
  });
});
