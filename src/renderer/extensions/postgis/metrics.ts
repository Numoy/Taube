import type { Coord, ParsedGeometry } from './geometryTypes';
import type { MapMode } from './mapProjection';

const EARTH_RADIUS_M = 6371008.8;
const MERCATOR_EXTENT = 20037508.342789244;

export interface GeometryMetrics {
  vertices: number;
  parts: number;
  rings: number;
  length: number | null;
  area: number | null;
  unit: 'metric' | 'cartesian';
  warnings: string[];
}

function toGeographicCoord(coord: Coord, mode: MapMode): [number, number] {
  if (mode === 'mercator') {
    const lon = (coord[0] / MERCATOR_EXTENT) * 180;
    const latRad = 2 * Math.atan(Math.exp((coord[1] / MERCATOR_EXTENT) * Math.PI)) - Math.PI / 2;
    return [lon, (latRad * 180) / Math.PI];
  }
  return [coord[0], coord[1]];
}

export function haversineDistanceMeters(a: Coord, b: Coord): number {
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const dLat = lat2 - lat1;
  const dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function segmentLength(a: Coord, b: Coord, mode: MapMode): number {
  if (mode === 'cartesian') {
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return haversineDistanceMeters(toGeographicCoord(a, mode), toGeographicCoord(b, mode));
}

function lineLength(coords: Coord[], mode: MapMode): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += segmentLength(coords[i - 1], coords[i], mode);
  }
  return total;
}

function coordsCloseEnough(a: Coord, b: Coord): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-12 && Math.abs(a[1] - b[1]) <= 1e-12;
}

function ringArea(coords: Coord[], mode: MapMode): number {
  if (coords.length < 3) return 0;
  const pts =
    coords.length > 1 && coordsCloseEnough(coords[0], coords[coords.length - 1])
      ? coords.slice(0, -1)
      : coords;
  if (pts.length < 3) return 0;

  if (mode === 'cartesian') {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const next = pts[(i + 1) % pts.length];
      sum += pts[i][0] * next[1] - next[0] * pts[i][1];
    }
    return Math.abs(sum) / 2;
  }

  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const prev = toGeographicCoord(pts[(i - 1 + pts.length) % pts.length], mode);
    const curr = toGeographicCoord(pts[i], mode);
    const next = toGeographicCoord(pts[(i + 1) % pts.length], mode);
    const dLon = ((next[0] - prev[0]) * Math.PI) / 180;
    const lat = (curr[1] * Math.PI) / 180;
    sum += dLon * Math.sin(lat);
  }
  return Math.abs((sum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

function polygonArea(rings: Coord[][], mode: MapMode): number {
  if (!rings.length) return 0;
  let total = ringArea(rings[0], mode);
  for (let i = 1; i < rings.length; i++) {
    total -= ringArea(rings[i], mode);
  }
  return Math.max(0, total);
}

function inspectCoordinates(
  coords: Coord[],
  mode: MapMode,
  state: { hasNonFinite: boolean; hasOutOfBounds: boolean },
) {
  for (const coord of coords) {
    if (!Number.isFinite(coord[0]) || !Number.isFinite(coord[1])) {
      state.hasNonFinite = true;
      continue;
    }
    if (
      mode === 'geographic' &&
      (coord[0] < -180 || coord[0] > 180 || coord[1] < -90 || coord[1] > 90)
    ) {
      state.hasOutOfBounds = true;
    }
  }
}

export function computeGeometryMetrics(geom: ParsedGeometry, mode: MapMode): GeometryMetrics {
  const unit: 'metric' | 'cartesian' = mode === 'cartesian' ? 'cartesian' : 'metric';
  let vertices = 0;
  let parts = 0;
  let rings = 0;
  let lengthSum = 0;
  let hasLength = false;
  let areaSum = 0;
  let hasArea = false;
  let unclosedRing = false;
  let degenerateRing = false;
  const coordState = { hasNonFinite: false, hasOutOfBounds: false };

  function walkPolygon(polyRings: Coord[][]) {
    rings += polyRings.length;
    for (const ring of polyRings) {
      vertices += ring.length;
      inspectCoordinates(ring, mode, coordState);
      if (ring.length < 4) {
        degenerateRing = true;
      } else if (!coordsCloseEnough(ring[0], ring[ring.length - 1])) {
        unclosedRing = true;
      }
    }
    hasArea = true;
    areaSum += polygonArea(polyRings, mode);
  }

  function walk(node: ParsedGeometry) {
    if (node.empty) return;
    switch (node.type) {
      case 'Point':
        vertices += 1;
        parts += 1;
        inspectCoordinates([node.coordinates], mode, coordState);
        break;
      case 'MultiPoint':
        vertices += node.coordinates.length;
        parts += node.coordinates.length;
        inspectCoordinates(node.coordinates, mode, coordState);
        break;
      case 'LineString':
        vertices += node.coordinates.length;
        parts += 1;
        hasLength = true;
        lengthSum += lineLength(node.coordinates, mode);
        inspectCoordinates(node.coordinates, mode, coordState);
        break;
      case 'MultiLineString':
        parts += node.coordinates.length;
        hasLength = true;
        for (const line of node.coordinates) {
          vertices += line.length;
          lengthSum += lineLength(line, mode);
          inspectCoordinates(line, mode, coordState);
        }
        break;
      case 'Polygon':
        parts += 1;
        walkPolygon(node.coordinates);
        break;
      case 'MultiPolygon':
        parts += node.coordinates.length;
        for (const poly of node.coordinates) {
          walkPolygon(poly);
        }
        break;
      case 'GeometryCollection':
        for (const child of node.geometries) walk(child);
        break;
    }
  }

  walk(geom);

  const warnings: string[] = [];
  if (geom.empty) warnings.push('Geometry is empty.');
  if (coordState.hasNonFinite) warnings.push('Geometry contains non-finite coordinates.');
  if (coordState.hasOutOfBounds) {
    warnings.push('Coordinates fall outside WGS84 bounds (-180..180, -90..90).');
  }
  if (degenerateRing) warnings.push('Polygon ring has fewer than 4 vertices.');
  if (unclosedRing) warnings.push('Polygon ring is not closed.');

  return {
    vertices,
    parts,
    rings,
    length: hasLength ? lengthSum : null,
    area: hasArea ? areaSum : null,
    unit,
    warnings,
  };
}

export function formatDistance(value: number, unit: 'metric' | 'cartesian'): string {
  if (unit === 'cartesian') {
    const formatted =
      value < 10
        ? value.toLocaleString(undefined, { maximumFractionDigits: 3 })
        : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    return `${formatted} units`;
  }
  if (value >= 1000) {
    return `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} km`;
  }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} m`;
}

export function formatArea(value: number, unit: 'metric' | 'cartesian'): string {
  if (unit === 'cartesian') {
    return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} sq units`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} km²`;
  }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} m²`;
}

export function formatBbox(bbox: [number, number, number, number] | null): string | null {
  if (!bbox) return null;
  const fmt = (n: number) => Number(n.toFixed(4)).toString();
  return `[${fmt(bbox[0])}, ${fmt(bbox[1])}, ${fmt(bbox[2])}, ${fmt(bbox[3])}]`;
}

export function buildScaleBar(
  unitsPerPx: number,
  unit: 'metric' | 'cartesian',
  maxWidthPx = 96,
): { widthPx: number; label: string } | null {
  if (!Number.isFinite(unitsPerPx) || unitsPerPx <= 0) return null;
  const maxUnits = unitsPerPx * maxWidthPx;
  if (!Number.isFinite(maxUnits) || maxUnits <= 0) return null;
  const pow = Math.pow(10, Math.floor(Math.log10(maxUnits)));
  let chosen = pow;
  for (const step of [1, 2, 5]) {
    if (step * pow <= maxUnits) chosen = step * pow;
  }
  const widthPx = Math.round(chosen / unitsPerPx);
  if (widthPx < 20) return null;
  if (unit === 'cartesian') {
    const label =
      chosen >= 1 ? `${chosen.toLocaleString()} units` : `${Number(chosen.toPrecision(3))} units`;
    return { widthPx, label };
  }
  const label = chosen >= 1000 ? `${(chosen / 1000).toLocaleString()} km` : `${chosen} m`;
  return { widthPx, label };
}
