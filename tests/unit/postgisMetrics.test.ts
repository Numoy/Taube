import { describe, expect, it } from 'vitest';
import { parsePostgisValue } from '../../src/renderer/extensions/postgis/codec';
import {
  computeScaleBar,
  fitViewportToSingleFeature,
  worldToCoord,
} from '../../src/renderer/extensions/postgis/mapProjection';
import {
  computeGeometryMetrics,
  formatArea,
  formatBbox,
  formatDistance,
} from '../../src/renderer/extensions/postgis/metrics';

describe('PostGIS geometry metrics and projection helpers', () => {
  it('computes geodesic length and area for WGS84 geometries', () => {
    const line = parsePostgisValue('SRID=4326;LINESTRING(0 0, 1 0)')!;
    const lineMetrics = computeGeometryMetrics(line.geometry, 'geographic');
    expect(lineMetrics.vertices).toBe(2);
    expect(lineMetrics.parts).toBe(1);
    expect(lineMetrics.unit).toBe('metric');
    expect(lineMetrics.length).toBeGreaterThan(110_000);
    expect(lineMetrics.length).toBeLessThan(112_000);
    expect(lineMetrics.area).toBeNull();
    expect(lineMetrics.warnings).toEqual([]);
    expect(formatDistance(lineMetrics.length!, lineMetrics.unit)).toMatch(/111\.19 km|111\.2 km/);

    const polygon = parsePostgisValue('SRID=4326;POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))')!;
    const polyMetrics = computeGeometryMetrics(polygon.geometry, 'geographic');
    expect(polyMetrics.vertices).toBe(5);
    expect(polyMetrics.rings).toBe(1);
    expect(polyMetrics.area).toBeGreaterThan(12_000_000_000);
    expect(polyMetrics.area).toBeLessThan(12_500_000_000);
    expect(formatArea(polyMetrics.area!, polyMetrics.unit)).toContain('km²');
  });

  it('computes planar Euclidean metrics for cartesian geometries', () => {
    const square = parsePostgisValue('POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))')!;
    const metrics = computeGeometryMetrics(square.geometry, 'cartesian');
    expect(metrics.unit).toBe('cartesian');
    expect(metrics.area).toBeCloseTo(100, 6);
    expect(formatArea(metrics.area!, metrics.unit)).toBe('100 sq units');
    expect(formatBbox(square.geometry.bbox)).toBe('[0, 0, 10, 10]');
  });

  it('reports out-of-range WGS84 bounds and empty warnings', () => {
    const outOfRange = parsePostgisValue('SRID=4326;POINT(250 10)')!;
    const outMetrics = computeGeometryMetrics(outOfRange.geometry, 'geographic');
    expect(outMetrics.warnings).toContain(
      'Coordinates fall outside WGS84 bounds (-180..180, -90..90).',
    );

    const empty = parsePostgisValue('POINT EMPTY')!;
    const emptyMetrics = computeGeometryMetrics(empty.geometry, 'cartesian');
    expect(emptyMetrics.vertices).toBe(0);
    expect(emptyMetrics.warnings).toContain('Geometry is empty.');
  });

  it('computes metrics across Multi*, GeometryCollection, Mercator, and warnings', () => {
    const multiPt = parsePostgisValue('SRID=3857;MULTIPOINT((0 0),(111319 0))')!;
    const multiPtMetrics = computeGeometryMetrics(multiPt.geometry, 'mercator');
    expect(multiPtMetrics.vertices).toBe(2);
    expect(multiPtMetrics.parts).toBe(2);
    expect(multiPtMetrics.unit).toBe('metric');

    const multiLine = parsePostgisValue('MULTILINESTRING((0 0, 3 4),(10 0, 10 5))')!;
    const multiLineMetrics = computeGeometryMetrics(multiLine.geometry, 'cartesian');
    expect(multiLineMetrics.length).toBeCloseTo(10, 6);
    expect(formatDistance(0.5, 'cartesian')).toBe('0.5 units');
    expect(formatDistance(15, 'cartesian')).toBe('15 units');
    expect(formatDistance(400, 'metric')).toBe('400 m');

    const withHole = parsePostgisValue(
      'POLYGON((0 0, 10 0, 10 10, 0 10, 0 0),(2 2, 4 2, 4 4, 2 4, 2 2))',
    )!;
    const holeMetrics = computeGeometryMetrics(withHole.geometry, 'cartesian');
    expect(holeMetrics.rings).toBe(2);
    expect(holeMetrics.area).toBeCloseTo(96, 6);

    const multiPoly = parsePostgisValue(
      'MULTIPOLYGON(((0 0, 2 0, 2 2, 0 2, 0 0)),((5 5, 6 5, 6 6, 5 6, 5 5)))',
    )!;
    const multiPolyMetrics = computeGeometryMetrics(multiPoly.geometry, 'cartesian');
    expect(multiPolyMetrics.parts).toBe(2);
    expect(multiPolyMetrics.area).toBeCloseTo(5, 6);

    const collection = parsePostgisValue(
      'GEOMETRYCOLLECTION(POINT(0 0), LINESTRING(0 0, 0 3), POLYGON((0 0, 1 0, 1 1, 0 0)))',
    )!;
    const collMetrics = computeGeometryMetrics(collection.geometry, 'cartesian');
    expect(collMetrics.parts).toBe(3);
    expect(collMetrics.length).toBeCloseTo(3, 6);
    expect(collMetrics.area).toBeCloseTo(0.5, 6);

    const unclosed = parsePostgisValue('POLYGON((0 0, 2 0, 2 2, 0 2))')!;
    expect(computeGeometryMetrics(unclosed.geometry, 'cartesian').warnings).toContain(
      'Polygon ring is not closed.',
    );

    const deg = {
      type: 'Polygon' as const,
      srid: null,
      hasZ: false,
      hasM: false,
      empty: false,
      bbox: [0, 0, 1, 1] as [number, number, number, number],
      coordinates: [
        [[0, 0] as [number, number], [1, 0] as [number, number], [0, 1] as [number, number]],
      ],
    };
    expect(computeGeometryMetrics(deg, 'cartesian').warnings).toContain(
      'Polygon ring has fewer than 4 vertices.',
    );
    expect(formatBbox(null)).toBeNull();
    expect(formatArea(250, 'metric')).toBe('250 m²');
    const mercPoly = parsePostgisValue('SRID=3857;POLYGON((0 0, 1000 0, 1000 1000, 0 1000, 0 0))')!;
    expect(computeGeometryMetrics(mercPoly.geometry, 'mercator').area).toBeGreaterThan(500_000);
    expect(
      computeGeometryMetrics(parsePostgisValue('POINT EMPTY')!.geometry, 'geographic').warnings,
    ).toContain('Geometry is empty.');
  });

  it('computes single-feature viewport, inverse world coords, and scale bar', () => {
    const point = parsePostgisValue('SRID=4326;POINT(-122.4194 37.7749)')!;
    const feature = {
      rowIndex: 0,
      raw: 'SRID=4326;POINT(-122.4194 37.7749)',
      geometry: point.geometry,
      summary: 'Point',
    };
    const viewport = fitViewportToSingleFeature(feature, 600, 400, 'geographic');
    const [lon, lat] = worldToCoord(viewport.centerX, viewport.centerY, 'geographic');
    expect(lon).toBeCloseTo(-122.4194, 4);
    expect(lat).toBeCloseTo(37.7749, 4);

    const merc = worldToCoord(0.5, 0.5, 'mercator');
    expect(merc[0]).toBeCloseTo(0, 4);
    expect(worldToCoord(10, 20, 'cartesian')).toEqual([10, 20]);

    const bar = computeScaleBar(viewport, 600, 400, 'geographic');
    expect(bar).not.toBeNull();
    expect(bar!.widthPx).toBeGreaterThanOrEqual(20);
    expect(bar!.label).toMatch(/\d+ (m|km)/);

    const cartBar = computeScaleBar({ centerX: 0, centerY: 0, scale: 10 }, 600, 400, 'cartesian');
    expect(cartBar?.label).toContain('units');
    expect(computeScaleBar({ centerX: 0, centerY: 0, scale: 0 }, 600, 400, 'cartesian')).toBeNull();
  });
});
