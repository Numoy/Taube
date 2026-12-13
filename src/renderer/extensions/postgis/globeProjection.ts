import type { Coord, ParsedGeometry } from './geometryTypes';
import type { MapFeature, MapMode } from './mapProjection';
import type { LonLatRing } from './worldAtlas';

export interface GlobeViewport {
  centerLon: number;
  centerLat: number;
  radius: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
  cosC: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6371008.8;
const MERCATOR_EXTENT = 20037508.342789244;

export function normalizeLon(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

export function clampLat(lat: number): number {
  return Math.max(-85, Math.min(85, lat));
}

export function coordToLonLat(coord: Coord, mode: MapMode): [number, number] {
  if (mode === 'mercator') {
    const lon = (coord[0] / MERCATOR_EXTENT) * 180;
    const latRad = 2 * Math.atan(Math.exp((coord[1] / MERCATOR_EXTENT) * Math.PI)) - Math.PI / 2;
    return [lon, latRad * RAD2DEG];
  }
  return [coord[0], coord[1]];
}

function lonLatToUnit(lon: number, lat: number): [number, number, number] {
  const lambda = lon * DEG2RAD;
  const phi = lat * DEG2RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), cosPhi * Math.sin(lambda), Math.sin(phi)];
}

function unitToLonLat([x, y, z]: readonly [number, number, number]): [number, number] {
  const len = Math.hypot(x, y, z) || 1;
  const clampedZ = Math.max(-1, Math.min(1, z / len));
  return [Math.atan2(y, x) * RAD2DEG, Math.asin(clampedZ) * RAD2DEG];
}

function lonLatToCamera(
  lon: number,
  lat: number,
  centerLon: number,
  centerLat: number,
): [number, number, number] {
  const dLon = (lon - centerLon) * DEG2RAD;
  const phi = lat * DEG2RAD;
  const phi0 = centerLat * DEG2RAD;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);
  const nx = cosPhi * Math.sin(dLon);
  const ny = cosPhi0 * sinPhi - sinPhi0 * cosPhi * Math.cos(dLon);
  const cosC = sinPhi0 * sinPhi + cosPhi0 * cosPhi * Math.cos(dLon);
  return [nx, ny, cosC];
}

function cameraToScreen(
  nx: number,
  ny: number,
  viewport: GlobeViewport,
  width: number,
  height: number,
): [number, number] {
  return [width / 2 + viewport.radius * nx, height / 2 - viewport.radius * ny];
}

export function projectOrthographic(
  lon: number,
  lat: number,
  viewport: GlobeViewport,
  width: number,
  height: number,
): ProjectedPoint {
  const [nx, ny, cosC] = lonLatToCamera(lon, lat, viewport.centerLon, viewport.centerLat);
  const [x, y] = cameraToScreen(nx, ny, viewport, width, height);
  return { x, y, visible: cosC >= 0, cosC };
}

export function unprojectOrthographic(
  sx: number,
  sy: number,
  viewport: GlobeViewport,
  width: number,
  height: number,
): [number, number] | null {
  if (!Number.isFinite(viewport.radius) || viewport.radius <= 0) return null;
  const nx = (sx - width / 2) / viewport.radius;
  const ny = (height / 2 - sy) / viewport.radius;
  const rhoSq = nx * nx + ny * ny;
  if (rhoSq > 1) return null;
  if (rhoSq === 0) return [normalizeLon(viewport.centerLon), viewport.centerLat];
  const rho = Math.sqrt(rhoSq);
  const c = Math.asin(Math.min(1, rho));
  const cosC = Math.cos(c);
  const sinC = Math.sin(c);
  const phi0 = viewport.centerLat * DEG2RAD;
  const sinPhi0 = Math.sin(phi0);
  const cosPhi0 = Math.cos(phi0);
  const phi = Math.asin(Math.max(-1, Math.min(1, cosC * sinPhi0 + (ny * sinC * cosPhi0) / rho)));
  const lambda =
    viewport.centerLon * DEG2RAD +
    Math.atan2(nx * sinC, rho * cosPhi0 * cosC - ny * sinPhi0 * sinC);
  return [normalizeLon(lambda * RAD2DEG), phi * RAD2DEG];
}

export function greatCircleSubdivide(
  a: readonly [number, number],
  b: readonly [number, number],
  maxStepDeg = 4,
): [number, number][] {
  const ua = lonLatToUnit(a[0], a[1]);
  const ub = lonLatToUnit(b[0], b[1]);
  const dot = Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2]));
  const omega = Math.acos(dot);
  const steps = Math.max(1, Math.ceil((omega * RAD2DEG) / maxStepDeg));
  if (steps === 1 || omega < 1e-6) {
    return [
      [a[0], a[1]],
      [b[0], b[1]],
    ];
  }
  const sinOmega = Math.sin(omega);
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const w0 = Math.sin((1 - t) * omega) / sinOmega;
    const w1 = Math.sin(t * omega) / sinOmega;
    const pt = unitToLonLat([
      w0 * ua[0] + w1 * ub[0],
      w0 * ua[1] + w1 * ub[1],
      w0 * ua[2] + w1 * ub[2],
    ]);
    out.push(pt);
  }
  return out;
}

function interpolateHorizonPoint(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  const denom = a[2] - b[2];
  const t = Math.abs(denom) < 1e-12 ? 0.5 : a[2] / denom;
  const x = a[0] + t * (b[0] - a[0]);
  const y = a[1] + t * (b[1] - a[1]);
  const len = Math.hypot(x, y) || 1;
  return [x / len, y / len, 0];
}

function subdivideCameraRing(
  ring: LonLatRing,
  centerLon: number,
  centerLat: number,
  maxStepDeg = 6,
): [number, number, number][] {
  if (ring.length < 2) return [];
  const camPts: [number, number, number][] = [];
  for (let i = 1; i < ring.length; i++) {
    const sub = greatCircleSubdivide(ring[i - 1], ring[i], maxStepDeg);
    const startIdx = i === 1 ? 0 : 1;
    for (let j = startIdx; j < sub.length; j++) {
      camPts.push(lonLatToCamera(sub[j][0], sub[j][1], centerLon, centerLat));
    }
  }
  return camPts;
}

export function clipPolylineToHemisphere(
  coords: ReadonlyArray<readonly [number, number]>,
  centerLon: number,
  centerLat: number,
  maxStepDeg = 4,
): [number, number][][] {
  if (coords.length < 2) return [];
  const sampled: [number, number][] = [];
  for (let i = 1; i < coords.length; i++) {
    const sub = greatCircleSubdivide(coords[i - 1], coords[i], maxStepDeg);
    const startIdx = i === 1 ? 0 : 1;
    for (let j = startIdx; j < sub.length; j++) sampled.push(sub[j]);
  }
  const chains: [number, number][][] = [];
  let current: [number, number][] = [];
  let prevCam = lonLatToCamera(sampled[0][0], sampled[0][1], centerLon, centerLat);
  if (prevCam[2] >= 0) current.push(sampled[0]);

  for (let i = 1; i < sampled.length; i++) {
    const nextLonLat = sampled[i];
    const nextCam = lonLatToCamera(nextLonLat[0], nextLonLat[1], centerLon, centerLat);
    if (prevCam[2] >= 0 && nextCam[2] >= 0) {
      current.push(nextLonLat);
    } else if (prevCam[2] >= 0 && nextCam[2] < 0) {
      const h = interpolateHorizonPoint(prevCam, nextCam);
      const lambda0 = centerLon * DEG2RAD;
      const phi0 = centerLat * DEG2RAD;
      const phi = Math.asin(Math.max(-1, Math.min(1, h[1] * Math.cos(phi0))));
      const lambda = lambda0 + Math.atan2(h[0], -h[1] * Math.sin(phi0));
      current.push([normalizeLon(lambda * RAD2DEG), phi * RAD2DEG]);
      if (current.length >= 2) chains.push(current);
      current = [];
    } else if (prevCam[2] < 0 && nextCam[2] >= 0) {
      const h = interpolateHorizonPoint(prevCam, nextCam);
      const lambda0 = centerLon * DEG2RAD;
      const phi0 = centerLat * DEG2RAD;
      const phi = Math.asin(Math.max(-1, Math.min(1, h[1] * Math.cos(phi0))));
      const lambda = lambda0 + Math.atan2(h[0], -h[1] * Math.sin(phi0));
      current = [[normalizeLon(lambda * RAD2DEG), phi * RAD2DEG], nextLonLat];
    }
    prevCam = nextCam;
  }
  if (current.length >= 2) chains.push(current);
  return chains;
}

function pointInLonLatRing(lon: number, lat: number, ring: LonLatRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function appendLimbArc(
  out: [number, number][],
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  ring: LonLatRing,
  viewport: GlobeViewport,
  width: number,
  height: number,
) {
  const a0 = Math.atan2(from[1], from[0]);
  const a1 = Math.atan2(to[1], to[0]);
  let ccwDelta = a1 - a0;
  if (ccwDelta <= 0) ccwDelta += Math.PI * 2;
  const cwDelta = ccwDelta - Math.PI * 2;

  const sampleLimbInside = (angle: number): boolean | null => {
    const [mx, my] = cameraToScreen(
      Math.cos(angle) * 0.999999,
      Math.sin(angle) * 0.999999,
      viewport,
      width,
      height,
    );
    const geo = unprojectOrthographic(mx, my, viewport, width, height);
    return geo ? pointInLonLatRing(geo[0], geo[1], ring) : null;
  };

  const inCcw = sampleLimbInside(a0 + ccwDelta / 2);
  const inCw = sampleLimbInside(a0 + cwDelta / 2);
  let delta: number;
  if (inCcw !== null && inCw !== null && inCcw !== inCw) {
    delta = inCcw ? ccwDelta : cwDelta;
  } else {
    delta = Math.abs(ccwDelta) <= Math.PI ? ccwDelta : cwDelta;
  }

  const steps = Math.max(2, Math.ceil((Math.abs(delta) * RAD2DEG) / 4));
  for (let i = 1; i <= steps; i++) {
    const theta = a0 + (delta * i) / steps;
    out.push(cameraToScreen(Math.cos(theta), Math.sin(theta), viewport, width, height));
  }
}

export function clipPolygonToHemisphere(
  ring: LonLatRing,
  viewport: GlobeViewport,
  width: number,
  height: number,
): [number, number][] {
  const camPts = subdivideCameraRing(ring, viewport.centerLon, viewport.centerLat, 6);
  if (camPts.length < 3) return [];

  const anyVisible = camPts.some((p) => p[2] >= 0);
  if (!anyVisible) {
    if (pointInLonLatRing(viewport.centerLon, viewport.centerLat, ring)) {
      const fullCircle: [number, number][] = [];
      for (let i = 0; i <= 72; i++) {
        const theta = (i / 72) * Math.PI * 2;
        fullCircle.push(cameraToScreen(Math.cos(theta), Math.sin(theta), viewport, width, height));
      }
      return fullCircle;
    }
    return [];
  }

  const allVisible = camPts.every((p) => p[2] >= 0);
  if (allVisible) {
    return camPts.map((p) => cameraToScreen(p[0], p[1], viewport, width, height));
  }

  const screenPts: [number, number][] = [];
  let pendingExit: readonly [number, number, number] | null = null;
  let firstHorizon: readonly [number, number, number] | null = null;
  let lastInsideBeforeFirstExit = false;

  for (let i = 0; i < camPts.length; i++) {
    const curr = camPts[i];
    const next = camPts[(i + 1) % camPts.length];
    const currIn = curr[2] >= 0;
    const nextIn = next[2] >= 0;

    if (currIn) {
      screenPts.push(cameraToScreen(curr[0], curr[1], viewport, width, height));
    }
    if (currIn && !nextIn) {
      const hExit = interpolateHorizonPoint(curr, next);
      if (!firstHorizon) {
        firstHorizon = hExit;
        lastInsideBeforeFirstExit = true;
      }
      screenPts.push(cameraToScreen(hExit[0], hExit[1], viewport, width, height));
      pendingExit = hExit;
    } else if (!currIn && nextIn) {
      const hEnter = interpolateHorizonPoint(curr, next);
      if (!firstHorizon) {
        firstHorizon = hEnter;
        lastInsideBeforeFirstExit = false;
      }
      if (pendingExit) {
        appendLimbArc(screenPts, pendingExit, hEnter, ring, viewport, width, height);
        pendingExit = null;
      } else {
        screenPts.push(cameraToScreen(hEnter[0], hEnter[1], viewport, width, height));
      }
    }
  }

  if (pendingExit && firstHorizon && !lastInsideBeforeFirstExit) {
    appendLimbArc(screenPts, pendingExit, firstHorizon, ring, viewport, width, height);
  }
  return screenPts;
}

function collectFeatureLonLats(geom: ParsedGeometry, mode: MapMode, out: [number, number][]) {
  switch (geom.type) {
    case 'Point':
      if (!geom.empty) out.push(coordToLonLat(geom.coordinates, mode));
      break;
    case 'LineString':
    case 'MultiPoint':
      for (const c of geom.coordinates) out.push(coordToLonLat(c, mode));
      break;
    case 'Polygon':
    case 'MultiLineString':
      for (const part of geom.coordinates) {
        for (const c of part) out.push(coordToLonLat(c, mode));
      }
      break;
    case 'MultiPolygon':
      for (const poly of geom.coordinates) {
        for (const ring of poly) {
          for (const c of ring) out.push(coordToLonLat(c, mode));
        }
      }
      break;
    case 'GeometryCollection':
      for (const child of geom.geometries) collectFeatureLonLats(child, mode, out);
      break;
  }
}

export function featureCenterLonLat(feature: MapFeature, mode: MapMode): [number, number] | null {
  const coords: [number, number][] = [];
  collectFeatureLonLats(feature.geometry, mode, coords);
  if (!coords.length) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const [lon, lat] of coords) {
    const [ux, uy, uz] = lonLatToUnit(lon, lat);
    sx += ux;
    sy += uy;
    sz += uz;
  }
  if (Math.hypot(sx, sy, sz) < 1e-6) return coords[0];
  return unitToLonLat([sx, sy, sz]);
}

export function fitGlobeToFeatures(
  features: MapFeature[],
  width: number,
  height: number,
  mode: MapMode,
): GlobeViewport {
  const minDim = Math.max(120, Math.min(width, height));
  const defaultRadius = minDim * 0.43;
  const coords: [number, number][] = [];
  for (const feature of features) collectFeatureLonLats(feature.geometry, mode, coords);
  if (!coords.length) {
    return { centerLon: -40, centerLat: 28, radius: defaultRadius };
  }
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const [lon, lat] of coords) {
    const [ux, uy, uz] = lonLatToUnit(lon, lat);
    sx += ux;
    sy += uy;
    sz += uz;
  }
  const len = Math.hypot(sx, sy, sz);
  if (len < 1e-6) {
    return { centerLon: coords[0][0], centerLat: clampLat(coords[0][1]), radius: defaultRadius };
  }
  const [centerLon, rawLat] = unitToLonLat([sx, sy, sz]);
  const centerLat = clampLat(rawLat);
  const meanDot = Math.max(-1, Math.min(1, len / coords.length));
  const spreadAngle = Math.acos(meanDot);
  let radius = defaultRadius;
  if (spreadAngle > 0 && spreadAngle < 0.45) {
    const factor = Math.min(2.6, Math.max(1, 0.35 / Math.max(0.14, spreadAngle)));
    radius = defaultRadius * factor;
  }
  return {
    centerLon: normalizeLon(centerLon),
    centerLat,
    radius: Math.min(minDim * 4, radius),
  };
}

export function fitGlobeToSingleFeature(
  feature: MapFeature,
  width: number,
  height: number,
  mode: MapMode,
  currentRadius?: number,
): GlobeViewport {
  const minDim = Math.max(120, Math.min(width, height));
  const center = featureCenterLonLat(feature, mode);
  if (!center) return { centerLon: 0, centerLat: 20, radius: currentRadius ?? minDim * 0.45 };
  return {
    centerLon: normalizeLon(center[0]),
    centerLat: clampLat(center[1]),
    radius: Math.max(currentRadius ?? 0, minDim * 0.56),
  };
}

export function countBacksideFeatures(
  features: MapFeature[],
  viewport: GlobeViewport,
  width: number,
  height: number,
  mode: MapMode,
): number {
  let hidden = 0;
  for (const feature of features) {
    const center = featureCenterLonLat(feature, mode);
    if (!center) continue;
    if (!projectOrthographic(center[0], center[1], viewport, width, height).visible) {
      hidden++;
    }
  }
  return hidden;
}

function pointToSegDistSq(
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
  return (px - (x1 + t * dx)) ** 2 + (py - (y1 + t * dy)) ** 2;
}

function pointInScreenRing(px: number, py: number, ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function hitTestOnGlobe(
  geom: ParsedGeometry,
  sx: number,
  sy: number,
  viewport: GlobeViewport,
  width: number,
  height: number,
  mode: MapMode,
): boolean {
  switch (geom.type) {
    case 'Point': {
      if (geom.empty) return false;
      const [lon, lat] = coordToLonLat(geom.coordinates, mode);
      const p = projectOrthographic(lon, lat, viewport, width, height);
      return p.visible && (p.x - sx) ** 2 + (p.y - sy) ** 2 <= 100;
    }
    case 'MultiPoint':
      return geom.coordinates.some((c) => {
        const [lon, lat] = coordToLonLat(c, mode);
        const p = projectOrthographic(lon, lat, viewport, width, height);
        return p.visible && (p.x - sx) ** 2 + (p.y - sy) ** 2 <= 100;
      });
    case 'LineString': {
      const chains = clipPolylineToHemisphere(
        geom.coordinates.map((c) => coordToLonLat(c, mode)),
        viewport.centerLon,
        viewport.centerLat,
      );
      return chains.some((chain) => {
        const pts = chain.map(([lon, lat]) => {
          const p = projectOrthographic(lon, lat, viewport, width, height);
          return [p.x, p.y] as const;
        });
        for (let i = 1; i < pts.length; i++) {
          if (pointToSegDistSq(sx, sy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= 64) {
            return true;
          }
        }
        return false;
      });
    }
    case 'MultiLineString':
      return geom.coordinates.some((line) => {
        const chains = clipPolylineToHemisphere(
          line.map((c) => coordToLonLat(c, mode)),
          viewport.centerLon,
          viewport.centerLat,
        );
        return chains.some((chain) => {
          const pts = chain.map(([lon, lat]) => {
            const p = projectOrthographic(lon, lat, viewport, width, height);
            return [p.x, p.y] as const;
          });
          for (let i = 1; i < pts.length; i++) {
            if (
              pointToSegDistSq(sx, sy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= 64
            ) {
              return true;
            }
          }
          return false;
        });
      });
    case 'Polygon': {
      if (geom.empty || !geom.coordinates.length) return false;
      const rings = geom.coordinates.map((ring) =>
        clipPolygonToHemisphere(
          ring.map((c) => coordToLonLat(c, mode)),
          viewport,
          width,
          height,
        ),
      );
      if (rings[0].length >= 3 && pointInScreenRing(sx, sy, rings[0])) {
        if (!rings.slice(1).some((hole) => hole.length >= 3 && pointInScreenRing(sx, sy, hole))) {
          return true;
        }
      }
      const fallback = coordToLonLat(geom.coordinates[0][0], mode);
      const fp = projectOrthographic(fallback[0], fallback[1], viewport, width, height);
      return fp.visible && (fp.x - sx) ** 2 + (fp.y - sy) ** 2 <= 81;
    }
    case 'MultiPolygon':
      return geom.coordinates.some((poly) => {
        if (!poly.length) return false;
        const rings = poly.map((ring) =>
          clipPolygonToHemisphere(
            ring.map((c) => coordToLonLat(c, mode)),
            viewport,
            width,
            height,
          ),
        );
        if (rings[0].length >= 3 && pointInScreenRing(sx, sy, rings[0])) {
          if (!rings.slice(1).some((hole) => hole.length >= 3 && pointInScreenRing(sx, sy, hole))) {
            return true;
          }
        }
        return false;
      });
    case 'GeometryCollection':
      return geom.geometries.some((child) =>
        hitTestOnGlobe(child, sx, sy, viewport, width, height, mode),
      );
  }
}

export function findHitFeatureOnGlobe(
  features: MapFeature[],
  sx: number,
  sy: number,
  viewport: GlobeViewport,
  width: number,
  height: number,
  mode: MapMode,
): MapFeature | null {
  for (let i = features.length - 1; i >= 0; i--) {
    if (hitTestOnGlobe(features[i].geometry, sx, sy, viewport, width, height, mode)) {
      return features[i];
    }
  }
  return null;
}

export function computeGlobeScaleBar(
  viewport: GlobeViewport,
  maxWidthPx = 96,
): { widthPx: number; label: string } | null {
  if (!Number.isFinite(viewport.radius) || viewport.radius <= 0) return null;
  const metersPerPx = EARTH_RADIUS_M / viewport.radius;
  const maxMeters = metersPerPx * maxWidthPx;
  if (!Number.isFinite(maxMeters) || maxMeters <= 0) return null;
  const pow = Math.pow(10, Math.floor(Math.log10(maxMeters)));
  let chosen = pow;
  for (const step of [1, 2, 5]) {
    if (step * pow <= maxMeters) chosen = step * pow;
  }
  const widthPx = Math.round(chosen / metersPerPx);
  if (widthPx < 20) return null;
  const label = chosen >= 1000 ? `${(chosen / 1000).toLocaleString()} km` : `${chosen} m`;
  return { widthPx, label };
}
