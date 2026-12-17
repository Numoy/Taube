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
  supportsGeoJson,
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

    const roundTrips = [
      'SRID=4326;POINT Z (1 2 3)',
      'POINT M (1 2 4)',
      'POINT ZM (1 2 3 4)',
      'LINESTRING Z (0 0 1, 2 2 3)',
      'POLYGON((0 0, 4 0, 4 4, 0 4, 0 0),(1 1, 1 2, 2 2, 2 1, 1 1))',
      'MULTIPOINT((0 0),(1 1))',
      'MULTIPOINT(0 0, 1 1)',
      'MULTILINESTRING((0 0, 1 1),(2 2, 3 3))',
      'MULTIPOLYGON(((0 0, 2 0, 2 2, 0 2, 0 0)),((3 3, 5 3, 5 5, 3 5, 3 3)))',
      'GEOMETRYCOLLECTION(POINT(1 2),POLYGON((0 0,1 0,1 1,0 0)))',
      'POINT EMPTY',
      'LINESTRING EMPTY',
      'POLYGON EMPTY',
      'MULTIPOINT EMPTY',
      'MULTILINESTRING EMPTY',
      'MULTIPOLYGON EMPTY',
      'GEOMETRYCOLLECTION EMPTY',
    ];
    for (const sample of roundTrips) {
      const parsed = parseWkt(sample);
      const ewkb = encodeEwkbHex(parsed);
      const decoded = parseEwkbHex(ewkb)!;
      expect(decoded.type).toBe(parsed.type);
      expect(decoded.empty).toBe(parsed.empty);
      const gj = geometryToGeoJson(parsed);
      expect(gj === null || typeof gj.type === 'string').toBe(true);
      if (gj) {
        expect(parseGeoJsonInput(JSON.stringify(gj)).type).toBe(parsed.type);
      }
      expect(formatGeometrySummary(parsed).length).toBeGreaterThan(0);
    }

    expect(
      parseGeoJsonInput(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] } }],
        }),
      ).type,
    ).toBe('Point');

    for (const badJson of [
      '[]',
      '{"type":"Feature","geometry":null}',
      '{"type":"FeatureCollection","features":[]}',
      '{"type":"FeatureCollection","features":[{}]}',
      '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":null}]}',
      '{"type":"Unknown"}',
      '{"type":"Point","coordinates":[1]}',
      '{"type":"LineString","coordinates":[[1,2]]}',
      '{"type":"Polygon","coordinates":[[[0,0],[1,0]]]}',
      '{"type":"MultiPoint","coordinates":"bad"}',
      '{"type":"MultiLineString","coordinates":"bad"}',
      '{"type":"MultiPolygon","coordinates":[123]}',
      '{"type":"GeometryCollection","geometries":[123]}',
    ]) {
      expect(() => parseGeoJsonInput(badJson)).toThrow();
    }

    for (const badWkt of [
      '',
      'SRID=abc;POINT(1 2)',
      'SRID=-1;POINT(1 2)',
      'POINT(1)',
      'POINT(1 2) extra',
      'LINESTRING(1 2)',
      'POLYGON((0 0, 1 0, 1 1))',
      'MULTIPOINT((1 2)',
      'GEOMETRYCOLLECTION(POINT(1 2)',
      `${'GEOMETRYCOLLECTION('.repeat(18)}POINT(0 0)${')'.repeat(18)}`,
    ]) {
      expect(() => parseWkt(badWkt)).toThrow();
    }
    expect(parseWkt('POINT(1 2 3 4)')).toMatchObject({ coordinates: [1, 2, 3, 4] });
    expect(formatGeometrySummary(parseWkt('GEOMETRYCOLLECTION(POINT EMPTY)'))).toBe(
      'GEOMETRYCOLLECTION (1 items)',
    );
    expect(formatGeometrySummary(parseWkt('POINT EMPTY'))).toBe('POINT EMPTY');

    expect(parseEwkbHex('0101000000')).toBeNull();
    expect(parseEwkbHex('zz')).toBeNull();
    expect(parseEwkbHex('020100000000000000000000000000000000000000')).toBeNull();
    expect(parseEwkbHex('016300000000000000000000000000000000000000')).toBeNull();
    expect(parseEwkbHex('01E9030000000000000000F03F00000000000000400000000000000840')?.hasZ).toBe(
      true,
    );
    expect(parseEwkbHex('01D1070000000000000000F03F00000000000000400000000000000840')?.hasM).toBe(
      true,
    );
    expect(
      parseEwkbHex('01B90B0000000000000000F03F000000000000004000000000000008400000000000001040')
        ?.hasM,
    ).toBe(true);
    expect(formatPostgisCopy('invalid', 'wkt')).toBeNull();
    expect(formatPostgisCopy(POINT_4326_EWKB, 'ewkb')).toBe(POINT_4326_EWKB);
    expect(formatPostgisCopy('SRID=4326;POINT(-100 32)', 'ewkb')?.toUpperCase()).toBe(
      POINT_4326_EWKB,
    );
  });

  it('only copies known WGS84 positions as GeoJSON and preserves elevation without treating a measure as altitude', () => {
    for (const input of [
      'SRID=3857;POINT(8 48)',
      'POINT(11 49)',
      'SRID=4326;POINT(181 40)',
      'SRID=4326;POINT(0 -91)',
      'SRID=4326;POINT EMPTY',
      '{"type":"Point","coordinates":[10,45],"srid":3857}',
      '{"type":"Feature","crs":"legacy","geometry":{"type":"Point","coordinates":[1,2]}}',
      '{"type":"Point","coordinates":[2000000,2000000]}',
    ])
      expect(formatPostgisCopy(input, 'geojson')).toBeNull();
    expect(JSON.parse(formatPostgisCopy('POINT(11 49)', 'geojson', 4326)!)).toMatchObject({
      coordinates: [11, 49],
    });
    expect(JSON.parse(formatPostgisCopy('SRID=4326;POINT M (1 2 4)', 'geojson')!)).toMatchObject({
      coordinates: [1, 2],
    });
    expect(JSON.parse(formatPostgisCopy('SRID=4326;POINT ZM (1 2 4 5)', 'geojson')!)).toMatchObject(
      { coordinates: [1, 2, 4] },
    );
    const geojson = '{"type":"Point","coordinates":[11,49]}';
    const projected = col('geometry(Point,3857)');
    expect(validatePostgisValue(geojson, projected)).toContain('Transform');
    expect(normalizePostgisInput(geojson, projected)).toBe(geojson);
    expect(formatPostgisCopy(geojson, 'ewkt')).toBe('SRID=4326;POINT(11 49)');
  });

  it('checks each collection member before offering GeoJSON copy', () => {
    const text = 'SRID=4326;GEOMETRYCOLLECTION(POINT(1 2),POINT(3 4))';
    const collection = parseWkt(text);
    if (collection.type !== 'GeometryCollection') throw new Error('Expected a collection');
    expect(JSON.parse(formatPostgisCopy(text, 'geojson')!)).toEqual({
      type: 'GeometryCollection',
      geometries: [
        { type: 'Point', coordinates: [1, 2] },
        { type: 'Point', coordinates: [3, 4] },
      ],
    });
    collection.geometries[1].srid = 3857;
    expect(supportsGeoJson(collection)).toBe(false);
  });

  it('validates and normalizes spatial cell inputs against column constraints', () => {
    const pointCol = col('geometry(Point,4326)');
    expect(validatePostgisValue('POINT(-122.4 37.7)', pointCol)).toBeNull();
    expect(validatePostgisValue('SRID=3857;POINT(0 0)', pointCol)).toBeNull();
    expect(validatePostgisValue('POINT(1 2)', col('geometry(PointZ,4326)'))).toContain(
      'requires Z',
    );
    expect(validatePostgisValue('POINT(1 2)', col('geometry(PointM,4326)'))).toContain(
      'requires M',
    );
    expect(validatePostgisValue('POLYGON((0 0, 1 0, 1 1, 0 0))', pointCol)).toContain(
      'expects Point',
    );
    expect(validatePostgisValue('0101000000', pointCol)).toContain('Expected geometry keyword');
    expect(validatePostgisValue('{"type":1}', pointCol)).toContain('GeoJSON');
    expect(validatePostgisValue('NOT_A_GEOM', pointCol)).toContain('Unsupported WKT geometry type');
    expect(validatePostgisValue('   ', pointCol)).toBe(
      'Enter a WKT, EWKT, GeoJSON, or EWKB geometry.',
    );
    expect(parsePostgisValue('')).toBeNull();
    expect(parsePostgisValue('bad')).toBeNull();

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
    expect(normalizePostgisInput('POINT(1 2)', col('geometry'))).toBe('POINT(1 2)');
  });
});
