import { bboxFromCoords, mergeBbox } from './ewkb';
import type { Coord, GeoJsonGeometry, ParsedGeometry } from './geometryTypes';

export function supportsGeoJson(geom: ParsedGeometry, fallbackSrid?: number | null): boolean {
  if ((geom.srid ?? fallbackSrid) !== 4326) return false;
  const b = geom.bbox;
  if (!b || b[0] < -180 || b[1] < -90 || b[2] > 180 || b[3] > 90) return false;
  return (
    geom.type !== 'GeometryCollection' ||
    geom.geometries.every((child) => supportsGeoJson(child, 4326))
  );
}

export function geometryToGeoJson(geom: ParsedGeometry): GeoJsonGeometry | null {
  const position = (coord: Coord) => coord.slice(0, geom.hasZ ? 3 : 2);
  switch (geom.type) {
    case 'Point':
      return geom.empty ? null : { type: 'Point', coordinates: position(geom.coordinates) };
    case 'LineString':
      return {
        type: 'LineString',
        coordinates: geom.coordinates.map(position),
      };
    case 'Polygon':
      return {
        type: 'Polygon',
        coordinates: geom.coordinates.map((ring) => ring.map(position)),
      };
    case 'MultiPoint':
      return {
        type: 'MultiPoint',
        coordinates: geom.coordinates.map(position),
      };
    case 'MultiLineString':
      return {
        type: 'MultiLineString',
        coordinates: geom.coordinates.map((line) => line.map(position)),
      };
    case 'MultiPolygon':
      return {
        type: 'MultiPolygon',
        coordinates: geom.coordinates.map((poly) => poly.map((ring) => ring.map(position))),
      };
    case 'GeometryCollection':
      return {
        type: 'GeometryCollection',
        geometries: geom.geometries
          .map(geometryToGeoJson)
          .filter((item): item is GeoJsonGeometry => item !== null),
      };
  }
}

function validateCoord(value: unknown): Coord {
  if (!Array.isArray(value) || value.length < 2) {
    throw new Error('GeoJSON coordinates must contain at least [x, y].');
  }
  const x = value[0];
  const y = value[1];
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y)
  ) {
    throw new Error('GeoJSON coordinates must be finite numbers.');
  }
  if (x < -180 || x > 180 || y < -90 || y > 90) {
    throw new Error(
      'GeoJSON requires WGS84 longitude and latitude. Transform the geometry to SRID 4326 first.',
    );
  }
  const coord: Coord = [x, y];
  if (value.length >= 3) {
    if (typeof value[2] !== 'number' || !Number.isFinite(value[2])) {
      throw new Error('GeoJSON Z coordinate must be a finite number.');
    }
    coord.push(value[2]);
  }
  return coord;
}

function validateCoordArray(value: unknown): Coord[] {
  if (!Array.isArray(value)) throw new Error('Expected an array of coordinates.');
  return value.map(validateCoord);
}

function checkGeoJsonCrs(obj: Record<string, unknown>) {
  if ('crs' in obj || 'srid' in obj)
    throw new Error('GeoJSON requires WGS84 coordinates without a custom CRS or SRID.');
}

function parseGeoJsonGeometryObject(obj: Record<string, unknown>, depth = 0): ParsedGeometry {
  if (depth > 16) throw new Error('GeoJSON GeometryCollection nesting is too deep.');
  checkGeoJsonCrs(obj);
  const type = obj.type;
  switch (type) {
    case 'Point': {
      const coord = validateCoord(obj.coordinates);
      return {
        type: 'Point',
        srid: 4326,
        hasZ: coord.length >= 3,
        hasM: false,
        empty: false,
        coordinates: coord,
        bbox: [coord[0], coord[1], coord[0], coord[1]],
      };
    }
    case 'LineString': {
      const coords = validateCoordArray(obj.coordinates);
      if (coords.length > 0 && coords.length < 2) {
        throw new Error('GeoJSON LineString requires at least 2 positions.');
      }
      return {
        type: 'LineString',
        srid: 4326,
        hasZ: coords.some((c) => c.length >= 3),
        hasM: false,
        empty: coords.length === 0,
        coordinates: coords,
        bbox: bboxFromCoords(coords),
      };
    }
    case 'Polygon': {
      if (!Array.isArray(obj.coordinates)) throw new Error('Expected Polygon coordinate rings.');
      const rings = obj.coordinates.map(validateCoordArray);
      let bbox: [number, number, number, number] | null = null;
      for (const ring of rings) {
        if (ring.length > 0 && ring.length < 4) {
          throw new Error('GeoJSON Polygon rings require at least 4 positions.');
        }
        bbox = mergeBbox(bbox, bboxFromCoords(ring));
      }
      return {
        type: 'Polygon',
        srid: 4326,
        hasZ: rings.some((r) => r.some((c) => c.length >= 3)),
        hasM: false,
        empty: rings.length === 0,
        coordinates: rings,
        bbox,
      };
    }
    case 'MultiPoint': {
      const coords = validateCoordArray(obj.coordinates);
      return {
        type: 'MultiPoint',
        srid: 4326,
        hasZ: coords.some((c) => c.length >= 3),
        hasM: false,
        empty: coords.length === 0,
        coordinates: coords,
        bbox: bboxFromCoords(coords),
      };
    }
    case 'MultiLineString': {
      if (!Array.isArray(obj.coordinates)) throw new Error('Expected MultiLineString lines.');
      const lines = obj.coordinates.map(validateCoordArray);
      let bbox: [number, number, number, number] | null = null;
      for (const line of lines) bbox = mergeBbox(bbox, bboxFromCoords(line));
      return {
        type: 'MultiLineString',
        srid: 4326,
        hasZ: lines.some((l) => l.some((c) => c.length >= 3)),
        hasM: false,
        empty: lines.length === 0,
        coordinates: lines,
        bbox,
      };
    }
    case 'MultiPolygon': {
      if (!Array.isArray(obj.coordinates)) throw new Error('Expected MultiPolygon polygons.');
      const polygons = obj.coordinates.map((poly) => {
        if (!Array.isArray(poly)) throw new Error('Expected Polygon rings.');
        return poly.map(validateCoordArray);
      });
      let bbox: [number, number, number, number] | null = null;
      for (const poly of polygons) {
        for (const ring of poly) bbox = mergeBbox(bbox, bboxFromCoords(ring));
      }
      return {
        type: 'MultiPolygon',
        srid: 4326,
        hasZ: polygons.some((p) => p.some((r) => r.some((c) => c.length >= 3))),
        hasM: false,
        empty: polygons.length === 0,
        coordinates: polygons,
        bbox,
      };
    }
    case 'GeometryCollection': {
      if (!Array.isArray(obj.geometries)) {
        throw new Error('GeoJSON GeometryCollection requires a geometries array.');
      }
      const geometries = obj.geometries.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Invalid geometry inside GeometryCollection.');
        }
        return parseGeoJsonGeometryObject(item as Record<string, unknown>, depth + 1);
      });
      let bbox: [number, number, number, number] | null = null;
      for (const child of geometries) bbox = mergeBbox(bbox, child.bbox);
      return {
        type: 'GeometryCollection',
        srid: 4326,
        hasZ: geometries.some((g) => g.hasZ),
        hasM: false,
        empty: geometries.length === 0,
        geometries,
        bbox,
      };
    }
    default:
      throw new Error(
        'Enter a valid GeoJSON geometry, Feature, or single-feature FeatureCollection.',
      );
  }
}

export function parseGeoJsonInput(text: string): ParsedGeometry {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Enter a valid GeoJSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  checkGeoJsonCrs(obj);
  if (obj.type === 'Feature') {
    if (!obj.geometry || typeof obj.geometry !== 'object' || Array.isArray(obj.geometry)) {
      throw new Error('GeoJSON Feature must contain a non-null geometry object.');
    }
    return parseGeoJsonGeometryObject(obj.geometry as Record<string, unknown>);
  }
  if (obj.type === 'FeatureCollection') {
    if (!Array.isArray(obj.features) || obj.features.length !== 1) {
      throw new Error(
        'GeoJSON FeatureCollection for a single cell must contain exactly 1 Feature.',
      );
    }
    const feature = obj.features[0];
    if (
      !feature ||
      typeof feature !== 'object' ||
      Array.isArray(feature) ||
      (feature as Record<string, unknown>).type !== 'Feature'
    ) {
      throw new Error('Invalid Feature in GeoJSON FeatureCollection.');
    }
    checkGeoJsonCrs(feature as Record<string, unknown>);
    const geometry = (feature as Record<string, unknown>).geometry;
    if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) {
      throw new Error('GeoJSON Feature must contain a non-null geometry object.');
    }
    return parseGeoJsonGeometryObject(geometry as Record<string, unknown>);
  }
  return parseGeoJsonGeometryObject(obj);
}
