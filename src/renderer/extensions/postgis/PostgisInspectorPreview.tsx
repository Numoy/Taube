import { useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import type { ExtensionInspectorPreviewProps } from '../types';
import { formatPostgisCopy, parsePostgisColumnType, parsePostgisValue } from './codec';
import { resolveMapMode } from './mapProjection';
import { computeGeometryMetrics, formatArea, formatBbox, formatDistance } from './metrics';
import { PostgisMapCanvas } from './PostgisMapCanvas';

type PreviewFormat = 'ewkt' | 'wkt' | 'geojson' | 'ewkb';

export function PostgisInspectorPreview({
  value,
  column,
  gridColumn,
  host,
  onCopy,
}: ExtensionInspectorPreviewProps) {
  const [format, setFormat] = useState<PreviewFormat>('ewkt');
  const parsed = useMemo(() => parsePostgisValue(value), [value]);
  const colInfo = useMemo(
    () => parsePostgisColumnType(gridColumn?.dataType ?? column.dataType),
    [gridColumn?.dataType, column.dataType],
  );
  const fallbackSrid = colInfo?.srid ?? (colInfo?.base === 'geography' ? 4326 : null);
  const formatted = useMemo(
    () => formatPostgisCopy(value, format, fallbackSrid),
    [value, format, fallbackSrid],
  );
  const features = useMemo(
    () =>
      !parsed || parsed.geometry.empty
        ? []
        : [
            {
              rowIndex: 0,
              raw: value,
              geometry: parsed.geometry,
              summary: parsed.geometry.type,
            },
          ],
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
  const bboxText = useMemo(() => (parsed ? formatBbox(parsed.geometry.bbox) : null), [parsed]);

  if (!parsed || !metrics) return null;

  const sridLabel = parsed.geometry.srid ?? fallbackSrid;
  const basemap = host?.preferences.mapBasemap ?? 'offline';

  return (
    <div className="postgis-inspector-preview">
      <div className="postgis-inspector-meta">
        <span className="postgis-inspector-badge">
          {parsed.geometry.type}
          {parsed.geometry.hasZ ? 'Z' : ''}
          {parsed.geometry.hasM ? 'M' : ''}
          {sridLabel ? ` · SRID ${sridLabel}` : ''}
        </span>
        <div className="postgis-format-tabs" role="tablist" aria-label="Geometry representation">
          {(['ewkt', 'wkt', 'geojson', 'ewkb'] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={format === item}
              onClick={() => setFormat(item)}
            >
              {item.toUpperCase()}
            </button>
          ))}
        </div>
        {onCopy && formatted && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Copy as ${format.toUpperCase()}`}
            title={`Copy as ${format.toUpperCase()}`}
            onClick={() => onCopy(formatted)}
          >
            <Copy size={12} />
          </button>
        )}
      </div>
      <div className="postgis-inspector-stats">
        <span>
          {metrics.vertices} {metrics.vertices === 1 ? 'vertex' : 'vertices'}
        </span>
        {metrics.parts > 1 && <span>{metrics.parts} parts</span>}
        {metrics.rings > 1 && <span>{metrics.rings} rings</span>}
        {metrics.length !== null && (
          <span>Length {formatDistance(metrics.length, metrics.unit)}</span>
        )}
        {metrics.area !== null && <span>Area {formatArea(metrics.area, metrics.unit)}</span>}
        {bboxText && <span title="Bounding box">BBox {bboxText}</span>}
      </div>
      {metrics.warnings.map((warning) => (
        <p key={warning} className="postgis-metric-warning">
          {warning}
        </p>
      ))}
      {features.length > 0 && (
        <PostgisMapCanvas
          features={features}
          mode={mode}
          basemap={basemap}
          interactive={false}
          height={132}
        />
      )}
      {formatted ? (
        <textarea
          aria-label={`${column.name} ${format.toUpperCase()} representation`}
          className="postgis-inspector-code"
          readOnly
          value={formatted}
          rows={Math.min(5, Math.max(2, formatted.split('\n').length))}
          spellCheck={false}
        />
      ) : (
        <p className="postgis-metric-warning" role="status">
          GeoJSON requires WGS84 longitude and latitude. Use ST_Transform to convert the geometry to
          SRID 4326.
        </p>
      )}
    </div>
  );
}
