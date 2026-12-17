import { bboxFromCoords, mergeBbox } from './ewkb';
import type { Coord, ParsedGeometry } from './geometryTypes';

const MAX_DEPTH = 16;

class WktScanner {
  pos = 0;

  constructor(readonly input: string) {}

  skipWs() {
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos])) {
      this.pos++;
    }
  }

  peek(): string {
    this.skipWs();
    return this.input[this.pos] ?? '';
  }

  expectChar(char: string) {
    this.skipWs();
    if (this.input[this.pos] !== char) {
      throw new Error(`Expected "${char}" at position ${this.pos + 1}.`);
    }
    this.pos++;
  }

  eatChar(char: string): boolean {
    this.skipWs();
    if (this.input[this.pos] === char) {
      this.pos++;
      return true;
    }
    return false;
  }

  readWord(): string {
    this.skipWs();
    const start = this.pos;
    while (this.pos < this.input.length && /[A-Za-z_]/.test(this.input[this.pos])) {
      this.pos++;
    }
    if (this.pos === start) {
      throw new Error(`Expected geometry keyword at position ${this.pos + 1}.`);
    }
    return this.input.slice(start, this.pos).toUpperCase();
  }

  tryWord(expected?: string): string | null {
    const saved = this.pos;
    this.skipWs();
    const start = this.pos;
    while (this.pos < this.input.length && /[A-Za-z_]/.test(this.input[this.pos])) {
      this.pos++;
    }
    if (this.pos === start) {
      this.pos = saved;
      return null;
    }
    const word = this.input.slice(start, this.pos).toUpperCase();
    if (expected && word !== expected) {
      this.pos = saved;
      return null;
    }
    return word;
  }

  readNumber(): number {
    this.skipWs();
    const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(this.input.slice(this.pos));
    if (!match) {
      throw new Error(`Expected coordinate number at position ${this.pos + 1}.`);
    }
    const value = Number(match[0]);
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid coordinate number "${match[0]}".`);
    }
    this.pos += match[0].length;
    return value;
  }

  readCoord(hasZ: boolean, hasM: boolean): Coord {
    const x = this.readNumber();
    const y = this.readNumber();
    const coord: Coord = [x, y];
    if (hasZ) coord.push(this.readNumber());
    if (hasM) coord.push(this.readNumber());
    if (!hasZ && !hasM) {
      this.skipWs();
      if (/^[-+.\d]/.test(this.input[this.pos] ?? '')) {
        coord.push(this.readNumber());
        this.skipWs();
        if (/^[-+.\d]/.test(this.input[this.pos] ?? '')) {
          coord.push(this.readNumber());
        }
      }
    }
    return coord;
  }

  readCoordList(hasZ: boolean, hasM: boolean): Coord[] {
    this.expectChar('(');
    const coords: Coord[] = [];
    do {
      coords.push(this.readCoord(hasZ, hasM));
    } while (this.eatChar(','));
    this.expectChar(')');
    return coords;
  }

  readNestedLists(hasZ: boolean, hasM: boolean): Coord[][] {
    this.expectChar('(');
    const lists: Coord[][] = [];
    do {
      lists.push(this.readCoordList(hasZ, hasM));
    } while (this.eatChar(','));
    this.expectChar(')');
    return lists;
  }
}

function parseWktGeometry(scanner: WktScanner, depth: number, srid: number | null): ParsedGeometry {
  if (depth > MAX_DEPTH) {
    throw new Error('GeometryCollection nesting exceeds the maximum depth.');
  }
  const kind = scanner.readWord();
  let hasZ = false;
  let hasM = false;
  const saved = scanner.pos;
  const modifier = scanner.tryWord();
  if (modifier === 'Z') hasZ = true;
  else if (modifier === 'M') hasM = true;
  else if (modifier === 'ZM') {
    hasZ = true;
    hasM = true;
  } else {
    scanner.pos = saved;
  }

  const isEmpty = scanner.tryWord('EMPTY') === 'EMPTY';

  switch (kind) {
    case 'POINT': {
      if (isEmpty) {
        return {
          type: 'Point',
          srid,
          hasZ,
          hasM,
          empty: true,
          coordinates: [],
          bbox: null,
        };
      }
      scanner.expectChar('(');
      const coord = scanner.readCoord(hasZ, hasM);
      scanner.expectChar(')');
      return {
        type: 'Point',
        srid,
        hasZ: hasZ || (!hasM && coord.length >= 3),
        hasM: hasM || coord.length >= 4,
        empty: false,
        coordinates: coord,
        bbox: [coord[0], coord[1], coord[0], coord[1]],
      };
    }
    case 'LINESTRING': {
      if (isEmpty) {
        return {
          type: 'LineString',
          srid,
          hasZ,
          hasM,
          empty: true,
          coordinates: [],
          bbox: null,
        };
      }
      const coords = scanner.readCoordList(hasZ, hasM);
      if (coords.length < 2) {
        throw new Error('A LineString requires at least 2 points.');
      }
      return {
        type: 'LineString',
        srid,
        hasZ: hasZ || (!hasM && coords.some((c) => c.length >= 3)),
        hasM: hasM || coords.some((c) => c.length >= 4),
        empty: false,
        coordinates: coords,
        bbox: bboxFromCoords(coords),
      };
    }
    case 'POLYGON': {
      if (isEmpty) {
        return {
          type: 'Polygon',
          srid,
          hasZ,
          hasM,
          empty: true,
          coordinates: [],
          bbox: null,
        };
      }
      const rings = scanner.readNestedLists(hasZ, hasM);
      for (const ring of rings) {
        if (ring.length < 4) throw new Error('Each Polygon ring requires at least 4 coordinates.');
      }
      let bbox: [number, number, number, number] | null = null;
      for (const ring of rings) bbox = mergeBbox(bbox, bboxFromCoords(ring));
      return {
        type: 'Polygon',
        srid,
        hasZ: hasZ || (!hasM && rings.some((r) => r.some((c) => c.length >= 3))),
        hasM: hasM || rings.some((r) => r.some((c) => c.length >= 4)),
        empty: false,
        coordinates: rings,
        bbox,
      };
    }
    case 'MULTIPOINT': {
      if (isEmpty) {
        return {
          type: 'MultiPoint',
          srid,
          hasZ,
          hasM,
          empty: true,
          coordinates: [],
          bbox: null,
        };
      }
      scanner.expectChar('(');
      const points: Coord[] = [];
      do {
        if (scanner.eatChar('(')) {
          points.push(scanner.readCoord(hasZ, hasM));
          scanner.expectChar(')');
        } else {
          points.push(scanner.readCoord(hasZ, hasM));
        }
      } while (scanner.eatChar(','));
      scanner.expectChar(')');
      return {
        type: 'MultiPoint',
        srid,
        hasZ: hasZ || (!hasM && points.some((c) => c.length >= 3)),
        hasM: hasM || points.some((c) => c.length >= 4),
        empty: false,
        coordinates: points,
        bbox: bboxFromCoords(points),
      };
    }
    case 'MULTILINESTRING': {
      if (isEmpty) {
        return {
          type: 'MultiLineString',
          srid,
          hasZ,
          hasM,
          empty: true,
          coordinates: [],
          bbox: null,
        };
      }
      const lines = scanner.readNestedLists(hasZ, hasM);
      let bbox: [number, number, number, number] | null = null;
      for (const line of lines) bbox = mergeBbox(bbox, bboxFromCoords(line));
      return {
        type: 'MultiLineString',
        srid,
        hasZ: hasZ || (!hasM && lines.some((l) => l.some((c) => c.length >= 3))),
        hasM: hasM || lines.some((l) => l.some((c) => c.length >= 4)),
        empty: false,
        coordinates: lines,
        bbox,
      };
    }
    case 'MULTIPOLYGON': {
      if (isEmpty) {
        return {
          type: 'MultiPolygon',
          srid,
          hasZ,
          hasM,
          empty: true,
          coordinates: [],
          bbox: null,
        };
      }
      scanner.expectChar('(');
      const polygons: Coord[][][] = [];
      let bbox: [number, number, number, number] | null = null;
      do {
        const rings = scanner.readNestedLists(hasZ, hasM);
        polygons.push(rings);
        for (const ring of rings) bbox = mergeBbox(bbox, bboxFromCoords(ring));
      } while (scanner.eatChar(','));
      scanner.expectChar(')');
      return {
        type: 'MultiPolygon',
        srid,
        hasZ: hasZ || (!hasM && polygons.some((p) => p.some((r) => r.some((c) => c.length >= 3)))),
        hasM: hasM || polygons.some((p) => p.some((r) => r.some((c) => c.length >= 4))),
        empty: false,
        coordinates: polygons,
        bbox,
      };
    }
    case 'GEOMETRYCOLLECTION': {
      if (isEmpty) {
        return {
          type: 'GeometryCollection',
          srid,
          hasZ,
          hasM,
          empty: true,
          geometries: [],
          bbox: null,
        };
      }
      scanner.expectChar('(');
      const geometries: ParsedGeometry[] = [];
      let bbox: [number, number, number, number] | null = null;
      do {
        const child = parseWktGeometry(scanner, depth + 1, srid);
        geometries.push(child);
        bbox = mergeBbox(bbox, child.bbox);
      } while (scanner.eatChar(','));
      scanner.expectChar(')');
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
      throw new Error(`Unsupported WKT geometry type "${kind}".`);
  }
}

export function parseWkt(input: string): ParsedGeometry {
  let body = input.trim();
  if (!body) {
    throw new Error('Enter a WKT, EWKT, GeoJSON, or EWKB geometry.');
  }
  let srid: number | null = null;
  const sridMatch = /^SRID\s*=\s*(-?\d+)\s*;/i.exec(body);
  if (sridMatch) {
    const parsed = Number(sridMatch[1]);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new Error('Invalid SRID prefix.');
    }
    srid = parsed > 0 ? parsed : null;
    body = body.slice(sridMatch[0].length).trim();
  }
  const scanner = new WktScanner(body);
  const geometry = parseWktGeometry(scanner, 0, srid);
  scanner.skipWs();
  if (scanner.pos !== body.length) {
    throw new Error(`Unexpected trailing text at position ${scanner.pos + 1}.`);
  }
  return geometry;
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(8)));
}

function formatCoord(coord: Coord): string {
  return coord.map(formatNumber).join(' ');
}

function formatDimensionSuffix(geom: ParsedGeometry): string {
  if (geom.hasZ && geom.hasM) return ' ZM';
  if (geom.hasZ) return ' Z';
  if (geom.hasM) return ' M';
  return '';
}

function formatWktBody(geom: ParsedGeometry): string {
  const dim = formatDimensionSuffix(geom);
  switch (geom.type) {
    case 'Point':
      return geom.empty ? `POINT${dim} EMPTY` : `POINT${dim}(${formatCoord(geom.coordinates)})`;
    case 'LineString':
      return geom.empty
        ? `LINESTRING${dim} EMPTY`
        : `LINESTRING${dim}(${geom.coordinates.map(formatCoord).join(', ')})`;
    case 'Polygon':
      return geom.empty
        ? `POLYGON${dim} EMPTY`
        : `POLYGON${dim}(${geom.coordinates.map((r) => `(${r.map(formatCoord).join(', ')})`).join(', ')})`;
    case 'MultiPoint':
      return geom.empty
        ? `MULTIPOINT${dim} EMPTY`
        : `MULTIPOINT${dim}(${geom.coordinates.map((c) => `(${formatCoord(c)})`).join(', ')})`;
    case 'MultiLineString':
      return geom.empty
        ? `MULTILINESTRING${dim} EMPTY`
        : `MULTILINESTRING${dim}(${geom.coordinates.map((l) => `(${l.map(formatCoord).join(', ')})`).join(', ')})`;
    case 'MultiPolygon':
      return geom.empty
        ? `MULTIPOLYGON${dim} EMPTY`
        : `MULTIPOLYGON${dim}(${geom.coordinates.map((p) => `(${p.map((r) => `(${r.map(formatCoord).join(', ')})`).join(', ')})`).join(', ')})`;
    case 'GeometryCollection':
      return geom.empty
        ? `GEOMETRYCOLLECTION${dim} EMPTY`
        : `GEOMETRYCOLLECTION${dim}(${geom.geometries.map(formatWktBody).join(', ')})`;
  }
}

export function formatWkt(geom: ParsedGeometry, options: { includeSrid?: boolean } = {}): string {
  const body = formatWktBody(geom);
  if (options.includeSrid && geom.srid !== null && geom.srid > 0) {
    return `SRID=${geom.srid};${body}`;
  }
  return body;
}

function pointCount(geom: ParsedGeometry): number {
  switch (geom.type) {
    case 'Point':
      return geom.empty ? 0 : 1;
    case 'LineString':
    case 'MultiPoint':
      return geom.coordinates.length;
    case 'Polygon':
    case 'MultiLineString':
      return geom.coordinates.reduce((sum, part) => sum + part.length, 0);
    case 'MultiPolygon':
      return geom.coordinates.reduce(
        (sum, poly) => sum + poly.reduce((inner, ring) => inner + ring.length, 0),
        0,
      );
    case 'GeometryCollection':
      return geom.geometries.reduce((sum, child) => sum + pointCount(child), 0);
  }
}

export function formatGeometrySummary(geom: ParsedGeometry): string {
  const sridSuffix = geom.srid !== null && geom.srid > 0 ? ` · SRID ${geom.srid}` : '';
  if (geom.empty) {
    return `${geom.type.toUpperCase()} EMPTY${sridSuffix}`;
  }
  if (geom.type === 'Point') {
    return `POINT(${formatCoord(geom.coordinates)})${sridSuffix}`;
  }
  if (geom.type === 'GeometryCollection') {
    return `GEOMETRYCOLLECTION (${geom.geometries.length} items)${sridSuffix}`;
  }
  const count = pointCount(geom);
  return `${geom.type.toUpperCase()} (${count} pts)${sridSuffix}`;
}
