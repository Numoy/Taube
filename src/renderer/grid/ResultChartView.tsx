import { useMemo, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import type { StatementResult } from '../../shared/types';
import {
  buildChartSeries,
  classifyChartColumns,
  type ChartAggregation,
  type ChartKind,
} from './chartData';
import { formatStatNumber } from './gridStats';
import './result-chart.css';

interface ResultChartViewProps {
  statement: StatementResult;
  rows: unknown[][];
  onSelectRow?(displayIndex: number): void;
  onCopyText?(text: string): void;
}

const WIDTH = 760;
const HEIGHT = 320;
const MARGIN = { top: 20, right: 24, bottom: 52, left: 64 };

export function ResultChartView({
  statement,
  rows,
  onSelectRow,
  onCopyText,
}: ResultChartViewProps) {
  const classification = useMemo(() => classifyChartColumns(statement, rows), [statement, rows]);
  const [kind, setKind] = useState<ChartKind>('bar');
  const [xColumn, setXColumn] = useState<number>(classification.defaultX);
  const [yColumn, setYColumn] = useState<number>(classification.defaultY);
  const [aggregation, setAggregation] = useState<ChartAggregation>('none');
  const [hovered, setHovered] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const safeX = xColumn < statement.columns.length ? xColumn : 0;
  const safeY = yColumn < statement.columns.length ? yColumn : 0;
  const series = useMemo(
    () =>
      buildChartSeries({
        statement,
        rows,
        kind,
        xColumn: safeX,
        yColumn: safeY,
        aggregation,
      }),
    [statement, rows, kind, safeX, safeY, aggregation],
  );

  const innerW = WIDTH - MARGIN.left - MARGIN.right;
  const innerH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const scaleX = (value: number) =>
    MARGIN.left + ((value - series.minX) / (series.maxX - series.minX || 1)) * innerW;
  const scaleY = (value: number) =>
    MARGIN.top + innerH - ((value - series.minY) / (series.maxY - series.minY || 1)) * innerH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => series.minY + t * (series.maxY - series.minY));
  const barWidth =
    series.points.length > 0 ? Math.max(4, Math.min(48, innerW / series.points.length - 4)) : 16;
  const zeroY = scaleY(Math.max(series.minY, Math.min(series.maxY, 0)));
  const activePoint = hovered !== null ? series.points[hovered] : null;

  function copySvg() {
    if (!svgRef.current || !onCopyText) return;
    onCopyText(new XMLSerializer().serializeToString(svgRef.current));
  }

  return (
    <section className="result-chart-view" aria-label="Result chart view">
      <div className="result-chart-controls">
        <label>
          Chart
          <select
            aria-label="Chart type"
            value={kind}
            onChange={(event) => setKind(event.target.value as ChartKind)}
          >
            <option value="bar">Bar</option>
            <option value="line">Line</option>
            <option value="scatter">Scatter</option>
            <option value="histogram">Histogram</option>
          </select>
        </label>
        {kind !== 'histogram' && (
          <label>
            X axis
            <select
              aria-label="Chart X column"
              value={safeX}
              onChange={(event) => setXColumn(Number(event.target.value))}
            >
              {statement.columns.map((column, index) => (
                <option key={`${column.name}-${index}`} value={index}>
                  {column.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {kind === 'histogram' ? 'Value column' : 'Y axis'}
          <select
            aria-label="Chart Y column"
            value={safeY}
            onChange={(event) => setYColumn(Number(event.target.value))}
          >
            {statement.columns.map((column, index) => (
              <option key={`${column.name}-${index}`} value={index}>
                {column.name}
              </option>
            ))}
          </select>
        </label>
        {(kind === 'bar' || kind === 'line') && (
          <label>
            Aggregate
            <select
              aria-label="Chart aggregation"
              value={aggregation}
              onChange={(event) => setAggregation(event.target.value as ChartAggregation)}
            >
              <option value="none">None (row order)</option>
              <option value="sum">Sum by X</option>
              <option value="avg">Average by X</option>
              <option value="count">Count by X</option>
            </select>
          </label>
        )}
        <span className="result-chart-meta">
          {series.points.length.toLocaleString()} point{series.points.length === 1 ? '' : 's'}
          {series.skipped > 0 ? ` · ${series.skipped.toLocaleString()} skipped` : ''}
        </span>
        {onCopyText && (
          <button
            type="button"
            className="subtle-button"
            disabled={!series.points.length}
            onClick={copySvg}
          >
            <Copy size={13} />
            Copy SVG
          </button>
        )}
      </div>
      <div className="result-chart-stage">
        {!series.points.length ? (
          <div className="result-chart-empty">
            No numeric data available for the selected columns. Choose a numeric column or switch
            aggregation to Count by X.
          </div>
        ) : (
          <>
            <svg
              ref={svgRef}
              className="result-chart-svg"
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              role="img"
              aria-label={`${kind} chart of ${series.yLabel} by ${series.xLabel}`}
            >
              {yTicks.map((tick, index) => {
                const y = scaleY(tick);
                return (
                  <g key={index}>
                    <line
                      x1={MARGIN.left}
                      x2={WIDTH - MARGIN.right}
                      y1={y}
                      y2={y}
                      className="chart-grid-line"
                    />
                    <text
                      x={MARGIN.left - 8}
                      y={y + 4}
                      textAnchor="end"
                      className="chart-axis-text"
                    >
                      {formatStatNumber(tick)}
                    </text>
                  </g>
                );
              })}
              <line
                x1={MARGIN.left}
                x2={WIDTH - MARGIN.right}
                y1={HEIGHT - MARGIN.bottom}
                y2={HEIGHT - MARGIN.bottom}
                className="chart-axis-line"
              />
              <line
                x1={MARGIN.left}
                x2={MARGIN.left}
                y1={MARGIN.top}
                y2={HEIGHT - MARGIN.bottom}
                className="chart-axis-line"
              />
              {(kind === 'bar' || kind === 'histogram') &&
                series.points.map((point, index) => {
                  const slot = innerW / series.points.length;
                  const x = MARGIN.left + index * slot + (slot - barWidth) / 2;
                  const yVal = scaleY(point.y);
                  const top = Math.min(yVal, zeroY);
                  const h = Math.max(1, Math.abs(zeroY - yVal));
                  return (
                    <rect
                      key={index}
                      x={x}
                      y={top}
                      width={barWidth}
                      height={h}
                      rx={2}
                      className={hovered === index ? 'chart-bar active' : 'chart-bar'}
                      onMouseEnter={() => setHovered(index)}
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        if (point.rowIndex !== null) onSelectRow?.(point.rowIndex);
                      }}
                    />
                  );
                })}
              {kind === 'line' && series.points.length > 1 && (
                <polyline
                  fill="none"
                  className="chart-line"
                  points={series.points
                    .map((point, index) => {
                      const x =
                        MARGIN.left + (index / Math.max(1, series.points.length - 1)) * innerW;
                      return `${x},${scaleY(point.y)}`;
                    })
                    .join(' ')}
                />
              )}
              {(kind === 'line' || kind === 'scatter') &&
                series.points.map((point, index) => {
                  const cx =
                    kind === 'scatter'
                      ? scaleX(point.x)
                      : MARGIN.left + (index / Math.max(1, series.points.length - 1)) * innerW;
                  const cy = scaleY(point.y);
                  return (
                    <circle
                      key={index}
                      cx={cx}
                      cy={cy}
                      r={hovered === index ? 5 : 3.5}
                      className={hovered === index ? 'chart-point active' : 'chart-point'}
                      onMouseEnter={() => setHovered(index)}
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        if (point.rowIndex !== null) onSelectRow?.(point.rowIndex);
                      }}
                    />
                  );
                })}
              {series.points
                .filter((_, index) => {
                  const step = Math.max(1, Math.ceil(series.points.length / 8));
                  return index % step === 0 || index === series.points.length - 1;
                })
                .map((point) => {
                  const index = series.points.indexOf(point);
                  const x =
                    kind === 'scatter'
                      ? scaleX(point.x)
                      : kind === 'line'
                        ? MARGIN.left + (index / Math.max(1, series.points.length - 1)) * innerW
                        : MARGIN.left + (index + 0.5) * (innerW / series.points.length);
                  const shortLabel =
                    point.label.length > 14 ? `${point.label.slice(0, 13)}…` : point.label;
                  return (
                    <text
                      key={`${index}-${point.label}`}
                      x={x}
                      y={HEIGHT - MARGIN.bottom + 16}
                      textAnchor="middle"
                      className="chart-axis-text"
                    >
                      {shortLabel}
                    </text>
                  );
                })}
              <text
                x={MARGIN.left + innerW / 2}
                y={HEIGHT - 10}
                textAnchor="middle"
                className="chart-axis-title"
              >
                {series.xLabel}
              </text>
              <text
                x={14}
                y={MARGIN.top + innerH / 2}
                textAnchor="middle"
                transform={`rotate(-90 14 ${MARGIN.top + innerH / 2})`}
                className="chart-axis-title"
              >
                {series.yLabel}
              </text>
            </svg>
            {activePoint && (
              <div className="result-chart-tooltip" role="status">
                <strong>{activePoint.label}</strong> · {series.yLabel}:{' '}
                {formatStatNumber(activePoint.y)}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
