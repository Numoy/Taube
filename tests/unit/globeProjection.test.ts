import { describe, expect, it } from 'vitest';
import {
  clipPolygonToHemisphere,
  clipPolylineToHemisphere,
  computeGlobeScaleBar,
  coordToLonLat,
  countBacksideFeatures,
  findHitFeatureOnGlobe,
  fitGlobeToFeatures,
  fitGlobeToSingleFeature,
  greatCircleSubdivide,
  projectOrthographic,
  unprojectOrthographic,
} from '../../src/renderer/extensions/postgis/globeProjection';
import type { MapFeature } from '../../src/renderer/extensions/postgis/mapProjection';
import { parseWkt } from '../../src/renderer/extensions/postgis/wkt';
import {
  WORLD_LAND_BOUNDS,
  WORLD_LANDMASSES,
} from '../../src/renderer/extensions/postgis/worldAtlas';

function makeFeature(rowIndex: number, wkt: string): MapFeature {
  return { rowIndex, raw: wkt, geometry: parseWkt(wkt), summary: wkt };
}

describe('PostGIS 3D orthographic globe and offline world atlas', () => {
  it('validates offline world landmass rings and precomputed bounds', () => {
    expect(WORLD_LANDMASSES.length).toBeGreaterThanOrEqual(15);
    expect(WORLD_LAND_BOUNDS.length).toBe(WORLD_LANDMASSES.length);
    WORLD_LANDMASSES.forEach((ring, index) => {
      expect(ring.length).toBeGreaterThanOrEqual(4);
      expect(ring[0]).toEqual(ring[ring.length - 1]);
      for (const [lon, lat] of ring) {
        expect(lon).toBeGreaterThanOrEqual(-180);
        expect(lon).toBeLessThanOrEqual(180);
        expect(lat).toBeGreaterThanOrEqual(-90);
        expect(lat).toBeLessThanOrEqual(85);
      }
      const bounds = WORLD_LAND_BOUNDS[index];
      expect(bounds[0]).toBeLessThanOrEqual(bounds[2]);
      expect(bounds[1]).toBeLessThanOrEqual(bounds[3]);
    });
  });

  it('projects and unprojects orthographic coordinates accurately', () => {
    const viewport = { centerLon: -100, centerLat: 35, radius: 220 };
    const front = projectOrthographic(-100, 35, viewport, 800, 600);
    expect(front.visible).toBe(true);
    expect(front.x).toBeCloseTo(400, 4);
    expect(front.y).toBeCloseTo(300, 4);

    const roundTrip = unprojectOrthographic(front.x, front.y, viewport, 800, 600);
    expect(roundTrip).not.toBeNull();
    expect(roundTrip![0]).toBeCloseTo(-100, 4);
    expect(roundTrip![1]).toBeCloseTo(35, 4);

    const backside = projectOrthographic(80, -35, viewport, 800, 600);
    expect(backside.visible).toBe(false);
    expect(unprojectOrthographic(10, 10, viewport, 800, 600)).toBeNull();

    const fromMercator = coordToLonLat([0, 0], 'mercator');
    expect(fromMercator[0]).toBeCloseTo(0, 6);
    expect(fromMercator[1]).toBeCloseTo(0, 6);
  });

  it('subdivides great circles and clips polylines and polygons cleanly at the horizon', () => {
    const arc = greatCircleSubdivide([-122.4, 37.8], [-0.1, 51.5], 5);
    expect(arc.length).toBeGreaterThan(8);

    const clippedLine = clipPolylineToHemisphere(
      [
        [0, 0],
        [150, 0],
      ],
      0,
      0,
    );
    expect(clippedLine.length).toBe(1);
    expect(clippedLine[0].at(-1)![0]).toBeCloseTo(90, 0);

    const eurasia = clipPolygonToHemisphere(
      WORLD_LANDMASSES[8],
      { centerLon: 10, centerLat: 45, radius: 200 },
      800,
      600,
    );
    expect(eurasia.length).toBeGreaterThan(10);

    const japanSliver = clipPolygonToHemisphere(
      WORLD_LANDMASSES[9],
      { centerLon: -74.3, centerLat: 54.52, radius: 129 },
      800,
      300,
    );
    expect(japanSliver.length).toBeGreaterThan(2);
    const japanXs = japanSliver.map((p) => p[0]);
    expect(Math.max(...japanXs) - Math.min(...japanXs)).toBeLessThan(40);
  });

  it('fits globe viewports, counts backside features, hit-tests, and builds a metric scale bar', () => {
    const sf = makeFeature(0, 'SRID=4326;POINT(-122.4194 37.7749)');
    const capeTown = makeFeature(1, 'SRID=4326;POINT(18.4241 -33.9249)');
    const line = makeFeature(2, 'SRID=4326;LINESTRING(-74 40.7, -0.1 51.5)');
    const viewport = fitGlobeToFeatures([sf, line], 800, 600, 'geographic');
    expect(viewport.radius).toBeGreaterThan(100);

    const sfFocus = fitGlobeToSingleFeature(sf, 800, 600, 'geographic');
    expect(sfFocus.centerLon).toBeCloseTo(-122.4194, 3);
    expect(sfFocus.centerLat).toBeCloseTo(37.7749, 3);
    expect(countBacksideFeatures([sf, capeTown], sfFocus, 800, 600, 'geographic')).toBe(1);

    const hitPos = projectOrthographic(-122.4194, 37.7749, sfFocus, 800, 600);
    expect(
      findHitFeatureOnGlobe([sf, capeTown], hitPos.x, hitPos.y, sfFocus, 800, 600, 'geographic')
        ?.rowIndex,
    ).toBe(0);

    const scale = computeGlobeScaleBar(sfFocus);
    expect(scale).not.toBeNull();
    expect(scale!.widthPx).toBeGreaterThanOrEqual(20);
    expect(scale!.label).toMatch(/\d+ (m|km)/);
  });
});
