import { lazy } from 'react';
import { identifierSql } from '../../editor/completionData';
import type { ExtensionColumnContext, PostgresExtensionPlugin } from '../types';
import {
  formatPostgisCopy,
  normalizePostgisInput,
  parsePostgisColumnType,
  parsePostgisValue,
  validatePostgisValue,
} from './codec';
import { lazyNamed } from '../../components/LazyDialog';
import { PostgisSettings } from './PostgisSettings';
import { formatGeometrySummary } from './wkt';

const LazyPostgisMapView = lazy(() =>
  import('./PostgisMapView').then((mod) => ({ default: mod.PostgisMapView })),
);

function hasPostgisInstalled(context: ExtensionColumnContext): boolean {
  return !!context.schema?.extensions?.some((ext) => ext.name.toLowerCase() === 'postgis');
}

function matchesPostgisColumn(context: ExtensionColumnContext): boolean {
  if (parsePostgisColumnType(context.gridColumn?.dataType ?? context.column.dataType)) {
    return true;
  }
  if (!context.column.dataType && hasPostgisInstalled(context) && context.sampleValues?.length) {
    return context.sampleValues.some(
      (value) => typeof value === 'string' && parsePostgisValue(value)?.sourceFormat === 'ewkb',
    );
  }
  return false;
}

export const postgisExtension: PostgresExtensionPlugin = {
  id: 'postgis',
  pgExtensionNames: ['postgis', 'postgis_topology', 'postgis_raster', 'postgis_sfcgal'],
  label: 'PostGIS',
  description:
    'Spatial geometry & geography decoding, editing, map previews, GeoJSON export, and SQL helpers.',
  capabilities: [
    'Map view',
    'Spatial cell editor',
    'Inspector preview',
    'GeoJSON export',
    'SQL completions',
    'Column SQL helpers',
  ],
  matchesColumn: matchesPostgisColumn,
  matchesGridColumn: (column, schema) =>
    matchesPostgisColumn({
      column: { name: column.name, dataTypeId: 0, dataType: column.dataType },
      gridColumn: column,
      schema,
    }),
  formatCellSummary(raw) {
    const parsed = parsePostgisValue(raw);
    if (!parsed) return null;
    const summary = formatGeometrySummary(parsed.geometry);
    const ewkt = formatPostgisCopy(raw, 'ewkt') ?? summary;
    return {
      label: summary,
      title: ewkt,
    };
  },
  copyFormats: [
    { id: 'wkt', label: 'WKT', format: (raw) => formatPostgisCopy(raw, 'wkt') },
    { id: 'ewkt', label: 'EWKT', format: (raw) => formatPostgisCopy(raw, 'ewkt') },
    { id: 'geojson', label: 'GeoJSON', format: (raw) => formatPostgisCopy(raw, 'geojson') },
    { id: 'ewkb', label: 'EWKB (Hex)', format: (raw) => formatPostgisCopy(raw, 'ewkb') },
  ],
  cellEditor: {
    id: 'postgis-geometry-editor',
    label: 'Geometry Editor',
    formatInitialValue: (value) => formatPostgisCopy(value, 'ewkt') ?? value,
    normalizeInput: normalizePostgisInput,
    validateValue: validatePostgisValue,
    Component: lazyNamed(() => import('./PostgisCellEditor'), 'PostgisCellEditor'),
  },
  InspectorPreview: lazyNamed(() => import('./PostgisInspectorPreview'), 'PostgisInspectorPreview'),
  resultViews: [
    {
      id: 'postgis-map',
      label: 'Map',
      supports(statement, schema) {
        return statement.columns.some((column, index) =>
          matchesPostgisColumn({
            column,
            gridColumn: statement.edit?.columns[index],
            schema,
            sampleValues: statement.rows.slice(0, 10).map((row) => row[index]),
          }),
        );
      },
      Component: LazyPostgisMapView,
    },
  ],
  exportFormats: [
    {
      id: 'geojson',
      label: 'GeoJSON (FeatureCollection)',
      description:
        'GeoJSON uses WGS84. All matching rows can reproject known coordinate systems through PostGIS. For loaded or selected rows, use ST_Transform(geom, 4326) first.',
      columnSelectorLabel: 'Geometry column',
      supports(statement, schema) {
        return this.matchingColumns(statement, schema).length > 0;
      },
      matchingColumns(statement, schema) {
        const indices: number[] = [];
        statement.columns.forEach((column, index) => {
          if (
            matchesPostgisColumn({
              column,
              gridColumn: statement.edit?.columns[index],
              schema,
              sampleValues: statement.rows.slice(0, 10).map((row) => row[index]),
            })
          ) {
            indices.push(index);
          }
        });
        return indices;
      },
      requestPatch: (columnIndex) => ({ geometryColumn: columnIndex }),
    },
  ],
  columnSqlActions: [
    {
      id: 'postgis.preview-geojson',
      label: 'Preview as GeoJSON & SRID',
      buildSql: ({ schema, table, column, extensionSchema }) => {
        const prefix = extensionSchema ? identifierSql(extensionSchema) + '.' : '';
        const target = `${identifierSql(schema)}.${identifierSql(table)}`;
        const col = identifierSql(column);
        return `SELECT\n  ${prefix}ST_SRID(${col}) AS srid,\n  ${prefix}GeometryType(${col}) AS geom_type,\n  ${prefix}ST_AsGeoJSON(${col}) AS geojson\nFROM ${target}\nLIMIT 50;`;
      },
    },
    {
      id: 'postgis.check-validity',
      label: 'Check geometry validity',
      buildSql: ({ schema, table, column, extensionSchema }) => {
        const prefix = extensionSchema ? identifierSql(extensionSchema) + '.' : '';
        const target = `${identifierSql(schema)}.${identifierSql(table)}`;
        const col = identifierSql(column);
        return `SELECT\n  ${prefix}ST_IsValid(${col}) AS is_valid,\n  ${prefix}ST_IsValidReason(${col}) AS reason,\n  ${col}\nFROM ${target}\nWHERE ${col} IS NOT NULL\n  AND NOT ${prefix}ST_IsValid(${col})\nLIMIT 100;`;
      },
    },
    {
      id: 'postgis.extent-summary',
      label: 'Calculate layer extent & count',
      buildSql: ({ schema, table, column, extensionSchema }) => {
        const prefix = extensionSchema ? identifierSql(extensionSchema) + '.' : '';
        const target = `${identifierSql(schema)}.${identifierSql(table)}`;
        const col = identifierSql(column);
        return `SELECT\n  COUNT(*) AS total_rows,\n  COUNT(${col}) AS non_null_geometries,\n  ${prefix}ST_Extent(${col}) AS extent_bbox\nFROM ${target};`;
      },
    },
    {
      id: 'postgis.reproject-wgs84',
      label: 'Select reprojected to WGS84 (4326)',
      buildSql: ({ schema, table, column, extensionSchema }) => {
        const prefix = extensionSchema ? identifierSql(extensionSchema) + '.' : '';
        const target = `${identifierSql(schema)}.${identifierSql(table)}`;
        const col = identifierSql(column);
        return `SELECT\n  ${prefix}ST_Transform(${col}, 4326) AS geom_4326\nFROM ${target}\nLIMIT 100;`;
      },
    },
  ],
  SettingsSection: PostgisSettings,
  completion: {
    priorityFunctions: [
      'st_geomfromtext',
      'st_geomfromewkt',
      'st_geomfromgeojson',
      'st_astext',
      'st_asewkt',
      'st_asgeojson',
      'st_transform',
      'st_setsrid',
      'st_srid',
      'st_distance',
      'st_dwithin',
      'st_intersects',
      'st_contains',
      'st_within',
      'st_buffer',
      'st_centroid',
      'st_area',
      'st_length',
      'st_union',
      'st_intersection',
      'st_makevalid',
      'st_point',
      'st_makepoint',
      'st_makeenvelope',
      'st_x',
      'st_y',
      'st_isvalid',
    ],
    demotePrefixes: ['_st_'],
    unqualifiedTypes: ['geometry', 'geography', 'box2d', 'box3d', 'raster'],
  },
};
