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

    const bar = computeScaleBar(viewport, 600, 400, 'geographic');
    expect(bar).not.toBeNull();
    expect(bar!.widthPx).toBeGreaterThanOrEqual(20);
    expect(bar!.label).toMatch(/\d+ (m|km)/);
  });
});
