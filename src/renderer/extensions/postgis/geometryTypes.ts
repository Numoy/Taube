export type PostgisBaseType = 'geometry' | 'geography';

export type PostgisGeometryType =
  | 'Point'
  | 'LineString'
  | 'Polygon'
  | 'MultiPoint'
  | 'MultiLineString'
  | 'MultiPolygon'
  | 'GeometryCollection';

export type Coord = number[];

export interface PostgisColumnTypeInfo {
  base: PostgisBaseType;
  subtype: string | null;
  srid: number | null;
}

export type ParsedGeometry =
  | {
      type: 'Point';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      coordinates: Coord;
      bbox: [number, number, number, number] | null;
    }
  | {
      type: 'LineString';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      coordinates: Coord[];
      bbox: [number, number, number, number] | null;
    }
  | {
      type: 'Polygon';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      coordinates: Coord[][];
      bbox: [number, number, number, number] | null;
    }
  | {
      type: 'MultiPoint';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      coordinates: Coord[];
      bbox: [number, number, number, number] | null;
    }
  | {
      type: 'MultiLineString';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      coordinates: Coord[][];
      bbox: [number, number, number, number] | null;
    }
  | {
      type: 'MultiPolygon';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      coordinates: Coord[][][];
      bbox: [number, number, number, number] | null;
    }
  | {
      type: 'GeometryCollection';
      srid: number | null;
      hasZ: boolean;
      hasM: boolean;
      empty: boolean;
      geometries: ParsedGeometry[];
      bbox: [number, number, number, number] | null;
    };

export type GeoJsonGeometry =
  | { type: 'Point'; coordinates: Coord }
  | { type: 'LineString'; coordinates: Coord[] }
  | { type: 'Polygon'; coordinates: Coord[][] }
  | { type: 'MultiPoint'; coordinates: Coord[] }
  | { type: 'MultiLineString'; coordinates: Coord[][] }
  | { type: 'MultiPolygon'; coordinates: Coord[][][] }
  | { type: 'GeometryCollection'; geometries: GeoJsonGeometry[] };
