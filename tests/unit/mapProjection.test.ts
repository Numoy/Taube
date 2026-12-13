import { describe, expect, it } from 'vitest';
import {
  findHitFeature,
  fitViewportToFeatures,
  lonLatToWorld,
  mercatorToWorld,
  resolveMapMode,
  screenToWorld,
  tileRangeForViewport,
  worldToLonLat,
  worldToScreen,
  type MapFeature,
} from '../../src/renderer/extensions/postgis/mapProjection';
import { parseWkt } from '../../src/renderer/extensions/postgis/wkt';

function makeFeature(rowIndex: number, wkt: string): MapFeature {
  const geometry = parseWkt(wkt);
  return { rowIndex, raw: wkt, geometry, summary: wkt };
}

describe('PostGIS map projection and hit testing', () => {
  it('determines geographic, mercator, and cartesian map modes from SRID and type', () => {
    expect(resolveMapMode([makeFeature(0, 'SRID=4326;POINT(13.4 52.5)')])).toBe('geographic');
    expect(resolveMapMode([makeFeature(0, 'SRID=3857;POINT(1491680 6891041)')])).toBe('mercator');
    expect(resolveMapMode([makeFeature(0, 'SRID=25833;POINT(391000 5819000)')])).toBe('cartesian');
    expect(resolveMapMode([makeFeature(0, 'POINT(13.4 52.5)')], 'geography')).toBe('geographic');
  });

  it('projects WGS84 and Web Mercator coordinates consistently and computes tile ranges', () => {
    const [wx, wy] = lonLatToWorld(0, 0);
    expect(wx).toBeCloseTo(0.5, 6);
    expect(wy).toBeCloseTo(0.5, 6);
    const [lon, lat] = worldToLonLat(wx, wy);
    expect(lon).toBeCloseTo(0, 6);
    expect(lat).toBeCloseTo(0, 6);

    const [mx, my] = mercatorToWorld(0, 0);
    expect(mx).toBeCloseTo(0.5, 6);
    expect(my).toBeCloseTo(0.5, 6);

    const viewport = fitViewportToFeatures(
      [makeFeature(0, 'SRID=4326;POINT(10 20)')],
      800,
      600,
      'geographic',
    );
    const [sx, sy] = worldToScreen(...lonLatToWorld(10, 20), viewport, 800, 600, 'geographic');
    expect(sx).toBeCloseTo(400, 2);
    expect(sy).toBeCloseTo(300, 2);
    const [rx, ry] = screenToWorld(sx, sy, viewport, 800, 600, 'geographic');
    expect(worldToLonLat(rx, ry)[0]).toBeCloseTo(10, 4);

    const tiles = tileRangeForViewport(viewport, 800, 600);
    expect(tiles.zoom).toBeGreaterThanOrEqual(0);
    expect(tiles.maxX).toBeGreaterThanOrEqual(tiles.minX);
  });

  it('hits points, lines, and polygons accurately including holes', () => {
    const poly = makeFeature(
      0,
      'POLYGON((0 0, 10 0, 10 10, 0 10, 0 0), (3 3, 7 3, 7 7, 3 7, 3 3))',
    );
    const line = makeFeature(1, 'LINESTRING(12 0, 12 10)');
    const point = makeFeature(2, 'POINT(15 5)');
    const features = [poly, line, point];
    const viewport = fitViewportToFeatures(features, 600, 400, 'cartesian');

    const [polyEdgeX, polyEdgeY] = worldToScreen(1, 5, viewport, 600, 400, 'cartesian');
    expect(
      findHitFeature(features, polyEdgeX, polyEdgeY, viewport, 600, 400, 'cartesian')?.rowIndex,
    ).toBe(0);

    const [holeX, holeY] = worldToScreen(5, 5, viewport, 600, 400, 'cartesian');
    expect(findHitFeature(features, holeX, holeY, viewport, 600, 400, 'cartesian')).toBeNull();

    const [lineX, lineY] = worldToScreen(12, 5, viewport, 600, 400, 'cartesian');
    expect(findHitFeature(features, lineX, lineY, viewport, 600, 400, 'cartesian')?.rowIndex).toBe(
      1,
    );

    const [ptX, ptY] = worldToScreen(15, 5, viewport, 600, 400, 'cartesian');
    expect(findHitFeature(features, ptX, ptY, viewport, 600, 400, 'cartesian')?.rowIndex).toBe(2);
  });
});
