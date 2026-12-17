import { useEffect, useRef, useState, type WheelEvent } from 'react';
import type { Coord, ParsedGeometry } from './geometryTypes';
import {
  clampLat,
  clipPolygonToHemisphere,
  clipPolylineToHemisphere,
  computeGlobeScaleBar,
  coordToLonLat,
  countBacksideFeatures,
  featureCenterLonLat,
  findHitFeatureOnGlobe,
  fitGlobeToFeatures,
  fitGlobeToSingleFeature,
  normalizeLon,
  projectOrthographic,
  unprojectOrthographic,
  type GlobeViewport,
} from './globeProjection';
import type { MapFeature, MapMode } from './mapProjection';
import { WORLD_LANDMASSES } from './worldAtlas';
import './postgis-map.css';

interface PostgisGlobeCanvasProps {
  features: MapFeature[];
  mode: MapMode;
  selectedRowIndex?: number | null;
  interactive?: boolean;
  height?: number;
  fitTrigger?: number;
  focusRowTrigger?: { rowIndex: number; layerIndex?: number; id: number } | null;
  zoomDelta?: { id: number; factor: number } | null;
  onSelectRow?(rowIndex: number, layerIndex?: number): void;
  onDoubleClickRow?(rowIndex: number): void;
}

function screenRingSpan(pts: readonly [number, number][]): number {
  if (!pts.length) return 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return Math.max(maxX - minX, maxY - minY);
}

function drawPointMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  strokeColor: string,
  emphasis: 'default' | 'hovered' | 'selected',
) {
  ctx.beginPath();
  ctx.arc(x, y, emphasis === 'selected' ? 10 : emphasis === 'hovered' ? 9 : 7.5, 0, Math.PI * 2);
  ctx.fillStyle =
    emphasis === 'selected'
      ? 'rgba(245, 158, 11, 0.25)'
      : emphasis === 'hovered'
        ? 'rgba(56, 189, 248, 0.24)'
        : 'rgba(128, 213, 193, 0.22)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, emphasis === 'selected' ? 5.5 : emphasis === 'hovered' ? 5 : 4.2, 0, Math.PI * 2);
  ctx.fillStyle = strokeColor;
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
}

function drawGlobeGeometry(
  ctx: CanvasRenderingContext2D,
  geom: ParsedGeometry,
  viewport: GlobeViewport,
  width: number,
  height: number,
  mode: MapMode,
  emphasis: 'default' | 'hovered' | 'selected',
  accent: string,
  accentSoft: string,
  fallbackCenter: readonly [number, number] | null,
) {
  const strokeColor =
    emphasis === 'selected' ? '#f59e0b' : emphasis === 'hovered' ? '#38bdf8' : accent;
  const fillColor =
    emphasis === 'selected'
      ? 'rgba(245, 158, 11, 0.34)'
      : emphasis === 'hovered'
        ? 'rgba(56, 189, 248, 0.32)'
        : accentSoft;

  const projectCoord = (coord: Coord) => {
    const [lon, lat] = coordToLonLat(coord, mode);
    return projectOrthographic(lon, lat, viewport, width, height);
  };

  switch (geom.type) {
    case 'Point': {
      if (geom.empty) return;
      const p = projectCoord(geom.coordinates);
      if (p.visible) drawPointMarker(ctx, p.x, p.y, strokeColor, emphasis);
      break;
    }
    case 'MultiPoint':
      for (const c of geom.coordinates) {
        const p = projectCoord(c);
        if (p.visible) drawPointMarker(ctx, p.x, p.y, strokeColor, emphasis);
      }
      break;
    case 'LineString': {
      if (geom.empty) return;
      const chains = clipPolylineToHemisphere(
        geom.coordinates.map((c) => coordToLonLat(c, mode)),
        viewport.centerLon,
        viewport.centerLat,
      );
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = emphasis === 'selected' ? 2.8 : emphasis === 'hovered' ? 2.4 : 2.0;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      let maxSpan = 0;
      for (const chain of chains) {
        const pts = chain.map(([lon, lat]) => {
          const p = projectOrthographic(lon, lat, viewport, width, height);
          return [p.x, p.y] as [number, number];
        });
        maxSpan = Math.max(maxSpan, screenRingSpan(pts));
        ctx.beginPath();
        pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
      }
      if (maxSpan < 6 && fallbackCenter) {
        const p = projectOrthographic(
          fallbackCenter[0],
          fallbackCenter[1],
          viewport,
          width,
          height,
        );
        if (p.visible) drawPointMarker(ctx, p.x, p.y, strokeColor, emphasis);
      }
      break;
    }
    case 'MultiLineString': {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = emphasis === 'selected' ? 2.8 : emphasis === 'hovered' ? 2.4 : 2.0;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      let maxSpan = 0;
      for (const line of geom.coordinates) {
        const chains = clipPolylineToHemisphere(
          line.map((c) => coordToLonLat(c, mode)),
          viewport.centerLon,
          viewport.centerLat,
        );
        for (const chain of chains) {
          const pts = chain.map(([lon, lat]) => {
            const p = projectOrthographic(lon, lat, viewport, width, height);
            return [p.x, p.y] as [number, number];
          });
          maxSpan = Math.max(maxSpan, screenRingSpan(pts));
          ctx.beginPath();
          pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          ctx.stroke();
        }
      }
      if (maxSpan < 6 && fallbackCenter) {
        const p = projectOrthographic(
          fallbackCenter[0],
          fallbackCenter[1],
          viewport,
          width,
          height,
        );
        if (p.visible) drawPointMarker(ctx, p.x, p.y, strokeColor, emphasis);
      }
      break;
    }
    case 'Polygon': {
      if (geom.empty || !geom.coordinates.length) return;
      const rings = geom.coordinates.map((ring) =>
        clipPolygonToHemisphere(
          ring.map((c) => coordToLonLat(c, mode)),
          viewport,
          width,
          height,
        ),
      );
      if (rings[0].length >= 3) {
        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = emphasis === 'selected' ? 2.6 : emphasis === 'hovered' ? 2.2 : 1.8;
        ctx.beginPath();
        for (const pts of rings) {
          if (pts.length < 3) continue;
          pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          ctx.closePath();
        }
        ctx.fill('evenodd');
        ctx.stroke();
      }
      if (screenRingSpan(rings[0]) < 8 && fallbackCenter) {
        const p = projectOrthographic(
          fallbackCenter[0],
          fallbackCenter[1],
          viewport,
          width,
          height,
        );
        if (p.visible) drawPointMarker(ctx, p.x, p.y, strokeColor, emphasis);
      }
      break;
    }
    case 'MultiPolygon': {
      let maxSpan = 0;
      ctx.fillStyle = fillColor;
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = emphasis === 'selected' ? 2.6 : emphasis === 'hovered' ? 2.2 : 1.8;
      for (const poly of geom.coordinates) {
        if (!poly.length) continue;
        const rings = poly.map((ring) =>
          clipPolygonToHemisphere(
            ring.map((c) => coordToLonLat(c, mode)),
            viewport,
            width,
            height,
          ),
        );
        if (rings[0].length < 3) continue;
        maxSpan = Math.max(maxSpan, screenRingSpan(rings[0]));
        ctx.beginPath();
        for (const pts of rings) {
          if (pts.length < 3) continue;
          pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          ctx.closePath();
        }
        ctx.fill('evenodd');
        ctx.stroke();
      }
      if (maxSpan < 8 && fallbackCenter) {
        const p = projectOrthographic(
          fallbackCenter[0],
          fallbackCenter[1],
          viewport,
          width,
          height,
        );
        if (p.visible) drawPointMarker(ctx, p.x, p.y, strokeColor, emphasis);
      }
      break;
    }
    case 'GeometryCollection':
      for (const child of geom.geometries) {
        drawGlobeGeometry(
          ctx,
          child,
          viewport,
          width,
          height,
          mode,
          emphasis,
          accent,
          accentSoft,
          fallbackCenter,
        );
      }
      break;
  }
}

function drawGlobeGraticule(
  ctx: CanvasRenderingContext2D,
  viewport: GlobeViewport,
  width: number,
  height: number,
  graticuleColor: string,
  equatorColor: string,
) {
  const step = viewport.radius > 420 ? 15 : 30;
  ctx.lineWidth = 0.8;

  for (let lat = -60; lat <= 60; lat += step) {
    const isEquator = lat === 0;
    ctx.strokeStyle = isEquator ? equatorColor : graticuleColor;
    ctx.beginPath();
    let drawing = false;
    for (let lon = -180; lon <= 180; lon += 4) {
      const p = projectOrthographic(lon, lat, viewport, width, height);
      if (p.visible) {
        if (!drawing) {
          ctx.moveTo(p.x, p.y);
          drawing = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      } else {
        drawing = false;
      }
    }
    ctx.stroke();
  }

  ctx.strokeStyle = graticuleColor;
  for (let lon = -180; lon < 180; lon += step) {
    ctx.beginPath();
    let drawing = false;
    for (let lat = -84; lat <= 84; lat += 4) {
      const p = projectOrthographic(lon, lat, viewport, width, height);
      if (p.visible) {
        if (!drawing) {
          ctx.moveTo(p.x, p.y);
          drawing = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      } else {
        drawing = false;
      }
    }
    ctx.stroke();
  }
}

export function PostgisGlobeCanvas({
  features,
  mode,
  selectedRowIndex = null,
  interactive = true,
  height,
  fitTrigger = 0,
  focusRowTrigger = null,
  zoomDelta = null,
  onSelectRow,
  onDoubleClickRow,
}: PostgisGlobeCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 320, height: height ?? 220 });
  const [viewport, setViewport] = useState<GlobeViewport>(() =>
    fitGlobeToFeatures(features, 320, height ?? 220, mode),
  );
  const [hoverInfo, setHoverInfo] = useState<{
    feature: MapFeature | null;
    coordsLabel: string;
  } | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originLon: number;
    originLat: number;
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

  const featuresKey = features.map((f) => f.raw).join('|');
  const fitSignature = `${featuresKey}:${mode}:${fitTrigger}:${size.width}x${size.height}`;
  const fittedRef = useRef('');
  useEffect(() => {
    if (fittedRef.current === fitSignature) return;
    fittedRef.current = fitSignature;
    setViewport(fitGlobeToFeatures(features, size.width, size.height, mode));
  }, [fitSignature, features, size.width, size.height, mode]);

  const lastFocus = useRef<typeof focusRowTrigger>(null);
  useEffect(() => {
    if (!focusRowTrigger || lastFocus.current === focusRowTrigger) return;
    lastFocus.current = focusRowTrigger;
    const target = features.find(
      (f) => f.rowIndex === focusRowTrigger.rowIndex && f.layerIndex === focusRowTrigger.layerIndex,
    );
    if (!target) return;
    setViewport((prev) =>
      fitGlobeToSingleFeature(target, size.width, size.height, mode, prev.radius),
    );
  }, [focusRowTrigger, features, size.width, size.height, mode]);

  const lastZoom = useRef<typeof zoomDelta>(null);
  useEffect(() => {
    if (!zoomDelta || lastZoom.current === zoomDelta) return;
    lastZoom.current = zoomDelta;
    const minDim = Math.max(120, Math.min(size.width, size.height));
    setViewport((prev) => ({
      ...prev,
      radius: Math.max(minDim * 0.28, Math.min(minDim * 14, prev.radius * zoomDelta.factor)),
    }));
  }, [zoomDelta, size.width, size.height]);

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
    const accent = styles.getPropertyValue('--accent').trim() || '#80d5c1';
    const isLight = document.documentElement.dataset.theme === 'light';
    const accentSoft = isLight ? 'rgba(15, 118, 110, 0.25)' : 'rgba(128, 213, 193, 0.26)';
    const cx = size.width / 2;
    const cy = size.height / 2;
    const r = viewport.radius;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size.width, size.height);

    const halo = ctx.createRadialGradient(cx, cy, r * 0.85, cx, cy, r * 1.16);
    halo.addColorStop(0, isLight ? 'rgba(56, 189, 248, 0.18)' : 'rgba(128, 213, 193, 0.14)');
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.16, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    const ocean = ctx.createRadialGradient(cx - r * 0.28, cy - r * 0.28, r * 0.1, cx, cy, r);
    if (isLight) {
      ocean.addColorStop(0, '#e6f2fc');
      ocean.addColorStop(0.65, '#c7e1f7');
      ocean.addColorStop(1, '#9fc8ea');
    } else {
      ocean.addColorStop(0, '#18344b');
      ocean.addColorStop(0.65, '#102234');
      ocean.addColorStop(1, '#091420');
    }
    ctx.fillStyle = ocean;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    drawGlobeGraticule(
      ctx,
      viewport,
      size.width,
      size.height,
      isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(148, 163, 184, 0.14)',
      isLight ? 'rgba(15, 23, 42, 0.2)' : 'rgba(148, 163, 184, 0.26)',
    );

    ctx.fillStyle = isLight ? '#eef3ea' : '#233b42';
    ctx.strokeStyle = isLight ? '#7ca39a' : '#4a7a78';
    ctx.lineWidth = 1;
    for (const ring of WORLD_LANDMASSES) {
      const clipped = clipPolygonToHemisphere(ring, viewport, size.width, size.height);
      if (clipped.length < 3) continue;
      ctx.beginPath();
      clipped.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    const hoveredRowIndex = hoverInfo?.feature?.rowIndex ?? null;
    for (const feature of features) {
      if (feature.rowIndex === selectedRowIndex || feature.rowIndex === hoveredRowIndex) continue;
      drawGlobeGeometry(
        ctx,
        feature.geometry,
        viewport,
        size.width,
        size.height,
        mode,
        'default',
        feature.color ?? accent,
        feature.color ? feature.color + '42' : accentSoft,
        featureCenterLonLat(feature, mode),
      );
    }
    if (hoveredRowIndex !== null && hoveredRowIndex !== selectedRowIndex) {
      for (const feature of features) {
        if (feature.rowIndex === hoveredRowIndex) {
          drawGlobeGeometry(
            ctx,
            feature.geometry,
            viewport,
            size.width,
            size.height,
            mode,
            'hovered',
            accent,
            accentSoft,
            featureCenterLonLat(feature, mode),
          );
        }
      }
    }
    if (selectedRowIndex !== null) {
      for (const feature of features) {
        if (feature.rowIndex === selectedRowIndex) {
          drawGlobeGeometry(
            ctx,
            feature.geometry,
            viewport,
            size.width,
            size.height,
            mode,
            'selected',
            accent,
            accentSoft,
            featureCenterLonLat(feature, mode),
          );
        }
      }
    }

    ctx.restore();

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = isLight ? 'rgba(15, 118, 110, 0.35)' : 'rgba(128, 213, 193, 0.32)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.restore();
  }, [features, mode, viewport, size, selectedRowIndex, hoverInfo?.feature?.rowIndex]);

  function handleWheel(event: WheelEvent<HTMLCanvasElement>) {
    if (!interactive) return;
    event.preventDefault();
    const minDim = Math.max(120, Math.min(size.width, size.height));
    const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
    setViewport((prev) => ({
      ...prev,
      radius: Math.max(minDim * 0.28, Math.min(minDim * 14, prev.radius * factor)),
    }));
  }

  const scaleBar = interactive ? computeGlobeScaleBar(viewport) : null;
  const backsideCount = countBacksideFeatures(features, viewport, size.width, size.height, mode);

  return (
    <div
      ref={containerRef}
      className={`postgis-map-canvas-wrap${interactive ? ' interactive' : ''}`}
      style={height ? { height } : undefined}
    >
      <canvas
        ref={canvasRef}
        className="postgis-map-canvas"
        aria-label="Spatial globe canvas"
        tabIndex={interactive ? 0 : undefined}
        onWheel={handleWheel}
        onMouseDown={(event) => {
          if (!interactive || event.button !== 0) return;
          dragRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            originLon: viewport.centerLon,
            originLat: viewport.centerLat,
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
            const degPerPx = 180 / Math.PI / Math.max(40, viewport.radius);
            setViewport((prev) => ({
              ...prev,
              centerLon: normalizeLon(dragRef.current!.originLon - dx * degPerPx),
              centerLat: clampLat(dragRef.current!.originLat + dy * degPerPx),
            }));
            return;
          }
          const hit = findHitFeatureOnGlobe(
            features,
            sx,
            sy,
            viewport,
            size.width,
            size.height,
            mode,
          );
          const geo = unprojectOrthographic(sx, sy, viewport, size.width, size.height);
          const coordsLabel = geo ? `${geo[1].toFixed(2)}°, ${geo[0].toFixed(2)}°` : 'Space';
          setHoverInfo({ feature: hit, coordsLabel });
        }}
        onMouseUp={(event) => {
          if (!interactive || !dragRef.current) return;
          const moved = dragRef.current.moved;
          dragRef.current = null;
          if (!moved) {
            const rect = event.currentTarget.getBoundingClientRect();
            const hit = findHitFeatureOnGlobe(
              features,
              event.clientX - rect.left,
              event.clientY - rect.top,
              viewport,
              size.width,
              size.height,
              mode,
            );
            if (hit) onSelectRow?.(hit.rowIndex, hit.layerIndex);
          }
        }}
        onMouseLeave={() => {
          dragRef.current = null;
          setHoverInfo(null);
        }}
        onDoubleClick={(event) => {
          if (!interactive) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const hit = findHitFeatureOnGlobe(
            features,
            event.clientX - rect.left,
            event.clientY - rect.top,
            viewport,
            size.width,
            size.height,
            mode,
          );
          if (hit && onDoubleClickRow) {
            onDoubleClickRow(hit.rowIndex);
          } else {
            const minDim = Math.max(120, Math.min(size.width, size.height));
            setViewport((prev) => ({
              ...prev,
              radius: Math.min(minDim * 14, prev.radius * 1.5),
            }));
          }
        }}
        onKeyDown={(event) => {
          if (!interactive) return;
          const minDim = Math.max(120, Math.min(size.width, size.height));
          if (event.key === '+' || event.key === '=') {
            event.preventDefault();
            setViewport((prev) => ({
              ...prev,
              radius: Math.min(minDim * 14, prev.radius * 1.35),
            }));
          } else if (event.key === '-' || event.key === '_') {
            event.preventDefault();
            setViewport((prev) => ({
              ...prev,
              radius: Math.max(minDim * 0.28, prev.radius / 1.35),
            }));
          } else if (event.key === '0') {
            event.preventDefault();
            setViewport(fitGlobeToFeatures(features, size.width, size.height, mode));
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
      {backsideCount > 0 && (
        <div className="postgis-globe-backside" title="Drag the globe to rotate">
          {backsideCount} on far side
        </div>
      )}
    </div>
  );
}
