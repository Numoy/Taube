import type { ExtensionHostContext } from '../types';
import { parsePostgisValue } from './codec';
import { supportsGeoJson } from './geojson';
import { encodeEwkbHex } from './ewkb';
import type { PostgisColumnTypeInfo } from './geometryTypes';
import type { MapFeature } from './mapProjection';
import { formatGeometrySummary } from './wkt';

export interface MapLayer {
  index: number;
  name: string;
  info: PostgisColumnTypeInfo | null;
}

export interface LayerFeature extends MapFeature {
  layerIndex: number;
}

export function readLayers(rows: unknown[][], layers: MapLayer[], labelIndex: number | null) {
  const features: LayerFeature[] = [];
  let empty = 0;
  let invalid = 0;
  const srids = new Set<number | null>();
  for (const { index, info, name } of layers) {
    rows.forEach((row, rowIndex) => {
      const value = row[index];
      if (value == null || value === '') {
        empty++;
        return;
      }
      const parsed = typeof value === 'string' ? parsePostgisValue(value) : null;
      if (!parsed) {
        invalid++;
        return;
      }
      const { geometry, sourceFormat } = parsed;
      if (geometry.empty) {
        empty++;
        return;
      }
      let raw = String(value).trim();
      const inferred = !geometry.srid;
      if (inferred) {
        geometry.srid = info?.srid ?? (info?.base === 'geography' ? 4326 : null);
      }
      if (geometry.srid && (inferred || sourceFormat === 'geojson')) raw = encodeEwkbHex(geometry);
      srids.add(geometry.srid);
      const text =
        labelIndex === null
          ? ''
          : String(row[labelIndex] ?? '')
              .trim()
              .slice(0, 48);
      const label = [layers.length > 1 ? name : '', text].filter(Boolean).join(' · ');
      features.push({
        rowIndex,
        layerIndex: index,
        raw,
        geometry,
        summary: formatGeometrySummary(geometry),
        label,
      });
    });
  }
  return { features, empty, invalid, srids };
}

export type Reprojection = Map<string, Pick<MapFeature, 'raw' | 'geometry' | 'summary'>>;

export async function reprojectLayers(
  features: LayerFeature[],
  transform: NonNullable<ExtensionHostContext['transformGeometries']>,
  signal: AbortSignal,
): Promise<Reprojection> {
  const inputs = new Set(features.map((feature) => feature.raw));
  const result: Reprojection = new Map();
  const limit = 2 * 1024 * 1024;
  const encoder = new TextEncoder();
  const batch: string[] = [];
  let bytes = 0;
  async function flush() {
    signal.throwIfAborted();
    const converted = await transform([...batch], 4326);
    signal.throwIfAborted();
    if (converted?.length !== batch.length) {
      throw new Error(
        'PostGIS returned an incomplete batch. The original coordinates are unchanged.',
      );
    }
    for (const [index, raw] of converted.entries()) {
      const geometry = raw && parsePostgisValue(raw)?.geometry;
      if (!raw || !geometry || !supportsGeoJson(geometry)) {
        throw new Error(
          'Some geometries could not be reprojected to WGS84. The original coordinates are unchanged.',
        );
      }
      result.set(batch[index], { raw, geometry, summary: formatGeometrySummary(geometry) });
    }
    batch.length = 0;
    bytes = 0;
  }
  for (const raw of inputs) {
    const size = encoder.encode(raw).byteLength;
    if (size > limit) throw new Error('A geometry exceeds the 2 MiB limit for reprojection.');
    if (batch.length === 500 || bytes + size > limit) await flush();
    batch.push(raw);
    bytes += size;
  }
  if (batch.length) await flush();
  return result;
}

export function projectedFeatures(features: LayerFeature[], mapping: Reprojection | null) {
  if (!mapping || !features.every((f) => mapping.has(f.raw))) return null;
  return features.map((f) => ({ ...f, ...mapping.get(f.raw) }));
}

const palette = [
  '#0891b2',
  '#db5c45',
  '#8b5cf6',
  '#16a34a',
  '#db2777',
  '#b08a13',
  '#4774ce',
  '#757f89',
];

export interface LegendEntry {
  label: string;
  color: string;
  count: number;
}

export function colorLayers(
  features: LayerFeature[],
  rows: unknown[][],
  layers: MapLayer[],
  colorColumn: number | null,
) {
  const legend: LegendEntry[] = [];
  const colors = new Map<unknown, LegendEntry>();
  const other = { label: 'Other values', color: palette.at(-1)!, count: 0 };
  if (colorColumn === null) {
    layers.forEach(({ index, name }, position) => {
      const entry = { label: name, color: palette[position % palette.length], count: 0 };
      colors.set(index, entry);
      legend.push(entry);
    });
  }
  const styled = features.map((feature) => {
    const key = colorColumn === null ? feature.layerIndex : rows[feature.rowIndex][colorColumn];
    let entry = colors.get(key);
    if (!entry) {
      if (colors.size < palette.length - 1) {
        entry = {
          label: key == null ? 'NULL' : String(key).slice(0, 64) || '(empty)',
          color: palette[colors.size],
          count: 0,
        };
        colors.set(key, entry);
        legend.push(entry);
      } else {
        entry = other;
      }
    }
    entry.count++;
    return { ...feature, color: entry.color };
  });
  if (other.count) legend.push(other);
  return { styled, legend };
}
