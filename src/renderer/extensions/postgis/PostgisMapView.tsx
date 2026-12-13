import { useMemo, useState } from 'react';
import {
  Crosshair,
  Globe,
  LocateFixed,
  Map as MapIcon,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Preferences } from '../../components/preferences';
import type { ExtensionResultViewProps } from '../types';
import { formatPostgisCopy, parsePostgisColumnType, parsePostgisValue } from './codec';
import { resolveMapMode, type MapFeature } from './mapProjection';
import { computeGeometryMetrics, formatArea, formatDistance } from './metrics';
import { PostgisGlobeCanvas } from './PostgisGlobeCanvas';
import { PostgisMapCanvas } from './PostgisMapCanvas';
import { formatGeometrySummary } from './wkt';
import './postgis-map.css';

function detectLabelColumnIndex(
  statement: ExtensionResultViewProps['statement'],
  spatialIndices: Set<number>,
): number | null {
  const tiers = [/^(name|title|label|city|place|country|region|slug|code)$/i, /^id$/i];
  for (const pattern of tiers) {
    const index = statement.columns.findIndex(
      (column, colIndex) => !spatialIndices.has(colIndex) && pattern.test(column.name.trim()),
    );
    if (index >= 0) return index;
  }
  const fallback = statement.columns.findIndex((_, index) => !spatialIndices.has(index));
  return fallback >= 0 ? fallback : null;
}

export function PostgisMapView({
  statement,
  rows,
  selectedRowIndex,
  host,
  onSelectRow,
  onInspectRow,
  onCopyText,
}: ExtensionResultViewProps) {
  const mapBasemap = host?.preferences.mapBasemap ?? 'offline';
  const [projection, setProjection] = useState<'map' | 'globe'>(
    () => host?.preferences.mapProjection ?? 'map',
  );
  const onChangeMapBasemap = (basemap: Preferences['mapBasemap']) =>
    host?.updatePreferences?.({ mapBasemap: basemap });
  const onTransformGeometries = host?.transformGeometries;

  const spatialColumns = useMemo(
    () =>
      statement.columns
        .map((column, index) => ({
          index,
          name: column.name,
          type: column.dataType ?? statement.edit?.columns[index]?.dataType,
          info: parsePostgisColumnType(column.dataType ?? statement.edit?.columns[index]?.dataType),
        }))
        .filter((col) => {
          if (col.info) return true;
          return rows.some(
            (row) =>
              typeof row[col.index] === 'string' &&
              parsePostgisValue(row[col.index] as string) !== null,
          );
        }),
    [statement.columns, statement.edit?.columns, rows],
  );

  const labelColumnIndex = useMemo(
    () => detectLabelColumnIndex(statement, new Set(spatialColumns.map((col) => col.index))),
    [statement, spatialColumns],
  );

  const [selectedColumnIndex, setSelectedColumnIndex] = useState<number>(
    () => spatialColumns[0]?.index ?? 0,
  );
  const activeColumnIndex = spatialColumns.some((c) => c.index === selectedColumnIndex)
    ? selectedColumnIndex
    : (spatialColumns[0]?.index ?? 0);
  const activeColumn = spatialColumns.find((c) => c.index === activeColumnIndex);

  const [fitTrigger, setFitTrigger] = useState(0);
  const [focusRowTrigger, setFocusRowTrigger] = useState<{ rowIndex: number; id: number } | null>(
    null,
  );
  const [zoomDelta, setZoomDelta] = useState<{ id: number; factor: number } | null>(null);
  const [reprojectedRows, setReprojectedRows] = useState<Map<string, string> | null>(null);
  const [reprojectBusy, setReprojectBusy] = useState(false);
  const [reprojectError, setReprojectError] = useState('');

  const { features, skippedCount, rawGeometries } = useMemo(() => {
    const parsed: MapFeature[] = [];
    let skipped = 0;
    const rawList: string[] = [];
    rows.forEach((row, rowIndex) => {
      const cell = row[activeColumnIndex];
      if (typeof cell !== 'string' || !cell.trim()) {
        skipped++;
        return;
      }
      const sourceRaw = reprojectedRows?.get(cell) ?? cell;
      const decoded = parsePostgisValue(sourceRaw);
      if (!decoded || decoded.geometry.empty) {
        skipped++;
        return;
      }
      const labelCell = labelColumnIndex !== null ? row[labelColumnIndex] : null;
      const label =
        labelCell !== null && labelCell !== undefined && String(labelCell).trim()
          ? String(labelCell).trim().slice(0, 48)
          : undefined;
      rawList.push(cell);
      parsed.push({
        rowIndex,
        raw: sourceRaw,
        geometry: decoded.geometry,
        summary: formatGeometrySummary(decoded.geometry),
        label,
      });
    });
    return { features: parsed, skippedCount: skipped, rawGeometries: rawList };
  }, [rows, activeColumnIndex, reprojectedRows, labelColumnIndex]);

  const selectedFeature = useMemo(
    () =>
      selectedRowIndex === null
        ? null
        : (features.find((feature) => feature.rowIndex === selectedRowIndex) ?? null),
    [features, selectedRowIndex],
  );

  const mode = useMemo(
    () =>
      resolveMapMode(
        features,
        activeColumn?.info?.base,
        reprojectedRows ? 4326 : activeColumn?.info?.srid,
      ),
    [features, activeColumn, reprojectedRows],
  );

  const selectedMetrics = useMemo(
    () => (selectedFeature ? computeGeometryMetrics(selectedFeature.geometry, mode) : null),
    [selectedFeature, mode],
  );

  const canReproject =
    !reprojectedRows &&
    mode === 'cartesian' &&
    features.some((f) => f.geometry.srid !== null && f.geometry.srid > 0) &&
    !!onTransformGeometries;

  async function reprojectToWgs84() {
    if (!onTransformGeometries || !rawGeometries.length) return;
    setReprojectBusy(true);
    setReprojectError('');
    try {
      const batch = [...new Set(rawGeometries)].slice(0, 500);
      const transformed = await onTransformGeometries(batch, 4326);
      if (!transformed) return;
      const mapping = new Map<string, string>();
      batch.forEach((raw, index) => {
        const next = transformed[index];
        if (next) mapping.set(raw, next);
      });
      if (!mapping.size) {
        setReprojectError('PostgreSQL could not reproject these geometries to WGS84 (SRID 4326).');
        return;
      }
      setReprojectedRows(mapping);
      setFitTrigger((n) => n + 1);
    } catch (error) {
      setReprojectError(error instanceof Error ? error.message : String(error));
    } finally {
      setReprojectBusy(false);
    }
  }

  return (
    <div className="postgis-map-view" aria-label="PostGIS map view">
      <div className="postgis-map-toolbar">
        {spatialColumns.length > 1 && (
          <label className="postgis-map-control">
            Column
            <select
              aria-label="Spatial column"
              value={activeColumnIndex}
              onChange={(event) => {
                setSelectedColumnIndex(Number(event.target.value));
                setReprojectedRows(null);
                setReprojectError('');
              }}
            >
              {spatialColumns.map((col) => (
                <option key={col.index} value={col.index}>
                  {col.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode !== 'cartesian' && (
          <div className="postgis-projection-toggle" role="group" aria-label="Map projection">
            <button
              type="button"
              aria-pressed={projection === 'map'}
              onClick={() => setProjection('map')}
            >
              <MapIcon size={12} />
              2D Map
            </button>
            <button
              type="button"
              aria-pressed={projection === 'globe'}
              onClick={() => setProjection('globe')}
            >
              <Globe size={12} />
              3D Globe
            </button>
          </div>
        )}
        {(mode === 'cartesian' || projection === 'map') && (
          <label className="postgis-map-control">
            Basemap
            <select
              aria-label="Map basemap"
              value={mapBasemap}
              onChange={(event) =>
                onChangeMapBasemap(event.target.value as Preferences['mapBasemap'])
              }
            >
              <option value="offline">Offline vector map</option>
              <option value="osm">OpenStreetMap</option>
              <option value="carto-light">CARTO Light</option>
              <option value="carto-dark">CARTO Dark</option>
            </select>
          </label>
        )}
        <div className="postgis-map-zoom-group" role="group" aria-label="Map navigation">
          <button
            type="button"
            className="icon-button"
            aria-label="Zoom in"
            title="Zoom in (+)"
            onClick={() => setZoomDelta((prev) => ({ id: (prev?.id ?? 0) + 1, factor: 1.5 }))}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Zoom out"
            title="Zoom out (-)"
            onClick={() => setZoomDelta((prev) => ({ id: (prev?.id ?? 0) + 1, factor: 1 / 1.5 }))}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Fit map to features"
            title="Fit to data (0)"
            onClick={() => setFitTrigger((n) => n + 1)}
          >
            <LocateFixed size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Zoom to selected feature"
            title="Zoom to selected feature"
            disabled={!selectedFeature}
            onClick={() => {
              if (!selectedFeature) return;
              setFocusRowTrigger((prev) => ({
                rowIndex: selectedFeature.rowIndex,
                id: (prev?.id ?? 0) + 1,
              }));
            }}
          >
            <Crosshair size={14} />
          </button>
        </div>
        {canReproject && (
          <button
            type="button"
            className="subtle-button postgis-reproject-button"
            disabled={reprojectBusy}
            onClick={() => void reprojectToWgs84()}
          >
            <Globe size={13} />
            {reprojectBusy ? 'Reprojecting…' : 'Reproject to WGS84'}
          </button>
        )}
        {reprojectedRows && (
          <button
            type="button"
            className="subtle-button postgis-reproject-button"
            onClick={() => {
              setReprojectedRows(null);
              setFitTrigger((n) => n + 1);
            }}
          >
            <RefreshCw size={13} />
            Native SRID
          </button>
        )}
        <span className="postgis-map-summary">
          {features.length.toLocaleString()} plotted
          {skippedCount > 0 ? ` · ${skippedCount.toLocaleString()} empty/NULL` : ''}
          {' · '}
          {mode === 'cartesian'
            ? 'Cartesian plane'
            : projection === 'globe'
              ? reprojectedRows
                ? '3D Globe (reprojected WGS84)'
                : '3D Globe (WGS84)'
              : reprojectedRows
                ? 'WGS84 (reprojected)'
                : mode === 'mercator'
                  ? 'Web Mercator (3857)'
                  : 'WGS84 (4326)'}
        </span>
      </div>
      {reprojectError && (
        <p className="postgis-map-error" role="alert">
          {reprojectError}
        </p>
      )}
      {features.length ? (
        <div className="postgis-map-stage">
          {projection === 'globe' && mode !== 'cartesian' ? (
            <PostgisGlobeCanvas
              features={features}
              mode={mode}
              selectedRowIndex={selectedRowIndex}
              interactive
              fitTrigger={fitTrigger}
              focusRowTrigger={focusRowTrigger}
              zoomDelta={zoomDelta}
              onSelectRow={onSelectRow}
              onDoubleClickRow={onInspectRow}
            />
          ) : (
            <PostgisMapCanvas
              features={features}
              mode={mode}
              basemap={mapBasemap}
              selectedRowIndex={selectedRowIndex}
              interactive
              fitTrigger={fitTrigger}
              focusRowTrigger={focusRowTrigger}
              zoomDelta={zoomDelta}
              onSelectRow={onSelectRow}
              onDoubleClickRow={onInspectRow}
            />
          )}
          {projection === 'map' && mapBasemap !== 'offline' && mode !== 'cartesian' && (
            <span className="postgis-map-attribution">
              {mapBasemap === 'osm' ? '© OpenStreetMap contributors' : '© OpenStreetMap · © CARTO'}
            </span>
          )}
        </div>
      ) : (
        <div className="postgis-map-empty">
          No non-empty geometries found in {activeColumn?.name ?? 'this column'}.
        </div>
      )}
      {selectedFeature && (
        <div className="postgis-map-selection-bar" role="region" aria-label="Selected feature">
          <span className="postgis-map-selection-summary">
            <strong>Row {selectedFeature.rowIndex + 1}</strong>
            {selectedFeature.label ? ` · ${selectedFeature.label}` : ''} · {selectedFeature.summary}
            {selectedMetrics?.length !== null && selectedMetrics
              ? ` · ${formatDistance(selectedMetrics.length, selectedMetrics.unit)}`
              : ''}
            {selectedMetrics?.area !== null && selectedMetrics
              ? ` · ${formatArea(selectedMetrics.area, selectedMetrics.unit)}`
              : ''}
          </span>
          <div className="postgis-map-selection-actions">
            <button
              type="button"
              className="subtle-button"
              onClick={() => onInspectRow(selectedFeature.rowIndex)}
            >
              Inspect row
            </button>
            <button
              type="button"
              className="subtle-button"
              onClick={() =>
                setFocusRowTrigger((prev) => ({
                  rowIndex: selectedFeature.rowIndex,
                  id: (prev?.id ?? 0) + 1,
                }))
              }
            >
              Zoom
            </button>
            {onCopyText && (
              <>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() =>
                    onCopyText(formatPostgisCopy(selectedFeature.raw, 'wkt') ?? selectedFeature.raw)
                  }
                >
                  Copy WKT
                </button>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() =>
                    onCopyText(
                      formatPostgisCopy(selectedFeature.raw, 'geojson') ?? selectedFeature.raw,
                    )
                  }
                >
                  Copy GeoJSON
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
