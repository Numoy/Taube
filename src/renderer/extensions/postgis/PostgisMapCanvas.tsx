import { useEffect, useRef, useState, type WheelEvent } from 'react';
import { api } from '../../api';
import type { Preferences } from '../../components/preferences';
import type { Coord, ParsedGeometry } from './geometryTypes';
import {
  computeScaleBar,
  coordToWorld,
  findHitFeature,
  fitViewportToFeatures,
  fitViewportToSingleFeature,
  lonLatToWorld,
  screenToWorld,
  tileRangeForViewport,
  worldToCoord,
  worldToLonLat,
  worldToScreen,
  type MapFeature,
  type MapMode,
  type MapViewport,
} from './mapProjection';
import { WORLD_LAND_BOUNDS, WORLD_LANDMASSES } from './worldAtlas';
import './postgis-map.css';

interface PostgisMapCanvasProps {
  features: MapFeature[];
  mode: MapMode;
  basemap: Preferences['mapBasemap'];
  selectedRowIndex?: number | null;
  interactive?: boolean;
  autoFit?: boolean;
  height?: number;
  fitTrigger?: number;
  focusRowTrigger?: { rowIndex: number; id: number } | null;
  zoomDelta?: { id: number; factor: number } | null;
  onSelectRow?(rowIndex: number): void;
  onDoubleClickRow?(rowIndex: number): void;
  onPickCoordinate?(coord: [number, number]): void;
}

const tileMemoryCache = new Map<string, HTMLImageElement>();
const tilePending = new Map<string, Promise<HTMLImageElement | null>>();

async function loadTileImage(
  provider: string,
  z: number,
  x: number,
  y: number,
): Promise<HTMLImageElement | null> {
  const key = `${provider}/${z}/${x}/${y}`;
  const existing = tileMemoryCache.get(key);
  if (existing) return existing;
  const inflight = tilePending.get(key);
  if (inflight) return inflight;
  const promise = api
    .fetchMapTile(provider, z, x, y)
    .then((reply) => {
      if (!reply.ok) return null;
      return new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.onload = () => {
          if (tileMemoryCache.size > 256) {
            const first = tileMemoryCache.keys().next().value;
            if (first) tileMemoryCache.delete(first);
          }
          tileMemoryCache.set(key, img);
          resolve(img);
        };
        img.onerror = () => resolve(null);
        img.src = reply.value;
      });
    })
    .finally(() => {
      tilePending.delete(key);
    });
  tilePending.set(key, promise);
  return promise;
}

function traceRing(
  ctx: CanvasRenderingContext2D,
  coords: Coord[],
  toScreen: (coord: Coord) => [number, number],
) {
  if (!coords.length) return;
  const [startX, startY] = toScreen(coords[0]);
  ctx.moveTo(startX, startY);
  for (let i = 1; i < coords.length; i++) {
    const [x, y] = toScreen(coords[i]);
    ctx.lineTo(x, y);
  }
}

function drawGeometry(
  ctx: CanvasRenderingContext2D,
  geom: ParsedGeometry,
  toScreen: (coord: Coord) => [number, number],
  emphasis: 'default' | 'hovered' | 'selected',
  accent: string,
  accentSoft: string,
) {
  const strokeColor =
    emphasis === 'selected' ? '#f59e0b' : emphasis === 'hovered' ? '#38bdf8' : accent;
  const fillColor =
    emphasis === 'selected'
      ? 'rgba(245, 158, 11, 0.28)'
      : emphasis === 'hovered'
        ? 'rgba(56, 189, 248, 0.28)'
        : accentSoft;
  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = fillColor;
  ctx.lineWidth = emphasis === 'selected' ? 2.6 : emphasis === 'hovered' ? 2.2 : 1.8;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  switch (geom.type) {
    case 'Point': {
      if (geom.empty) return;
      const [x, y] = toScreen(geom.coordinates);
      ctx.beginPath();
      ctx.arc(
        x,
        y,
        emphasis === 'selected' ? 6 : emphasis === 'hovered' ? 5.5 : 4.5,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = strokeColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      break;
    }
    case 'MultiPoint':
      for (const coord of geom.coordinates) {
        const [x, y] = toScreen(coord);
        ctx.beginPath();
        ctx.arc(
          x,
          y,
          emphasis === 'selected' ? 5.5 : emphasis === 'hovered' ? 5 : 4,
          0,
          Math.PI * 2,
        );
        ctx.fillStyle = strokeColor;
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
      break;
    case 'LineString':
      if (geom.empty) return;
      ctx.beginPath();
      traceRing(ctx, geom.coordinates, toScreen);
      ctx.stroke();
      break;
    case 'MultiLineString':
      ctx.beginPath();
      for (const line of geom.coordinates) traceRing(ctx, line, toScreen);
      ctx.stroke();
      break;
    case 'Polygon':
      if (geom.empty || !geom.coordinates.length) return;
      ctx.beginPath();
      for (const ring of geom.coordinates) {
        traceRing(ctx, ring, toScreen);
        ctx.closePath();
      }
      ctx.fill('evenodd');
      ctx.stroke();
      break;
    case 'MultiPolygon':
      for (const poly of geom.coordinates) {
        if (!poly.length) continue;
        ctx.beginPath();
        for (const ring of poly) {
          traceRing(ctx, ring, toScreen);
          ctx.closePath();
        }
        ctx.fill('evenodd');
        ctx.stroke();
      }
      break;
    case 'GeometryCollection':
      for (const child of geom.geometries) {
        drawGeometry(ctx, child, toScreen, emphasis, accent, accentSoft);
      }
      break;
  }
}

export function PostgisMapCanvas({
  features,
  mode,
  basemap,
  selectedRowIndex = null,
  interactive = true,
  autoFit = true,
  height,
  fitTrigger = 0,
  focusRowTrigger = null,
  zoomDelta = null,
  onSelectRow,
  onDoubleClickRow,
  onPickCoordinate,
}: PostgisMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 320, height: height ?? 220 });
  const [viewport, setViewport] = useState<MapViewport>(() =>
    fitViewportToFeatures(features, 320, height ?? 220, mode, interactive ? 36 : 16),
  );
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    feature: MapFeature | null;
    coordsLabel: string;
  } | null>(null);
  const [tileTick, setTileTick] = useState(0);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const featuresKey = autoFit ? features.map((f) => f.raw).join('|') : 'manual';
  const fitSignature = `${featuresKey}:${mode}:${fitTrigger}:${interactive ? 1 : 0}:${size.width > 0 && size.height > 0 ? 1 : 0}`;
  const fittedRef = useRef('');
  useEffect(() => {
    if (fittedRef.current === fitSignature) return;
    fittedRef.current = fitSignature;
    setViewport(
      fitViewportToFeatures(features, size.width, size.height, mode, interactive ? 36 : 16),
    );
  }, [fitSignature, features, size.width, size.height, mode, interactive]);

  useEffect(() => {
    if (!focusRowTrigger) return;
    const target = features.find((f) => f.rowIndex === focusRowTrigger.rowIndex);
    if (!target) return;
    setViewport(fitViewportToSingleFeature(target, size.width, size.height, mode, 48));
  }, [focusRowTrigger, features, size.width, size.height, mode]);

  useEffect(() => {
    if (!zoomDelta) return;
    setViewport((prev) => ({
      ...prev,
      scale: Math.max(1e-6, Math.min(1e8, prev.scale * zoomDelta.factor)),
    }));
  }, [zoomDelta]);

  const showTiles = basemap !== 'offline' && mode !== 'cartesian';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(size.width * dpr));
    canvas.height = Math.max(1, Math.round(size.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const styles = getComputedStyle(canvas);
    const bg = styles.getPropertyValue('--editor').trim() || '#191e24';
    const border = styles.getPropertyValue('--border').trim() || 'rgba(148,163,184,0.22)';
    const muted = styles.getPropertyValue('--muted').trim() || '#b3bfcb';
    const accent = styles.getPropertyValue('--accent').trim() || '#80d5c1';
    const accentSoft = 'rgba(128, 213, 193, 0.24)';

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size.width, size.height);

    if (showTiles) {
      const range = tileRangeForViewport(viewport, size.width, size.height);
      const count = 1 << range.zoom;
      for (let tx = range.minX; tx <= range.maxX; tx++) {
        for (let ty = range.minY; ty <= range.maxY; ty++) {
          const [sx0, sy0] = worldToScreen(
            tx / count,
            ty / count,
            viewport,
            size.width,
            size.height,
            mode,
          );
          const [sx1, sy1] = worldToScreen(
            (tx + 1) / count,
            (ty + 1) / count,
            viewport,
            size.width,
            size.height,
            mode,
          );
          const key = `${basemap}/${range.zoom}/${tx}/${ty}`;
          const img = tileMemoryCache.get(key);
          if (img) {
            ctx.drawImage(img, sx0, sy0, sx1 - sx0, sy1 - sy0);
          } else {
            ctx.strokeStyle = border;
            ctx.lineWidth = 0.5;
            ctx.strokeRect(sx0, sy0, sx1 - sx0, sy1 - sy0);
            void loadTileImage(basemap, range.zoom, tx, ty).then((loaded) => {
              if (loaded) setTileTick((t) => t + 1);
            });
          }
        }
      }
    } else if (mode === 'cartesian') {
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      const step = 48;
      for (let x = ((size.width / 2) % step) - step; x < size.width; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, size.height);
        ctx.stroke();
      }
      for (let y = ((size.height / 2) % step) - step; y < size.height; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(size.width, y);
        ctx.stroke();
      }
    } else {
      const isLight = document.documentElement.dataset.theme === 'light';
      ctx.fillStyle = isLight ? '#eaf3fc' : '#0f1c2b';
      ctx.fillRect(0, 0, size.width, size.height);

      const [wxLeft, wyTop] = screenToWorld(0, 0, viewport, size.width, size.height, mode);
      const [wxRight, wyBottom] = screenToWorld(
        size.width,
        size.height,
        viewport,
        size.width,
        size.height,
        mode,
      );
      const [rawMinLon, maxLatRaw] = worldToLonLat(wxLeft, wyTop);
      const [rawMaxLon, minLatRaw] = worldToLonLat(wxRight, wyBottom);
      const viewMinLon = Math.min(rawMinLon, rawMaxLon);
      const viewMaxLon = Math.max(rawMinLon, rawMaxLon);
      const viewMinLat = Math.max(-85, Math.min(minLatRaw, maxLatRaw));
      const viewMaxLat = Math.min(85, Math.max(minLatRaw, maxLatRaw));

      const lonSpan = Math.max(0.01, viewMaxLon - viewMinLon);
      const steps = [30, 15, 5, 1, 0.25, 0.05, 0.01];
      const degStep = steps.find((candidate) => lonSpan / candidate <= 10) ?? 0.01;

      ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 0.8;
      const startLon = Math.floor(viewMinLon / degStep) * degStep;
      for (let lon = startLon; lon <= viewMaxLon + degStep; lon += degStep) {
        const wx = (lon + 180) / 360;
        const [sx] = worldToScreen(wx, 0.5, viewport, size.width, size.height, mode);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, size.height);
        ctx.stroke();
      }
      const startLat = Math.floor(viewMinLat / degStep) * degStep;
      for (let lat = startLat; lat <= viewMaxLat + degStep; lat += degStep) {
        if (lat < -85 || lat > 85) continue;
        const [, wy] = lonLatToWorld(0, lat);
        const [, sy] = worldToScreen(0.5, wy, viewport, size.width, size.height, mode);
        ctx.beginPath();
        ctx.moveTo(0, sy);
        ctx.lineTo(size.width, sy);
        ctx.stroke();
      }

      ctx.fillStyle = isLight ? '#eef3ea' : '#213740';
      ctx.strokeStyle = isLight ? '#82a9a0' : '#457170';
      ctx.lineWidth = 1;
      const wrapShifts: number[] = [];
      for (const shift of [-360, 0, 360]) {
        if (180 + shift >= viewMinLon && -180 + shift <= viewMaxLon) {
          wrapShifts.push(shift);
        }
      }

      for (const shift of wrapShifts) {
        WORLD_LANDMASSES.forEach((ring, ringIdx) => {
          const [bMinLon, bMinLat, bMaxLon, bMaxLat] = WORLD_LAND_BOUNDS[ringIdx];
          if (
            bMaxLon + shift < viewMinLon ||
            bMinLon + shift > viewMaxLon ||
            bMaxLat < viewMinLat ||
            bMinLat > viewMaxLat
          ) {
            return;
          }
          ctx.beginPath();
          ring.forEach(([lon, lat], idx) => {
            const [wx, wy] = lonLatToWorld(lon, lat);
            const [sx, sy] = worldToScreen(
              wx + shift / 360,
              wy,
              viewport,
              size.width,
              size.height,
              mode,
            );
            if (idx === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          });
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        });
      }

      const [minX, minY] = worldToScreen(0, 0, viewport, size.width, size.height, mode);
      const [maxX, maxY] = worldToScreen(1, 1, viewport, size.width, size.height, mode);
      ctx.strokeStyle = muted;
      ctx.globalAlpha = 0.28;
      ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
      ctx.globalAlpha = 1;
    }

    const toScreen = (coord: Coord) => {
      const [wx, wy] = coordToWorld(coord, mode);
      return worldToScreen(wx, wy, viewport, size.width, size.height, mode);
    };

    const hoveredRowIndex = hoverInfo?.feature?.rowIndex ?? null;
    for (const feature of features) {
      if (feature.rowIndex === selectedRowIndex || feature.rowIndex === hoveredRowIndex) continue;
      drawGeometry(ctx, feature.geometry, toScreen, 'default', accent, accentSoft);
    }
    if (hoveredRowIndex !== null && hoveredRowIndex !== selectedRowIndex) {
      for (const feature of features) {
        if (feature.rowIndex === hoveredRowIndex) {
          drawGeometry(ctx, feature.geometry, toScreen, 'hovered', accent, accentSoft);
        }
      }
    }
    if (selectedRowIndex !== null) {
      for (const feature of features) {
        if (feature.rowIndex === selectedRowIndex) {
          drawGeometry(ctx, feature.geometry, toScreen, 'selected', accent, accentSoft);
        }
      }
    }
    ctx.restore();
  }, [
    features,
    mode,
    basemap,
    showTiles,
    viewport,
    size,
    selectedRowIndex,
    hoverInfo?.feature?.rowIndex,
    tileTick,
  ]);

  function handleWheel(event: WheelEvent<HTMLCanvasElement>) {
    if (!interactive) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
    const [beforeX, beforeY] = screenToWorld(sx, sy, viewport, size.width, size.height, mode);
    const nextScale = Math.max(1e-6, Math.min(1e8, viewport.scale * factor));
    const nextCenterX = beforeX - (sx - size.width / 2) / nextScale;
    const nextCenterY =
      mode === 'cartesian'
        ? beforeY + (sy - size.height / 2) / nextScale
        : beforeY - (sy - size.height / 2) / nextScale;
    setViewport({ centerX: nextCenterX, centerY: nextCenterY, scale: nextScale });
  }

  const scaleBar = interactive ? computeScaleBar(viewport, size.width, size.height, mode) : null;

  return (
    <div
      ref={containerRef}
      className={`postgis-map-canvas-wrap${interactive ? ' interactive' : ''}${interactive && onPickCoordinate ? ' picking' : ''}`}
      style={height ? { height } : undefined}
    >
      <canvas
        ref={canvasRef}
        className="postgis-map-canvas"
        aria-label="Spatial geometry canvas"
        tabIndex={interactive ? 0 : undefined}
        onWheel={handleWheel}
        onMouseDown={(event) => {
          if (!interactive || event.button !== 0) return;
          dragRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            originX: viewport.centerX,
            originY: viewport.centerY,
            moved: false,
          };
        }}
        onMouseMove={(event) => {
          if (!interactive) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const sx = event.clientX - rect.left;
          const sy = event.clientY - rect.top;
          if (dragRef.current) {
            const dx = event.clientX - dragRef.current.startX;
            const dy = event.clientY - dragRef.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true;
            setViewport({
              ...viewport,
              centerX: dragRef.current.originX - dx / viewport.scale,
              centerY:
                mode === 'cartesian'
                  ? dragRef.current.originY + dy / viewport.scale
                  : dragRef.current.originY - dy / viewport.scale,
            });
            return;
          }
          const hit = findHitFeature(features, sx, sy, viewport, size.width, size.height, mode);
          const [wx, wy] = screenToWorld(sx, sy, viewport, size.width, size.height, mode);
          const coordsLabel =
            mode === 'geographic'
              ? (() => {
                  const [lon, lat] = worldToLonLat(wx, wy);
                  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
                })()
              : `${wx.toFixed(2)}, ${wy.toFixed(2)}`;
          setHoverInfo({ x: sx, y: sy, feature: hit, coordsLabel });
        }}
        onMouseUp={(event) => {
          if (!interactive || !dragRef.current) return;
          const moved = dragRef.current.moved;
          dragRef.current = null;
          if (!moved) {
            const rect = event.currentTarget.getBoundingClientRect();
            const sx = event.clientX - rect.left;
            const sy = event.clientY - rect.top;
            if (onPickCoordinate) {
              const [wx, wy] = screenToWorld(sx, sy, viewport, size.width, size.height, mode);
              onPickCoordinate(worldToCoord(wx, wy, mode));
              return;
            }
            const hit = findHitFeature(features, sx, sy, viewport, size.width, size.height, mode);
            if (hit) onSelectRow?.(hit.rowIndex);
          }
        }}
        onMouseLeave={() => {
          dragRef.current = null;
          setHoverInfo(null);
        }}
        onDoubleClick={(event) => {
          if (!interactive) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const sx = event.clientX - rect.left;
          const sy = event.clientY - rect.top;
          const hit = findHitFeature(features, sx, sy, viewport, size.width, size.height, mode);
          if (hit && onDoubleClickRow) {
            onDoubleClickRow(hit.rowIndex);
          } else {
            setViewport((prev) => ({ ...prev, scale: prev.scale * 1.6 }));
          }
        }}
        onKeyDown={(event) => {
          if (!interactive) return;
          if (event.key === '+' || event.key === '=') {
            event.preventDefault();
            setViewport((prev) => ({ ...prev, scale: prev.scale * 1.4 }));
          } else if (event.key === '-' || event.key === '_') {
            event.preventDefault();
            setViewport((prev) => ({ ...prev, scale: prev.scale / 1.4 }));
          } else if (event.key === '0') {
            event.preventDefault();
            setViewport(fitViewportToFeatures(features, size.width, size.height, mode, 36));
          }
        }}
      />
      {interactive && hoverInfo && (
        <div className="postgis-map-hud">
          {hoverInfo.feature ? (
            <strong>
              Row {hoverInfo.feature.rowIndex + 1}
              {hoverInfo.feature.label ? ` · ${hoverInfo.feature.label}` : ''} ·{' '}
              {hoverInfo.feature.summary}
            </strong>
          ) : (
            <span>{hoverInfo.coordsLabel}</span>
          )}
        </div>
      )}
      {scaleBar && (
        <div className="postgis-map-scalebar" aria-label="Map scale">
          <span className="postgis-map-scalebar-line" style={{ width: scaleBar.widthPx }} />
          <span>{scaleBar.label}</span>
        </div>
      )}
    </div>
  );
}
