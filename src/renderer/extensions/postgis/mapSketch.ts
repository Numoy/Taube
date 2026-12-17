import type { ParsedGeometry } from './geometryTypes';
import { parseWkt } from './wkt';

export type Vertex = [number, number];
export type Bounds = [number, number, number, number];
export type SketchKind = 'Point' | 'Line' | 'Polygon' | 'Filter box';
export interface Sketch {
  kind: SketchKind;
  points: Vertex[];
}

export function addVertex({ kind, points }: Sketch, next: Vertex): Sketch {
  if (kind === 'Point' || (kind === 'Filter box' && points.length === 2))
    return { kind, points: [next] };
  const last = points.at(-1);
  if (last && last[0] === next[0] && last[1] === next[1]) return { kind, points };
  return { kind, points: [...points, next] };
}

export function boxBounds(points: Vertex[]): Bounds | null {
  if (points.length !== 2) return null;
  const [[x, y], [x2, y2]] = points;
  if (x === x2 || y === y2) return null;
  return [Math.min(x, x2), Math.min(y, y2), Math.max(x, x2), Math.max(y, y2)];
}

export function insideBox(geometry: ParsedGeometry, box: Bounds): boolean {
  const b = geometry.bbox;
  return !!b && b[0] >= box[0] && b[1] >= box[1] && b[2] <= box[2] && b[3] <= box[3];
}

export function sketchGeometry(sketch: Sketch, srid: number | null, preview = false) {
  let { points } = sketch;
  const { kind } = sketch;
  if (!points.length) return null;
  const prefix = srid ? `SRID=${srid};` : '';
  if (kind === 'Filter box') {
    const bounds = boxBounds(points);
    if (bounds) {
      const [x, y, x2, y2] = bounds;
      points = [
        [x, y],
        [x2, y],
        [x2, y2],
        [x, y2],
      ];
    } else if (!preview) return null;
  }
  const coords = points.map(([x, y]) => `${x} ${y}`);
  if (coords.length === 1) {
    return kind === 'Point' || preview ? parseWkt(`${prefix}POINT(${coords[0]})`) : null;
  }
  if (kind === 'Line' || (preview && coords.length < 3)) {
    return parseWkt(`${prefix}LINESTRING(${coords.join(',')})`);
  }
  if (new Set(coords).size < 3) return null;
  if (coords.at(-1) !== coords[0]) coords.push(coords[0]);
  return parseWkt(`${prefix}POLYGON((${coords.join(',')}))`);
}
