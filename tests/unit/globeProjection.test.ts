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
    expect(computeGlobeScaleBar({ centerLon: 0, centerLat: 0, radius: 0 })).toBeNull();

    const rich = [
      makeFeature(0, 'SRID=4326;MULTIPOINT((-128 37),(-129 38))'),
      makeFeature(1, 'SRID=4326;MULTILINESTRING((-122 44,-119 44),(-122 45,-119 45))'),
      makeFeature(
        2,
        'SRID=4326;POLYGON((-125 32,-115 32,-115 42,-125 42,-125 32),(-121 35,-119 35,-119 37,-121 37,-121 35))',
      ),
      makeFeature(3, 'SRID=4326;MULTIPOLYGON(((-112 32,-108 32,-108 36,-112 36,-112 32)))'),
      makeFeature(4, 'SRID=4326;GEOMETRYCOLLECTION(POINT(-105 39),LINESTRING(-104 38,-102 39))'),
    ];
    const rVp = fitGlobeToFeatures(rich, 800, 600, 'geographic');
    const mpPos = projectOrthographic(-128, 37, rVp, 800, 600);
    expect(
      findHitFeatureOnGlobe(rich, mpPos.x, mpPos.y, rVp, 800, 600, 'geographic')?.rowIndex,
    ).toBe(0);
    const mlPos = projectOrthographic(-120.5, 44, rVp, 800, 600);
    expect(
      findHitFeatureOnGlobe(rich, mlPos.x, mlPos.y, rVp, 800, 600, 'geographic')?.rowIndex,
    ).toBe(1);
    const polyIn = projectOrthographic(-117, 34, rVp, 800, 600);
    expect(
      findHitFeatureOnGlobe(rich, polyIn.x, polyIn.y, rVp, 800, 600, 'geographic')?.rowIndex,
    ).toBe(2);
    const polyHole = projectOrthographic(-120, 36, rVp, 800, 600);
    expect(
      findHitFeatureOnGlobe(rich, polyHole.x, polyHole.y, rVp, 800, 600, 'geographic'),
    ).toBeNull();
    const mpolyIn = projectOrthographic(-110, 34, rVp, 800, 600);
    expect(
      findHitFeatureOnGlobe(rich, mpolyIn.x, mpolyIn.y, rVp, 800, 600, 'geographic')?.rowIndex,
    ).toBe(3);
    const gcPos = projectOrthographic(-105, 39, rVp, 800, 600);
    expect(
      findHitFeatureOnGlobe(rich, gcPos.x, gcPos.y, rVp, 800, 600, 'geographic')?.rowIndex,
    ).toBe(4);
    expect(fitGlobeToFeatures([], 800, 600, 'geographic').radius).toBeGreaterThan(100);
    const wrappedLine = clipPolylineToHemisphere(
      [
        [0, 0],
        [170, 0],
        [0, 10],
      ],
      0,
      0,
    );
    expect(wrappedLine.length).toBeGreaterThanOrEqual(2);
    const fullBack = clipPolygonToHemisphere(
      [
        [-80, -80],
        [80, -80],
        [80, 80],
        [-80, 80],
        [-80, -80],
      ],
      { centerLon: 0, centerLat: 0, radius: 220 },
      800,
      600,
    );
    expect(fullBack.length).toBeGreaterThan(10);
  });
});
