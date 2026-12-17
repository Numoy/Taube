import type { GridColumn } from '../../../shared/types';
import { encodeEwkbHex, looksLikeEwkbHex, parseEwkbHex } from './ewkb';
import { geometryToGeoJson, parseGeoJsonInput, supportsGeoJson } from './geojson';
import type { ParsedGeometry, PostgisColumnTypeInfo } from './geometryTypes';
import { formatWkt, parseWkt } from './wkt';

export function parsePostgisColumnType(dataType?: string): PostgisColumnTypeInfo | null {
  if (!dataType) return null;
  const trimmed = dataType.trim();
  const match =
    /^(?:(?:"[^"]+"|[a-z_][a-z0-9_$]*)\.)?(geometry|geography)(?:\(\s*([^,)]+?)\s*(?:,\s*(\d+)\s*)?\))?$/i.exec(
      trimmed,
    );
  if (!match) return null;
  const base = match[1].toLowerCase() as 'geometry' | 'geography';
  const subtype = match[2]?.trim() || null;
  const srid = match[3] ? Number(match[3]) : null;
  return {
    base,
    subtype,
    srid: srid !== null && Number.isFinite(srid) && srid > 0 ? srid : null,
  };
}

export function parsePostgisValue(
  raw: string,
): { geometry: ParsedGeometry; sourceFormat: 'ewkb' | 'ewkt' | 'wkt' | 'geojson' } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (looksLikeEwkbHex(trimmed)) {
    const geometry = parseEwkbHex(trimmed);
    if (geometry) return { geometry, sourceFormat: 'ewkb' };
  }
  if (trimmed.startsWith('{')) {
    try {
      return { geometry: parseGeoJsonInput(trimmed), sourceFormat: 'geojson' };
    } catch {
      return null;
    }
  }
  try {
    const geometry = parseWkt(trimmed);
    return {
      geometry,
      sourceFormat: /^SRID\s*=/i.test(trimmed) ? 'ewkt' : 'wkt',
    };
  } catch {
    return null;
  }
}

function normalizeDeclaredSubtype(subtype: string): {
  type: string;
  requireZ: boolean;
  requireM: boolean;
} {
  const upper = subtype.trim().toUpperCase();
  if (upper === 'GEOMETRY' || upper === 'GEOGRAPHY') {
    return { type: upper, requireZ: false, requireM: false };
  }
  if (upper.endsWith('ZM')) {
    return { type: upper.slice(0, -2), requireZ: true, requireM: true };
  }
  if (upper.endsWith('Z')) {
    return { type: upper.slice(0, -1), requireZ: true, requireM: false };
  }
  if (upper.endsWith('M')) {
    return { type: upper.slice(0, -1), requireZ: false, requireM: true };
  }
  return { type: upper, requireZ: false, requireM: false };
}

export function validatePostgisValue(raw: string, column: GridColumn): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Enter a WKT, EWKT, GeoJSON, or EWKB geometry.';
  }
  let geometry: ParsedGeometry;
  if (looksLikeEwkbHex(trimmed)) {
    const parsed = parseEwkbHex(trimmed);
    if (!parsed) return 'Invalid EWKB hex geometry.';
    geometry = parsed;
  } else if (trimmed.startsWith('{')) {
    try {
      geometry = parseGeoJsonInput(trimmed);
    } catch (error) {
      return error instanceof Error ? error.message : 'Invalid GeoJSON geometry.';
    }
  } else {
    try {
      geometry = parseWkt(trimmed);
    } catch (error) {
      return error instanceof Error ? error.message : 'Invalid WKT/EWKT geometry.';
    }
  }

  const colType = parsePostgisColumnType(column.dataType);
  if (trimmed.startsWith('{') && colType?.srid && colType.srid !== 4326) {
    return (
      'GeoJSON uses WGS84. Transform the geometry to SRID ' +
      colType.srid +
      ' before editing this column.'
    );
  }
  if (colType?.subtype) {
    const expected = normalizeDeclaredSubtype(colType.subtype);
    if (expected.type !== 'GEOMETRY' && expected.type !== 'GEOGRAPHY') {
      if (geometry.type.toUpperCase() !== expected.type) {
        return `This column expects ${colType.subtype}, not ${geometry.type}.`;
      }
      if (expected.requireZ && !geometry.hasZ) {
        return `This column requires Z coordinates (${colType.subtype}).`;
      }
      if (expected.requireM && !geometry.hasM) {
        return `This column requires M coordinates (${colType.subtype}).`;
      }
    }
  }
  return null;
}

export function normalizePostgisInput(raw: string, column: GridColumn): string {
  const trimmed = raw.trim();
  const colType = parsePostgisColumnType(column.dataType);
  const columnSrid = colType?.srid ?? (colType?.base === 'geography' ? 4326 : null);

  if (looksLikeEwkbHex(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('{')) {
    try {
      const geometry = parseGeoJsonInput(trimmed);
      if (columnSrid && columnSrid !== 4326) return raw;
      return formatWkt(geometry, { includeSrid: true });
    } catch {
      return raw;
    }
  }
  try {
    const geometry = parseWkt(trimmed);
    if (geometry.srid === null && columnSrid !== null) {
      return formatWkt({ ...geometry, srid: columnSrid }, { includeSrid: true });
    }
    return trimmed;
  } catch {
    return raw;
  }
}

export function formatPostgisCopy(
  raw: string,
  format: 'wkt' | 'ewkt' | 'geojson' | 'ewkb',
  fallbackSrid?: number | null,
): string | null {
  const parsed = parsePostgisValue(raw);
  if (!parsed) return null;
  const { geometry } = parsed;
  switch (format) {
    case 'wkt':
      return formatWkt(geometry, { includeSrid: false });
    case 'ewkt':
      return formatWkt(geometry, { includeSrid: true });
    case 'geojson': {
      if (!supportsGeoJson(geometry, fallbackSrid)) return null;
      const geojson = geometryToGeoJson(geometry);
      return geojson ? JSON.stringify(geojson, null, 2) : null;
    }
    case 'ewkb':
      return parsed.sourceFormat === 'ewkb' ? raw.trim() : encodeEwkbHex(geometry);
  }
}
