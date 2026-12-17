import { Copy, PencilLine, Undo2 } from 'lucide-react';
import type { ResultColumn } from '../../../shared/types';
import type { LegendEntry, MapLayer } from './mapLayers';
import { sketchGeometry, type Sketch, type SketchKind } from './mapSketch';
import { formatWkt } from './wkt';

interface ToolsProps {
  columns: ResultColumn[];
  layers: MapLayer[];
  visible: MapLayer[];
  colorColumn: number | null;
  legend: LegendEntry[];
  srid: number | null;
  sketch: Sketch | null;
  filtered: boolean;
  canDraw: boolean;
  onLayerChange(indices: number[]): void;
  onColorChange(column: number | null): void;
  onSketchChange(value: Sketch | null): void;
  onFilter(): void;
  onCopyText?(text: string): void;
}

const instructions: Record<SketchKind, string> = {
  Point: 'Click the map to place a point.',
  Line: 'Click at least two points along the line.',
  Polygon: 'Click at least three corners. The ring closes automatically.',
  'Filter box': 'Click opposite corners. Only shapes fully inside the box will appear on this map.',
};

export function PostgisMapTools({
  columns,
  layers,
  visible,
  colorColumn,
  legend,
  srid,
  sketch,
  filtered,
  canDraw,
  onLayerChange,
  onColorChange,
  onSketchChange,
  onFilter,
  onCopyText,
}: ToolsProps) {
  const shape = sketch && sketchGeometry(sketch, srid);
  const indices = visible.map((c) => c.index);
  return (
    <aside className="postgis-map-tools" aria-label="Map tools">
      {layers.length > 1 && (
        <section>
          <strong>Layers</strong>
          {layers.map(({ name, index }) => (
            <label key={index}>
              <input
                type="checkbox"
                checked={indices.includes(index)}
                disabled={indices.length === 1 && indices.includes(index)}
                onChange={(event) =>
                  onLayerChange(
                    event.target.checked ? [...indices, index] : indices.filter((i) => i !== index),
                  )
                }
              />
              <span title={name}>{name}</span>
            </label>
          ))}
        </section>
      )}
      <section>
        <label className="postgis-map-control">
          Color by
          <select
            aria-label="Color by"
            value={colorColumn ?? ''}
            onChange={(event) =>
              onColorChange(event.target.value === '' ? null : Number(event.target.value))
            }
          >
            <option value="">Layer</option>
            {columns.map(
              ({ name }, index) =>
                !layers.some((layer) => layer.index === index) && (
                  <option key={index} value={index}>
                    {name}
                  </option>
                ),
            )}
          </select>
        </label>
        <ul aria-label="Map legend">
          {legend.map(({ label, color, count }, index) => (
            <li key={index}>
              <i style={{ backgroundColor: color }} />
              <span title={label}>{label}</span>
              <small>{count.toLocaleString()}</small>
            </li>
          ))}
        </ul>
      </section>
      {canDraw ? (
        <section>
          <label className="postgis-map-control">
            <PencilLine size={13} />
            Draw
            <select
              aria-label="Drawing tool"
              value={sketch?.kind ?? ''}
              onChange={(event) =>
                onSketchChange(
                  event.target.value
                    ? { kind: event.target.value as SketchKind, points: [] }
                    : null,
                )
              }
            >
              <option value="">Off</option>
              {Object.keys(instructions).map((kind) => (
                <option key={kind}>{kind}</option>
              ))}
            </select>
          </label>
          {sketch && (
            <>
              <span>{instructions[sketch.kind]}</span>
              <div className="postgis-drawing-actions">
                <button
                  type="button"
                  className="subtle-button"
                  disabled={!sketch.points.length}
                  onClick={() => onSketchChange({ ...sketch, points: sketch.points.slice(0, -1) })}
                >
                  <Undo2 size={12} />
                  Undo
                </button>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() => onSketchChange(null)}
                >
                  Clear
                </button>
              </div>
              {sketch.kind === 'Filter box' && (
                <button
                  type="button"
                  className="subtle-button"
                  disabled={!shape}
                  onClick={onFilter}
                >
                  Filter loaded shapes
                </button>
              )}
              {shape && onCopyText && (
                <>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => onCopyText(formatWkt(shape, { includeSrid: true }))}
                  >
                    <Copy size={12} />
                    Copy {srid ? 'EWKT' : 'WKT'}
                  </button>
                  <span>
                    {srid ? `SRID ${srid} · ` : ''}Paste into a spatial cell to stage an edit.
                  </span>
                </>
              )}
            </>
          )}
          {!sketch && !filtered && (
            <span>Draw a shape or use a filter box to narrow the visible results.</span>
          )}
        </section>
      ) : (
        <section>Use the 2D map to draw and filter shapes.</section>
      )}
    </aside>
  );
}
