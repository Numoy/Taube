import { describe, expect, it } from 'vitest';
import type { GridColumn } from '../../src/shared/types';
import {
  formatPostgisCopy,
  normalizePostgisInput,
  parsePostgisColumnType,
  parsePostgisValue,
  validatePostgisValue,
} from '../../src/renderer/extensions/postgis/codec';
import {
  encodeEwkbHex,
  looksLikeEwkbHex,
  parseEwkbHex,
} from '../../src/renderer/extensions/postgis/ewkb';
import {
  geometryToGeoJson,
  parseGeoJsonInput,
} from '../../src/renderer/extensions/postgis/geojson';
import {
  formatGeometrySummary,
  formatWkt,
  parseWkt,
} from '../../src/renderer/extensions/postgis/wkt';

const POINT_4326_EWKB = '0101000020E610000000000000000059C00000000000004040';
const POINT_BE_Z_EWKB = '0080000001400800000000000040100000000000004024000000000000';
const LINE_EWKB =
  '01020000000200000000000000000000000000000000000000000000000000F03F000000000000F03F';
const EMPTY_POINT_EWKB = '0101000000000000000000F87F000000000000F87F';

function col(dataType: string): GridColumn {
  return {
    name: 'geom',
    nullable: true,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    dataType,
  };
}

describe('PostGIS codec', () => {
  it('parses column type declarations and typmods', () => {
    expect(parsePostgisColumnType('geometry')).toEqual({
      base: 'geometry',
      subtype: null,
      srid: null,
    });
    expect(parsePostgisColumnType('public.geometry(Point,4326)')).toEqual({
      base: 'geometry',
      subtype: 'Point',
      srid: 4326,
    });
    expect(parsePostgisColumnType('extensions.geography(MultiPolygonZ, 4326)')).toEqual({
      base: 'geography',
      subtype: 'MultiPolygonZ',
      srid: 4326,
    });
    expect(parsePostgisColumnType('text')).toBeNull();
  });

  it('decodes LE, BE, Z/M, SRID, EMPTY, and nested EWKB geometries', () => {
    const pt = parseEwkbHex(POINT_4326_EWKB);
    expect(pt?.type).toBe('Point');
    expect(pt?.srid).toBe(4326);
    if (pt?.type === 'Point') expect(pt.coordinates).toEqual([-100, 32]);

    const ptZ = parseEwkbHex(POINT_BE_Z_EWKB);
    expect(ptZ?.hasZ).toBe(true);
    if (ptZ?.type === 'Point') expect(ptZ.coordinates).toEqual([3, 4, 10]);

    const line = parseEwkbHex(LINE_EWKB);
    expect(line?.type).toBe('LineString');
    expect(line?.bbox).toEqual([0, 0, 1, 1]);

    const emptyPt = parseEwkbHex(EMPTY_POINT_EWKB);
    expect(emptyPt?.empty).toBe(true);
    expect(emptyPt && formatGeometrySummary(emptyPt)).toBe('POINT EMPTY');

    expect(looksLikeEwkbHex(POINT_4326_EWKB)).toBe(true);
    expect(looksLikeEwkbHex('hello world')).toBe(false);
    expect(parseEwkbHex('01010000')).toBeNull();
  });

  it('round-trips WKT, EWKT, GeoJSON, and EWKB', () => {
    const wkt = parseWkt('SRID=4326;POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))');
    expect(wkt.srid).toBe(4326);
    expect(formatWkt(wkt, { includeSrid: true })).toBe(
      'SRID=4326;POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))',
    );
    const geojson = geometryToGeoJson(wkt);
    expect(geojson?.type).toBe('Polygon');
    const fromGeoJson = parseGeoJsonInput(
      JSON.stringify({
        type: 'Feature',
        geometry: geojson,
        properties: {},
      }),
    );
    expect(fromGeoJson.type).toBe('Polygon');

    const encoded = encodeEwkbHex(wkt);
    const decoded = parseEwkbHex(encoded);
    expect(decoded?.srid).toBe(4326);
    expect(decoded?.type).toBe('Polygon');

    expect(formatPostgisCopy(POINT_4326_EWKB, 'wkt')).toBe('POINT(-100 32)');
    expect(formatPostgisCopy(POINT_4326_EWKB, 'ewkt')).toBe('SRID=4326;POINT(-100 32)');
    expect(JSON.parse(formatPostgisCopy(POINT_4326_EWKB, 'geojson')!)).toEqual({
      type: 'Point',
      coordinates: [-100, 32],
    });
    expect(
      parsePostgisValue('GEOMETRYCOLLECTION(POINT(1 2), LINESTRING(0 0, 1 1))')?.geometry.type,
    ).toBe('GeometryCollection');
  });

  it('validates and normalizes spatial cell inputs against column constraints', () => {
    const pointCol = col('geometry(Point,4326)');
    expect(validatePostgisValue('POINT(-122.4 37.7)', pointCol)).toBeNull();
    expect(validatePostgisValue('POLYGON((0 0, 1 0, 1 1, 0 0))', pointCol)).toContain(
      'expects Point',
    );
    expect(validatePostgisValue('NOT_A_GEOM', pointCol)).toContain('Unsupported WKT geometry type');

    expect(normalizePostgisInput('POINT(-122.4 37.7)', pointCol)).toBe(
      'SRID=4326;POINT(-122.4 37.7)',
    );
    expect(
      normalizePostgisInput(
        '{"type":"Point","coordinates":[-122.4,37.7]}',
        col('geography(Point,4326)'),
      ),
    ).toBe('SRID=4326;POINT(-122.4 37.7)');
    expect(normalizePostgisInput(POINT_4326_EWKB, pointCol)).toBe(POINT_4326_EWKB);
  });
});
