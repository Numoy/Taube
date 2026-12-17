import { describe, expect, it } from 'vitest';
import {
  clampMapScale,
  graticuleLines,
  screenToWorld,
  worldToLonLat,
} from '../../src/renderer/extensions/postgis/mapProjection';

describe('Offline PostGIS map grid', () => {
  it.each([1000, 10, 1e-6])('bounds grid work at scale %s', (scale) => {
    const viewport = { centerX: 0.5, centerY: 0.5, scale };
    const corner = (x: number, y: number) =>
      worldToLonLat(...screenToWorld(x, y, viewport, 1000, 600, 'geographic'));
    const [west, north] = corner(0, 0);
    const [east, south] = corner(1000, 600);
    for (const lines of [graticuleLines(west, east), graticuleLines(south, north)]) {
      expect(lines).toContain(0);
      expect(lines.length).toBeGreaterThan(1);
      expect(lines.length).toBeLessThanOrEqual(11);
      expect(lines.every(Number.isFinite)).toBe(true);
    }
  });

  it('uses finer lines for smaller geographic areas', () => {
    expect(graticuleLines(-0.02, 0.02)).toEqual([-0.02, -0.01, 0, 0.01, 0.02]);
    expect(graticuleLines(-180, 180)).toEqual([-180, -135, -90, -45, 0, 45, 90, 135, 180]);
  });

  it('skips invalid or collapsed ranges and bounds repeated zoom operations', () => {
    expect(graticuleLines(91, 85)).toEqual([]);
    expect(graticuleLines(-Infinity, Infinity)).toEqual([]);
    expect(graticuleLines(1e20, 1e20)).toEqual([]);
    expect(clampMapScale(1e-6 / 1.4)).toBe(1e-6);
    expect(clampMapScale(1e8 * 1.6)).toBe(1e8);
    expect(clampMapScale(250)).toBe(250);
  });
});
