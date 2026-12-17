import { useMemo, useState } from 'react';
import { Crosshair } from 'lucide-react';
import type { ExtensionCellEditorProps } from '../types';
import { formatPostgisCopy, parsePostgisColumnType, parsePostgisValue } from './codec';
import { supportsGeoJson } from './geojson';
import { resolveMapMode, type MapFeature } from './mapProjection';
import { computeGeometryMetrics, formatArea, formatDistance } from './metrics';
import { PostgisMapCanvas } from './PostgisMapCanvas';
import './postgis-map.css';

type EditFormat = 'ewkt' | 'wkt' | 'geojson' | 'ewkb';

export function PostgisCellEditor({ column, value, host, onChange }: ExtensionCellEditorProps) {
  const [format, setFormat] = useState<EditFormat>('ewkt');
  const colInfo = useMemo(() => parsePostgisColumnType(column.dataType), [column.dataType]);
  const parsed = useMemo(() => parsePostgisValue(value), [value]);
  const isPointTarget =
    parsed?.geometry.type === 'Point' ||
    (!value.trim() && colInfo?.subtype?.toUpperCase() === 'POINT');
  const [pickPointMode, setPickPointMode] = useState<boolean>(isPointTarget);
  const features = useMemo<MapFeature[]>(
    () =>
      parsed && !parsed.geometry.empty
        ? [
            {
              rowIndex: 0,
              raw: value,
              geometry: parsed.geometry,
              summary: parsed.geometry.type,
            },
          ]
        : [],
    [parsed, value],
  );
  const mode = useMemo(
    () => resolveMapMode(features, colInfo?.base, colInfo?.srid),
    [features, colInfo?.base, colInfo?.srid],
  );
  const metrics = useMemo(
    () => (parsed ? computeGeometryMetrics(parsed.geometry, mode) : null),
    [parsed, mode],
  );
  const basemap = host?.preferences.mapBasemap ?? 'offline';

  const fallbackSrid = colInfo?.srid ?? (colInfo?.base === 'geography' ? 4326 : null);
  const canUseGeoJson =
    (!fallbackSrid || fallbackSrid === 4326) &&
    (!parsed || supportsGeoJson(parsed.geometry, fallbackSrid));
  function switchFormat(next: EditFormat) {
    const converted = formatPostgisCopy(value, next, fallbackSrid);
    if (converted) onChange(converted);
    setFormat(next);
  }

  function formatGeoJson() {
    const rawJson = formatPostgisCopy(value, 'geojson') ?? value;
    try {
      const pretty = JSON.stringify(JSON.parse(rawJson), null, 2);
      onChange(pretty);
      setFormat('geojson');
    } catch {
      const converted = formatPostgisCopy(value, 'geojson');
      if (converted) {
        onChange(converted);
        setFormat('geojson');
      }
    }
  }

  function pickCoordinate([x, y]: [number, number]) {
    const decimals = mode === 'geographic' ? 6 : 3;
    const rx = Number(x.toFixed(decimals));
    const ry = Number(y.toFixed(decimals));
    const srid = parsed?.geometry.srid ?? fallbackSrid ?? (format === 'geojson' ? 4326 : null);
    const ewkt = `${srid ? `SRID=${srid};` : ''}POINT(${rx} ${ry})`;
    const formatted = formatPostgisCopy(ewkt, format) ?? ewkt;
    onChange(formatted);
  }

  return (
    <div className="postgis-cell-editor">
      <div className="postgis-cell-editor-toolbar">
        <div className="postgis-format-tabs" role="tablist" aria-label="Geometry edit format">
          {(['ewkt', 'wkt', 'geojson', 'ewkb'] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={format === item}
              disabled={item === 'geojson' && !canUseGeoJson}
              title={
                item === 'geojson' && !canUseGeoJson
                  ? 'GeoJSON requires WGS84 (SRID 4326).'
                  : undefined
              }
              onClick={() => switchFormat(item)}
            >
              {item.toUpperCase()}
            </button>
          ))}
        </div>
        {format === 'geojson' && (
          <button type="button" className="subtle-button" onClick={formatGeoJson}>
            Format GeoJSON
          </button>
        )}
        {isPointTarget && (
          <button
            type="button"
            className="subtle-button postgis-pick-toggle"
            aria-pressed={pickPointMode}
            onClick={() => setPickPointMode((current) => !current)}
          >
            <Crosshair size={12} />
            Pick point on map
          </button>
        )}
      </div>
      <label>
        Geometry (EWKT, WKT, GeoJSON, or EWKB)
        <textarea
          aria-label={`Edit ${column.name}`}
          rows={5}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
        />
      </label>
      {metrics && (
        <div className="postgis-editor-metrics">
          <span>
            {parsed?.geometry.type} · {metrics.vertices}{' '}
            {metrics.vertices === 1 ? 'vertex' : 'vertices'}
            {metrics.parts > 1 ? ` · ${metrics.parts} parts` : ''}
            {metrics.length !== null
              ? ` · Length ${formatDistance(metrics.length, metrics.unit)}`
              : ''}
            {metrics.area !== null ? ` · Area ${formatArea(metrics.area, metrics.unit)}` : ''}
          </span>
          {metrics.warnings.map((warning) => (
            <span key={warning} className="postgis-metric-warning">
              {warning}
            </span>
          ))}
        </div>
      )}
      {(features.length > 0 || (isPointTarget && pickPointMode)) && (
        <div className="postgis-cell-editor-map">
          <PostgisMapCanvas
            features={features}
            mode={mode}
            basemap={basemap}
            interactive={pickPointMode}
            autoFit={!pickPointMode}
            height={148}
            onPickCoordinate={pickPointMode ? pickCoordinate : undefined}
          />
          {pickPointMode && (
            <span className="postgis-cell-editor-hint">
              Click the map canvas to set point coordinates.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
