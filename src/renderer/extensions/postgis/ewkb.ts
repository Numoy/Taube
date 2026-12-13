import type { Coord, ParsedGeometry } from './geometryTypes';

const EWKB_Z = 0x80000000;
const EWKB_M = 0x40000000;
const EWKB_SRID = 0x20000000;
const MAX_COORDS = 500_000;
const MAX_DEPTH = 16;

export function mergeBbox(
  a: [number, number, number, number] | null,
  b: [number, number, number, number] | null,
): [number, number, number, number] | null {
  if (!a) return b;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

export function bboxFromCoords(coords: Coord[]): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const coord of coords) {
    if (coord.length < 2 || !Number.isFinite(coord[0]) || !Number.isFinite(coord[1])) continue;
    if (coord[0] < minX) minX = coord[0];
    if (coord[1] < minY) minY = coord[1];
    if (coord[0] > maxX) maxX = coord[0];
    if (coord[1] > maxY) maxY = coord[1];
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

class BinaryCursor {
  readonly view: DataView;
  offset = 0;
  coordsRead = 0;

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  has(count: number): boolean {
    return this.offset + count <= this.view.byteLength;
  }

  readUint8(): number | null {
    if (!this.has(1)) return null;
    const value = this.view.getUint8(this.offset);
    this.offset += 1;
    return value;
  }

  readUint32(le: boolean): number | null {
    if (!this.has(4)) return null;
    const value = this.view.getUint32(this.offset, le);
    this.offset += 4;
    return value;
  }

  readFloat64(le: boolean): number | null {
    if (!this.has(8)) return null;
    const value = this.view.getFloat64(this.offset, le);
    this.offset += 8;
    return value;
  }

  readCoord(le: boolean, hasZ: boolean, hasM: boolean): Coord | null {
    this.coordsRead += 1;
    if (this.coordsRead > MAX_COORDS) return null;
    const x = this.readFloat64(le);
    const y = this.readFloat64(le);
    if (x === null || y === null) return null;
    const z = hasZ ? this.readFloat64(le) : null;
    if (hasZ && z === null) return null;
    const m = hasM ? this.readFloat64(le) : null;
    if (hasM && m === null) return null;
    const coord: Coord = [x, y];
    if (z !== null) coord.push(z);
    if (m !== null) coord.push(m);
    return coord;
  }

  readRing(le: boolean, hasZ: boolean, hasM: boolean): Coord[] | null {
    const count = this.readUint32(le);
    if (count === null || this.coordsRead + count > MAX_COORDS) return null;
    const coords: Coord[] = [];
    for (let i = 0; i < count; i++) {
      const coord = this.readCoord(le, hasZ, hasM);
      if (!coord) return null;
      if (Number.isFinite(coord[0]) && Number.isFinite(coord[1])) coords.push(coord);
    }
    return coords;
  }
}

function readWkbHeader(cursor: BinaryCursor): {
  le: boolean;
  baseType: number;
  hasZ: boolean;
  hasM: boolean;
  srid: number | null;
} | null {
  const endian = cursor.readUint8();
  if (endian !== 0 && endian !== 1) return null;
  const le = endian === 1;
  const rawType = cursor.readUint32(le);
  if (rawType === null) return null;
  let hasZ = (rawType & EWKB_Z) !== 0;
  let hasM = (rawType & EWKB_M) !== 0;
  const hasSrid = (rawType & EWKB_SRID) !== 0;
  const masked = rawType & 0x1fffffff;
  let baseType = masked;
  if (masked >= 1001 && masked <= 1007) {
    hasZ = true;
    baseType = masked - 1000;
  } else if (masked >= 2001 && masked <= 2007) {
    hasM = true;
    baseType = masked - 2000;
  } else if (masked >= 3001 && masked <= 3007) {
    hasZ = true;
    hasM = true;
    baseType = masked - 3000;
  }
  if (baseType < 1 || baseType > 7) return null;
  let srid: number | null = null;
  if (hasSrid) {
    const rawSrid = cursor.readUint32(le);
    if (rawSrid === null) return null;
    const signedSrid = rawSrid | 0;
    srid = signedSrid > 0 ? signedSrid : null;
  }
  return { le, baseType, hasZ, hasM, srid };
}

function parseWkbTypedParts(
  cursor: BinaryCursor,
  depth: number,
  srid: number | null,
  le: boolean,
  expectedType: 'Point' | 'LineString' | 'Polygon',
): ParsedGeometry[] | null {
  const count = cursor.readUint32(le);
  if (count === null || count > MAX_COORDS) return null;
  const parts: ParsedGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const child = parseWkbGeometry(cursor, depth + 1, srid);
    if (!child || child.type !== expectedType) return null;
    parts.push(child);
  }
  return parts;
}

function parseWkbGeometry(
  cursor: BinaryCursor,
  depth: number,
  inheritedSrid: number | null,
): ParsedGeometry | null {
  if (depth > MAX_DEPTH) return null;
  const header = readWkbHeader(cursor);
  if (!header) return null;
  const { le, baseType, hasZ, hasM } = header;
  const srid = header.srid ?? inheritedSrid;
  switch (baseType) {
    case 1: {
      const coord = cursor.readCoord(le, hasZ, hasM);
      if (!coord) return null;
      const empty = !Number.isFinite(coord[0]) || !Number.isFinite(coord[1]);
      return {
        type: 'Point',
        srid,
        hasZ,
        hasM,
        empty,
        coordinates: empty ? [] : coord,
        bbox: empty ? null : [coord[0], coord[1], coord[0], coord[1]],
      };
    }
    case 2: {
      const coords = cursor.readRing(le, hasZ, hasM);
      if (!coords) return null;
      return {
        type: 'LineString',
        srid,
        hasZ,
        hasM,
        empty: coords.length === 0,
        coordinates: coords,
        bbox: bboxFromCoords(coords),
      };
    }
    case 3: {
      const ringCount = cursor.readUint32(le);
      if (ringCount === null || ringCount > MAX_COORDS) return null;
      const rings: Coord[][] = [];
      let bbox: [number, number, number, number] | null = null;
      for (let i = 0; i < ringCount; i++) {
        const ring = cursor.readRing(le, hasZ, hasM);
        if (!ring) return null;
        rings.push(ring);
        bbox = mergeBbox(bbox, bboxFromCoords(ring));
      }
      return {
        type: 'Polygon',
        srid,
        hasZ,
        hasM,
        empty: rings.length === 0,
        coordinates: rings,
        bbox,
      };
    }
    case 4: {
      const parts = parseWkbTypedParts(cursor, depth, srid, le, 'Point');
      if (!parts) return null;
      const points: Coord[] = [];
      let bbox: [number, number, number, number] | null = null;
      for (const child of parts) {
        if (child.type === 'Point' && !child.empty) {
          points.push(child.coordinates);
          bbox = mergeBbox(bbox, child.bbox);
        }
      }
      return {
        type: 'MultiPoint',
        srid,
        hasZ,
        hasM,
        empty: points.length === 0,
        coordinates: points,
        bbox,
      };
    }
    case 5: {
      const parts = parseWkbTypedParts(cursor, depth, srid, le, 'LineString');
      if (!parts) return null;
      const lines: Coord[][] = [];
      let bbox: [number, number, number, number] | null = null;
      for (const child of parts) {
        if (child.type === 'LineString' && !child.empty) {
          lines.push(child.coordinates);
          bbox = mergeBbox(bbox, child.bbox);
        }
      }
      return {
        type: 'MultiLineString',
        srid,
        hasZ,
        hasM,
        empty: lines.length === 0,
        coordinates: lines,
        bbox,
      };
    }
    case 6: {
      const parts = parseWkbTypedParts(cursor, depth, srid, le, 'Polygon');
      if (!parts) return null;
      const polygons: Coord[][][] = [];
      let bbox: [number, number, number, number] | null = null;
      for (const child of parts) {
        if (child.type === 'Polygon' && !child.empty) {
          polygons.push(child.coordinates);
          bbox = mergeBbox(bbox, child.bbox);
        }
      }
      return {
        type: 'MultiPolygon',
        srid,
        hasZ,
        hasM,
        empty: polygons.length === 0,
        coordinates: polygons,
        bbox,
      };
    }
    case 7: {
      const count = cursor.readUint32(le);
      if (count === null || count > MAX_COORDS) return null;
      const geometries: ParsedGeometry[] = [];
      let bbox: [number, number, number, number] | null = null;
      for (let i = 0; i < count; i++) {
        const child = parseWkbGeometry(cursor, depth + 1, srid);
        if (!child) return null;
        geometries.push(child);
        bbox = mergeBbox(bbox, child.bbox);
      }
      return {
        type: 'GeometryCollection',
        srid,
        hasZ,
        hasM,
        empty: geometries.length === 0,
        geometries,
        bbox,
      };
    }
    default:
      return null;
  }
}

export function parseEwkbHex(hex: string): ParsedGeometry | null {
  const trimmed = hex.trim();
  if (trimmed.length < 18 || trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(trimmed)) {
    return null;
  }
  const bytes = new Uint8Array(trimmed.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  const cursor = new BinaryCursor(bytes);
  const geometry = parseWkbGeometry(cursor, 0, null);
  if (!geometry || cursor.offset !== bytes.length) return null;
  return geometry;
}

export function looksLikeEwkbHex(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 18 || trimmed.length % 2 !== 0) return false;
  if (!trimmed.startsWith('00') && !trimmed.startsWith('01')) return false;
  if (!/^[0-9a-fA-F]+$/.test(trimmed)) return false;
  return parseEwkbHex(trimmed) !== null;
}

function writeGeometryBytes(geom: ParsedGeometry, out: number[], includeSrid: boolean): void {
  out.push(1);
  const baseCode = {
    Point: 1,
    LineString: 2,
    Polygon: 3,
    MultiPoint: 4,
    MultiLineString: 5,
    MultiPolygon: 6,
    GeometryCollection: 7,
  }[geom.type];
  let typeCode = baseCode;
  if (geom.hasZ) typeCode |= EWKB_Z;
  if (geom.hasM) typeCode |= EWKB_M;
  const srid = includeSrid && geom.srid !== null && geom.srid > 0 ? geom.srid : null;
  if (srid !== null) typeCode |= EWKB_SRID;

  const pushUint32 = (value: number) => {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setUint32(0, value >>> 0, true);
    out.push(...new Uint8Array(buf));
  };
  const pushFloat64 = (value: number) => {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, value, true);
    out.push(...new Uint8Array(buf));
  };
  const pushCoord = (coord: Coord) => {
    pushFloat64(coord[0] ?? Number.NaN);
    pushFloat64(coord[1] ?? Number.NaN);
    if (geom.hasZ) pushFloat64(coord[2] ?? 0);
    if (geom.hasM) pushFloat64(geom.hasZ ? (coord[3] ?? 0) : (coord[2] ?? 0));
  };

  pushUint32(typeCode);
  if (srid !== null) pushUint32(srid);

  switch (geom.type) {
    case 'Point':
      if (geom.empty) {
        pushFloat64(Number.NaN);
        pushFloat64(Number.NaN);
        if (geom.hasZ) pushFloat64(Number.NaN);
        if (geom.hasM) pushFloat64(Number.NaN);
      } else {
        pushCoord(geom.coordinates);
      }
      break;
    case 'LineString':
      pushUint32(geom.coordinates.length);
      for (const coord of geom.coordinates) pushCoord(coord);
      break;
    case 'Polygon':
      pushUint32(geom.coordinates.length);
      for (const ring of geom.coordinates) {
        pushUint32(ring.length);
        for (const coord of ring) pushCoord(coord);
      }
      break;
    case 'MultiPoint':
      pushUint32(geom.coordinates.length);
      for (const coord of geom.coordinates) {
        writeGeometryBytes(
          {
            type: 'Point',
            srid: null,
            hasZ: geom.hasZ,
            hasM: geom.hasM,
            empty: false,
            coordinates: coord,
            bbox: null,
          },
          out,
          false,
        );
      }
      break;
    case 'MultiLineString':
      pushUint32(geom.coordinates.length);
      for (const line of geom.coordinates) {
        writeGeometryBytes(
          {
            type: 'LineString',
            srid: null,
            hasZ: geom.hasZ,
            hasM: geom.hasM,
            empty: line.length === 0,
            coordinates: line,
            bbox: null,
          },
          out,
          false,
        );
      }
      break;
    case 'MultiPolygon':
      pushUint32(geom.coordinates.length);
      for (const polygon of geom.coordinates) {
        writeGeometryBytes(
          {
            type: 'Polygon',
            srid: null,
            hasZ: geom.hasZ,
            hasM: geom.hasM,
            empty: polygon.length === 0,
            coordinates: polygon,
            bbox: null,
          },
          out,
          false,
        );
      }
      break;
    case 'GeometryCollection':
      pushUint32(geom.geometries.length);
      for (const child of geom.geometries) {
        writeGeometryBytes(child, out, false);
      }
      break;
  }
}

export function encodeEwkbHex(geom: ParsedGeometry): string {
  const bytes: number[] = [];
  writeGeometryBytes(geom, bytes, true);
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
