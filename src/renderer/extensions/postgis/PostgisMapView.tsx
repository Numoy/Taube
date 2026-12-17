import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Globe,
  Layers,
  LocateFixed,
  Map as MapIcon,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Preferences } from '../../components/preferences';
import type { ExtensionResultViewProps } from '../types';
import { formatPostgisCopy, parsePostgisColumnType, parsePostgisValue } from './codec';
import {
  colorLayers,
  projectedFeatures,
  readLayers,
  reprojectLayers,
  type Reprojection,
} from './mapLayers';
import {
  addVertex,
  boxBounds,
  insideBox,
  sketchGeometry,
  type Sketch,
  type Vertex,
} from './mapSketch';
import { supportsGeoJson } from './geojson';
import { resolveMapMode } from './mapProjection';
import { computeGeometryMetrics, formatArea, formatDistance } from './metrics';
import { PostgisGlobeCanvas } from './PostgisGlobeCanvas';
import { PostgisMapCanvas } from './PostgisMapCanvas';
import { PostgisMapTools } from './PostgisMapTools';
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

  const [layerIndices, setLayerIndices] = useState<number[]>([]);
  const layers = useMemo(() => {
    const visible = spatialColumns.filter((c) => layerIndices.includes(c.index));
    return visible.length ? visible : spatialColumns.slice(0, 1);
  }, [spatialColumns, layerIndices]);
  const activeColumn = layers[0];
  const [showTools, setShowTools] = useState(false);
  const [colorColumn, setColorColumn] = useState<number | null>(null);
  const [sketch, setSketch] = useState<Sketch | null>(null);
  const [filter, setFilter] = useState<Vertex[] | null>(null);
  const [selectedLayer, setSelectedLayer] = useState<number | undefined>();
  const [fitTrigger, setFitTrigger] = useState(0);
  const [focusRowTrigger, setFocusRowTrigger] = useState<{
    rowIndex: number;
    layerIndex?: number;
    id: number;
  } | null>(null);
  const [zoomDelta, setZoomDelta] = useState<{ id: number; factor: number } | null>(null);
  const [reprojectedRows, setReprojectedRows] = useState<Reprojection | null>(null);
  const [reprojectBusy, setReprojectBusy] = useState(false);
  const [reprojectError, setReprojectError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setReprojectedRows(null);
    setReprojectBusy(false);
    setReprojectError('');
    setSketch(null);
    setFilter(null);
    setSelectedLayer(undefined);
    setFocusRowTrigger(null);
    setZoomDelta(null);
    return () => pending.current?.abort();
  }, [statement.rows, layerIndices]);

  const native = useMemo(
    () => readLayers(rows, layers, labelColumnIndex),
    [rows, layers, labelColumnIndex],
  );
  const transformed = useMemo(
    () => projectedFeatures(native.features, reprojectedRows),
    [native, reprojectedRows],
  );
  const mixed = !transformed && native.srids.size > 1;
  const source = transformed ?? native.features;
  const srid = transformed
    ? 4326
    : (native.srids.values().next().value ?? activeColumn?.info?.srid ?? null);
  const mode = useMemo(
    () => resolveMapMode(source, activeColumn?.info?.base, srid),
    [source, activeColumn, srid],
  );
  const useGlobe = projection === 'globe' && mode !== 'cartesian';
  const { styled: features, legend } = useMemo(() => {
    const bounds = filter && boxBounds(filter);
    const visible = mixed
      ? []
      : bounds
        ? source.filter((f) => insideBox(f.geometry, bounds))
        : source;
    return colorLayers(visible, rows, layers, colorColumn);
  }, [filter, mixed, source, rows, layers, colorColumn]);
  const drawing = useMemo(() => {
    if (showTools && sketch) return sketchGeometry(sketch, srid, true);
    return filter ? sketchGeometry({ kind: 'Filter box', points: filter }, srid) : null;
  }, [showTools, sketch, srid, filter]);

  const selectedFeature = useMemo(
    () =>
      features.find((f) => f.rowIndex === selectedRowIndex && f.layerIndex === selectedLayer) ??
      features.find((f) => f.rowIndex === selectedRowIndex),
    [features, selectedRowIndex, selectedLayer],
  );
  const canCopyGeoJson = selectedFeature && supportsGeoJson(selectedFeature.geometry);
  function selectFeature(rowIndex: number, layerIndex?: number) {
    setSelectedLayer(layerIndex);
    onSelectRow(rowIndex);
  }
  const selectedMetrics = useMemo(
    () => (selectedFeature ? computeGeometryMetrics(selectedFeature.geometry, mode) : null),
    [selectedFeature, mode],
  );

  const canReproject =
    !transformed &&
    (mixed || mode === 'cartesian') &&
    !native.srids.has(null) &&
    source.length > 0 &&
    !!onTransformGeometries;

  function switchProjection(next: Reprojection | null) {
    setReprojectedRows(next);
    setFocusRowTrigger(null);
    setZoomDelta(null);
    setFilter(null);
    setSketch(null);
    setFitTrigger((n) => n + 1);
  }

  async function reprojectToWgs84() {
    if (!onTransformGeometries || !canReproject || reprojectBusy) return;
    const controller = new AbortController();
    pending.current = controller;
    setReprojectBusy(true);
    setReprojectError('');
    try {
      const converted = await reprojectLayers(
        native.features,
        onTransformGeometries,
        controller.signal,
      );
      if (!controller.signal.aborted) switchProjection(converted);
    } catch (error) {
      if (!controller.signal.aborted)
        setReprojectError(error instanceof Error ? error.message : String(error));
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setReprojectBusy(false);
    }
  }

  return (
    <div className="postgis-map-view" aria-label="PostGIS map view">
      <div className="postgis-map-toolbar">
        <button
          type="button"
          className="subtle-button postgis-reproject-button"
          aria-expanded={showTools}
          onClick={() => setShowTools((open) => !open)}
        >
          <Layers size={13} />
          Map tools
        </button>
        {filter && (
          <button
            type="button"
            className="subtle-button postgis-reproject-button"
            onClick={() => setFilter(null)}
          >
            Clear map filter
          </button>
        )}
        {spatialColumns.length > 1 && (
          <label className="postgis-map-control">
            Column
            <select
              aria-label="Spatial column"
              value={layers.length > 1 ? '' : activeColumn?.index}
              onChange={(event) => setLayerIndices([Number(event.target.value)])}
            >
              {layers.length > 1 && (
                <option value="" disabled>
                  {layers.length} layers
                </option>
              )}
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
              onClick={() => {
                setProjection('map');
                setFocusRowTrigger(null);
                setZoomDelta(null);
              }}
            >
              <MapIcon size={12} />
              2D Map
            </button>
            <button
              type="button"
              aria-pressed={projection === 'globe'}
              onClick={() => {
                setProjection('globe');
                setFocusRowTrigger(null);
                setZoomDelta(null);
              }}
            >
              <Globe size={12} />
              3D Globe
            </button>
          </div>
        )}
        {mode !== 'cartesian' && projection === 'map' && (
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
                layerIndex: selectedFeature.layerIndex,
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
        {transformed && (
          <button
            type="button"
            className="subtle-button postgis-reproject-button"
            onClick={() => switchProjection(null)}
          >
            <RefreshCw size={13} />
            Native SRID
          </button>
        )}
        <span className="postgis-map-summary">
          {features.length.toLocaleString()} plotted
          {filter ? ` of ${source.length.toLocaleString()}` : ''}
          {native.empty > 0 ? ` · ${native.empty.toLocaleString()} empty/NULL` : ''}
          {native.invalid > 0 ? ` · ${native.invalid.toLocaleString()} unreadable` : ''}
          {' · '}
          {mode === 'cartesian'
            ? 'Cartesian plane'
            : projection === 'globe'
              ? transformed
                ? '3D Globe (reprojected WGS84)'
                : '3D Globe (WGS84)'
              : transformed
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
      <div className="postgis-map-body">
        {showTools && (
          <PostgisMapTools
            columns={statement.columns}
            layers={spatialColumns}
            visible={layers}
            colorColumn={colorColumn}
            legend={legend}
            srid={srid}
            sketch={sketch}
            filtered={!!filter}
            canDraw={!useGlobe && !mixed && !!features.length}
            onLayerChange={setLayerIndices}
            onColorChange={setColorColumn}
            onSketchChange={setSketch}
            onFilter={() => {
              if (sketch) setFilter(sketch.points);
              setSketch(null);
            }}
            onCopyText={onCopyText}
          />
        )}
        {features.length ? (
          <div className="postgis-map-stage">
            {useGlobe ? (
              <PostgisGlobeCanvas
                features={features}
                mode={mode}
                selectedRowIndex={selectedRowIndex}
                interactive
                fitTrigger={fitTrigger}
                focusRowTrigger={focusRowTrigger}
                zoomDelta={zoomDelta}
                onSelectRow={selectFeature}
                onDoubleClickRow={onInspectRow}
              />
            ) : (
              <PostgisMapCanvas
                features={features}
                mode={mode}
                basemap={mapBasemap}
                sketch={drawing}
                onPickCoordinate={
                  showTools && sketch ? (point) => setSketch(addVertex(sketch, point)) : undefined
                }
                selectedRowIndex={selectedRowIndex}
                interactive
                fitTrigger={fitTrigger}
                focusRowTrigger={focusRowTrigger}
                zoomDelta={zoomDelta}
                onSelectRow={selectFeature}
                onDoubleClickRow={onInspectRow}
              />
            )}
            {projection === 'map' && mapBasemap !== 'offline' && mode !== 'cartesian' && (
              <span className="postgis-map-attribution">
                {mapBasemap === 'osm'
                  ? '© OpenStreetMap contributors'
                  : '© OpenStreetMap · © CARTO'}
              </span>
            )}
          </div>
        ) : (
          <div className="postgis-map-empty">
            {mixed
              ? canReproject
                ? 'These shapes use different coordinate systems. Reproject to WGS84 to display them together.'
                : 'These shapes use different or unknown coordinate systems. Choose a single layer or resolve the SRIDs in SQL.'
              : filter
                ? 'No loaded shapes are fully inside this box.'
                : `No non-empty geometries found in ${activeColumn?.name ?? 'this column'}.`}
          </div>
        )}
      </div>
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
                  layerIndex: selectedFeature.layerIndex,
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
                  disabled={!canCopyGeoJson}
                  title={
                    canCopyGeoJson
                      ? undefined
                      : 'GeoJSON requires WGS84. Reproject to SRID 4326 first.'
                  }
                  onClick={() => {
                    const value = formatPostgisCopy(selectedFeature.raw, 'geojson');
                    if (value) onCopyText(value);
                  }}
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
