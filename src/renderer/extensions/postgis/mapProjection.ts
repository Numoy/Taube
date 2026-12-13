import type { Coord, ParsedGeometry } from './geometryTypes';
import { haversineDistanceMeters } from './metrics';

export type MapMode = 'geographic' | 'mercator' | 'cartesian';

export interface MapFeature {
  rowIndex: number;
  raw: string;
  geometry: ParsedGeometry;
  summary: string;
  label?: string;
}

export interface MapViewport {
  centerX: number;
  centerY: number;
  scale: number;
}

const MERCATOR_MAX_LAT = 85.05112877980659;
const MERCATOR_EXTENT = 20037508.342789244;

export function resolveMapMode(
  features: MapFeature[],
  columnBase?: 'geometry' | 'geography',
  columnSrid?: number | null,
): MapMode {
  const srids = new Set<number>();
  for (const feature of features) {
    if (feature.geometry.srid && feature.geometry.srid > 0) {
      srids.add(feature.geometry.srid);
    }
  }
  if (srids.size === 0 && columnSrid && columnSrid > 0) {
    srids.add(columnSrid);
  }
  if (srids.size === 0 && columnBase === 'geography') {
    return 'geographic';
  }
  if (srids.size === 1) {
    const [srid] = srids;
    if (srid === 4326) return 'geographic';
    if (srid === 3857) return 'mercator';
  }
  if (srids.size === 0 && features.length > 0) {
    const looksGeographic = features.every((feature) => {
      const bbox = feature.geometry.bbox;
      return !bbox || (bbox[0] >= -180 && bbox[2] <= 180 && bbox[1] >= -90 && bbox[3] <= 90);
    });
    if (looksGeographic && columnBase === 'geography') return 'geographic';
  }
  return 'cartesian';
}

export function lonLatToWorld(lon: number, lat: number): [number, number] {
  const clampedLat = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat));
  const x = (lon + 180) / 360;
  const sin = Math.sin((clampedLat * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return [x, y];
}

export function mercatorToWorld(mx: number, my: number): [number, number] {
  const x = (mx + MERCATOR_EXTENT) / (2 * MERCATOR_EXTENT);
  const y = (MERCATOR_EXTENT - my) / (2 * MERCATOR_EXTENT);
  return [x, y];
}

export function worldToLonLat(wx: number, wy: number): [number, number] {
  const lon = wx * 360 - 180;
  const n = Math.PI * (1 - 2 * wy);
  const lat = (Math.atan(Math.sinh(n)) * 180) / Math.PI;
  return [lon, lat];
}

export function worldToMercator(wx: number, wy: number): [number, number] {
  return [wx * 2 * MERCATOR_EXTENT - MERCATOR_EXTENT, MERCATOR_EXTENT - wy * 2 * MERCATOR_EXTENT];
}

export function worldToCoord(wx: number, wy: number, mode: MapMode): [number, number] {
  if (mode === 'geographic') return worldToLonLat(wx, wy);
  if (mode === 'mercator') return worldToMercator(wx, wy);
  return [wx, wy];
}

export function coordToWorld(coord: Coord, mode: MapMode): [number, number] {
  if (mode === 'geographic') return lonLatToWorld(coord[0], coord[1]);
  if (mode === 'mercator') return mercatorToWorld(coord[0], coord[1]);
  return [coord[0], coord[1]];
}

export function worldToScreen(
  wx: number,
  wy: number,
  viewport: MapViewport,
  width: number,
  height: number,
  mode: MapMode,
): [number, number] {
  const sx = width / 2 + (wx - viewport.centerX) * viewport.scale;
  const sy =
    mode === 'cartesian'
      ? height / 2 - (wy - viewport.centerY) * viewport.scale
      : height / 2 + (wy - viewport.centerY) * viewport.scale;
  return [sx, sy];
}

export function screenToWorld(
  sx: number,
  sy: number,
  viewport: MapViewport,
  width: number,
  height: number,
  mode: MapMode,
): [number, number] {
  const wx = viewport.centerX + (sx - width / 2) / viewport.scale;
  const wy =
    mode === 'cartesian'
      ? viewport.centerY - (sy - height / 2) / viewport.scale
      : viewport.centerY + (sy - height / 2) / viewport.scale;
  return [wx, wy];
}

function collectWorldBounds(
  geom: ParsedGeometry,
  mode: MapMode,
  bounds: [number, number, number, number],
): void {
  const addCoord = (coord: Coord) => {
    const [wx, wy] = coordToWorld(coord, mode);
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    if (wx < bounds[0]) bounds[0] = wx;
    if (wy < bounds[1]) bounds[1] = wy;
    if (wx > bounds[2]) bounds[2] = wx;
    if (wy > bounds[3]) bounds[3] = wy;
  };
  switch (geom.type) {
    case 'Point':
      if (!geom.empty) addCoord(geom.coordinates);
      break;
    case 'LineString':
    case 'MultiPoint':
      geom.coordinates.forEach(addCoord);
      break;
    case 'Polygon':
    case 'MultiLineString':
      geom.coordinates.forEach((part) => part.forEach(addCoord));
      break;
    case 'MultiPolygon':
      geom.coordinates.forEach((poly) => poly.forEach((ring) => ring.forEach(addCoord)));
      break;
    case 'GeometryCollection':
      geom.geometries.forEach((child) => collectWorldBounds(child, mode, bounds));
      break;
  }
}

export function fitViewportToFeatures(
  features: MapFeature[],
  width: number,
  height: number,
  mode: MapMode,
  padding = 36,
): MapViewport {
  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const feature of features) {
    collectWorldBounds(feature.geometry, mode, bounds);
  }
  const safeW = Math.max(64, width - padding * 2);
  const safeH = Math.max(64, height - padding * 2);
  if (!Number.isFinite(bounds[0])) {
    return mode === 'cartesian'
      ? { centerX: 0, centerY: 0, scale: 1 }
      : { centerX: 0.5, centerY: 0.5, scale: Math.min(safeW, safeH) };
  }
  const centerX = (bounds[0] + bounds[2]) / 2;
  const centerY = (bounds[1] + bounds[3]) / 2;
  const spanX = bounds[2] - bounds[0];
  const spanY = bounds[3] - bounds[1];
  if (spanX === 0 && spanY === 0) {
    return {
      centerX,
      centerY,
      scale: mode === 'cartesian' ? 40 : 256 * Math.pow(2, 11),
    };
  }
  const scale = Math.min(
    spanX > 0 ? safeW / spanX : Infinity,
    spanY > 0 ? safeH / spanY : Infinity,
  );
  const maxScale = mode === 'cartesian' ? 1e7 : 256 * Math.pow(2, 16);
  const minScale = mode === 'cartesian' ? 1e-6 : Math.min(safeW, safeH);
  return {
    centerX,
    centerY,
    scale: Math.max(minScale, Math.min(maxScale, scale)),
  };
}

export function fitViewportToSingleFeature(
  feature: MapFeature,
  width: number,
  height: number,
  mode: MapMode,
  padding = 48,
): MapViewport {
  return fitViewportToFeatures([feature], width, height, mode, padding);
}

export function computeScaleBar(
  viewport: MapViewport,
  width: number,
  height: number,
  mode: MapMode,
  maxWidthPx = 96,
): { widthPx: number; label: string } | null {
  if (!Number.isFinite(viewport.scale) || viewport.scale <= 0 || width <= 0 || height <= 0) {
    return null;
  }
  const steps = [1, 2, 5];
  if (mode === 'cartesian') {
    const unitsPerPx = 1 / viewport.scale;
    const maxUnits = unitsPerPx * maxWidthPx;
    if (!Number.isFinite(maxUnits) || maxUnits <= 0) return null;
    const pow = Math.pow(10, Math.floor(Math.log10(maxUnits)));
    let chosen = pow;
    for (const step of steps) {
      if (step * pow <= maxUnits) chosen = step * pow;
    }
    const widthPx = Math.round(chosen / unitsPerPx);
    if (widthPx < 20) return null;
    const label =
      chosen >= 1 ? `${chosen.toLocaleString()} units` : `${Number(chosen.toPrecision(3))} units`;
    return { widthPx, label };
  }

  const [wx0, wy0] = screenToWorld(width / 2, height / 2, viewport, width, height, mode);
  const [wx1, wy1] = screenToWorld(width / 2 + 1, height / 2, viewport, width, height, mode);
  const c0 = worldToLonLat(wx0, wy0);
  const c1 = worldToLonLat(wx1, wy1);
  const metersPerPx = haversineDistanceMeters(c0, c1);
  if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return null;
  const maxMeters = metersPerPx * maxWidthPx;
  const pow = Math.pow(10, Math.floor(Math.log10(maxMeters)));
  let chosen = pow;
  for (const step of steps) {
    if (step * pow <= maxMeters) chosen = step * pow;
  }
  const widthPx = Math.round(chosen / metersPerPx);
  if (widthPx < 20) return null;
  const label = chosen >= 1000 ? `${(chosen / 1000).toLocaleString()} km` : `${chosen} m`;
  return { widthPx, label };
}

export function tileRangeForViewport(
  viewport: MapViewport,
  width: number,
  height: number,
): { zoom: number; minX: number; maxX: number; minY: number; maxY: number } {
  const rawZoom = Math.round(Math.log2(Math.max(1, viewport.scale / 256)));
  const zoom = Math.max(0, Math.min(18, rawZoom));
  const count = 1 << zoom;
  const [left, top] = screenToWorld(0, 0, viewport, width, height, 'geographic');
  const [right, bottom] = screenToWorld(width, height, viewport, width, height, 'geographic');
  const minX = Math.max(0, Math.floor(left * count));
  const maxX = Math.min(count - 1, Math.floor(right * count));
  const minY = Math.max(0, Math.floor(top * count));
  const maxY = Math.min(count - 1, Math.floor(bottom * count));
  return { zoom, minX, maxX, minY, maxY };
}

function pointToSegmentDistanceSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return (px - x1) ** 2 + (py - y1) ** 2;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function pointInRing(px: number, py: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function hitTestGeometry(
  geom: ParsedGeometry,
  sx: number,
  sy: number,
  viewport: MapViewport,
  width: number,
  height: number,
  mode: MapMode,
): boolean {
  const toScreen = (coord: Coord) => {
    const [wx, wy] = coordToWorld(coord, mode);
    return worldToScreen(wx, wy, viewport, width, height, mode);
  };
  switch (geom.type) {
    case 'Point': {
      if (geom.empty) return false;
      const [px, py] = toScreen(geom.coordinates);
      return (px - sx) ** 2 + (py - sy) ** 2 <= 81;
    }
    case 'MultiPoint':
      return geom.coordinates.some((coord) => {
        const [px, py] = toScreen(coord);
        return (px - sx) ** 2 + (py - sy) ** 2 <= 81;
      });
    case 'LineString': {
      const pts = geom.coordinates.map(toScreen);
      for (let i = 1; i < pts.length; i++) {
        if (
          pointToSegmentDistanceSq(sx, sy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= 49
        ) {
          return true;
        }
      }
      return false;
    }
    case 'MultiLineString':
      return geom.coordinates.some((line) => {
        const pts = line.map(toScreen);
        for (let i = 1; i < pts.length; i++) {
          if (
            pointToSegmentDistanceSq(sx, sy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <=
            49
          ) {
            return true;
          }
        }
        return false;
      });
    case 'Polygon': {
      if (geom.empty || !geom.coordinates.length) return false;
      const rings = geom.coordinates.map((ring) => ring.map(toScreen));
      if (!pointInRing(sx, sy, rings[0])) return false;
      return !rings.slice(1).some((hole) => pointInRing(sx, sy, hole));
    }
    case 'MultiPolygon':
      return geom.coordinates.some((poly) => {
        if (!poly.length) return false;
        const rings = poly.map((ring) => ring.map(toScreen));
        if (!pointInRing(sx, sy, rings[0])) return false;
        return !rings.slice(1).some((hole) => pointInRing(sx, sy, hole));
      });
    case 'GeometryCollection':
      return geom.geometries.some((child) =>
        hitTestGeometry(child, sx, sy, viewport, width, height, mode),
      );
  }
}

export function findHitFeature(
  features: MapFeature[],
  sx: number,
  sy: number,
  viewport: MapViewport,
  width: number,
  height: number,
  mode: MapMode,
): MapFeature | null {
  for (let i = features.length - 1; i >= 0; i--) {
    if (hitTestGeometry(features[i].geometry, sx, sy, viewport, width, height, mode)) {
      return features[i];
    }
  }
  return null;
}
