import { describe, expect, it } from 'vitest';
import type { SchemaInfo, StatementResult } from '../../src/shared/types';
import {
  createExtensionRegistry,
  findColumnExtension,
  findColumnSqlActions,
  findExtensionByName,
  findGridColumnExtension,
  findResultExportFormats,
  findResultExtensionViews,
  installedExtensionPlugins,
  registeredExtensionUnqualifiedTypes,
} from '../../src/renderer/extensions/registry';
import type { PostgresExtensionPlugin } from '../../src/renderer/extensions/types';

const schemaWithPostgis: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  tables: [],
  routines: [],
  extensions: [{ name: 'postgis', schema: 'public', version: '3.4.2' }],
};

describe('PostgreSQL extension registry', () => {
  it('resolves installed extensions by name and schema metadata', () => {
    expect(findExtensionByName('postgis')?.id).toBe('postgis');
    expect(findExtensionByName('unknown_ext')).toBeNull();
    expect(installedExtensionPlugins(schemaWithPostgis).map((plugin) => plugin.id)).toEqual([
      'postgis',
    ]);
    expect(installedExtensionPlugins({ ...schemaWithPostgis, extensions: [] })).toEqual([]);
  });

  it('matches spatial columns via declared type or PostGIS EWKB fallback', () => {
    const plugin = findColumnExtension({
      column: { name: 'geom', dataTypeId: 0, dataType: 'geometry(Point,4326)' },
    });
    expect(plugin?.id).toBe('postgis');

    expect(
      findGridColumnExtension({
        name: 'geom',
        nullable: true,
        generated: false,
        hasDefault: false,
        primaryKey: false,
        dataType: 'geography(Polygon,4326)',
      })?.id,
    ).toBe('postgis');

    const pointEwkb = '0101000020E610000000000000000059C00000000000004040';
    expect(
      findColumnExtension({
        column: { name: 'geom', dataTypeId: 0 },
        schema: schemaWithPostgis,
        sampleValues: [pointEwkb],
      })?.id,
    ).toBe('postgis');

    expect(
      findColumnExtension({
        column: { name: 'hex_token', dataTypeId: 0, dataType: 'text' },
        schema: schemaWithPostgis,
        sampleValues: [pointEwkb],
      }),
    ).toBeNull();
  });

  it('exposes Map view, GeoJSON export, column SQL actions, and unqualified types', () => {
    const spatialResult: StatementResult = {
      command: 'SELECT',
      columns: [
        { name: 'id', dataTypeId: 23, dataType: 'integer' },
        { name: 'location', dataTypeId: 16400, dataType: 'public.geometry' },
      ],
      rows: [['1', '0101000020E610000000000000000059C00000000000004040']],
      rowCount: 1,
      truncated: false,
    };
    expect(findResultExtensionViews(spatialResult, schemaWithPostgis).map((v) => v.id)).toEqual([
      'postgis-map',
    ]);
    expect(findResultExportFormats(spatialResult, schemaWithPostgis).map((f) => f.id)).toEqual([
      'geojson',
    ]);

    const actions = findColumnSqlActions(
      { name: 'location', dataType: 'geometry(Point,4326)' },
      schemaWithPostgis,
    );
    expect(actions).toHaveLength(1);
    expect(actions[0].actions.length).toBeGreaterThanOrEqual(4);
    expect(
      actions[0].actions[0].buildSql({
        schema: 'public',
        table: 'places',
        column: 'location',
      }),
    ).toContain('ST_AsGeoJSON(location)');
    for (const action of actions[0].actions) {
      const sql = action.buildSql({
        schema: 'order',
        table: 'table',
        column: 'select',
        extensionSchema: 'Spatial Ext',
      });
      expect(sql).toContain('"Spatial Ext".ST_');
      expect(sql).toContain('FROM "order"."table"');
      expect(sql).toContain('"select"');
    }

    expect(registeredExtensionUnqualifiedTypes().has('geometry')).toBe(true);
    expect(registeredExtensionUnqualifiedTypes().has('geography')).toBe(true);

    const plainResult: StatementResult = {
      command: 'SELECT',
      columns: [{ name: 'id', dataTypeId: 23, dataType: 'integer' }],
      rows: [['1']],
      rowCount: 1,
      truncated: false,
    };
    expect(findResultExtensionViews(plainResult, schemaWithPostgis)).toEqual([]);
    expect(findResultExportFormats(plainResult, schemaWithPostgis)).toEqual([]);
  });

  it('supports isolated custom registries for additional plugins', () => {
    const vectorPlugin: PostgresExtensionPlugin = {
      id: 'pgvector',
      pgExtensionNames: ['vector'],
      label: 'pgvector',
      description: 'Vector similarity search.',
      matchesColumn: ({ column }) => /^vector(\(|$)/i.test(column.dataType ?? ''),
      completion: {
        unqualifiedTypes: ['vector', 'halfvec'],
      },
      columnSqlActions: [
        {
          id: 'vector.norms',
          label: 'Inspect vector dimensions',
          buildSql: ({ schema, table, column }) =>
            `SELECT vector_dims(${column}) FROM ${schema}.${table};`,
        },
      ],
    };

    const custom = createExtensionRegistry([vectorPlugin]);
    expect(custom.list().map((p) => p.id)).toEqual(['pgvector']);
    expect(custom.findByName('VECTOR')?.id).toBe('pgvector');
    expect(
      custom.findColumnSqlActions({ name: 'embedding', dataType: 'vector(1536)' })[0]?.actions[0]
        .id,
    ).toBe('vector.norms');
    expect(custom.unqualifiedTypes().has('halfvec')).toBe(true);
  });
});
