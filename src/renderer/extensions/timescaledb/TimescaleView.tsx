import { useMemo, useState } from 'react';
import type { ExtensionResultViewProps } from '../types';
import { formatStatNumber, parseStatNumber } from '../../grid/gridStats';
import '../extensions-extra.css';

function parseTimestamp(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const normalized = text.includes('T') ? text : text.replace(' ', 'T');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export default function TimescaleView({ statement, rows, onSelectRow }: ExtensionResultViewProps) {
  const timeColumns = useMemo(
    () =>
      statement.columns
        .map((column, index) => ({ column, index }))
        .filter(
          ({ column, index }) =>
            /\b(timestamp|timestamptz|date)\b/i.test(column.dataType ?? '') ||
            rows.slice(0, 20).some((row) => parseTimestamp(row[index]) !== null),
        ),
    [statement.columns, rows],
  );
  const valueColumns = useMemo(
    () =>
      statement.columns
        .map((column, index) => ({ column, index }))
        .filter(({ column, index }) => {
          const type = (column.dataType ?? '').toLowerCase();
          if (/\b(int|numeric|decimal|real|double|float)\b/.test(type)) return true;
          return rows
            .slice(0, 20)
            .some((row) => row[index] != null && parseStatNumber(String(row[index])) !== null);
        }),
    [statement.columns, rows],
  );

  const [timeCol, setTimeCol] = useState(timeColumns[0]?.index ?? 0);
  const [valCol, setValCol] = useState(
    valueColumns[0]?.index ?? Math.min(1, statement.columns.length - 1),
  );

  const points = useMemo(() => {
    const out: { t: number; v: number; label: string; rowIndex: number }[] = [];
    rows.forEach((row, rowIndex) => {
      const t = parseTimestamp(row[timeCol]);
      const v = row[valCol] == null ? null : parseStatNumber(String(row[valCol]));
      if (t !== null && v !== null) {
        out.push({ t, v, label: String(row[timeCol]), rowIndex });
      }
    });
    out.sort((a, b) => a.t - b.t);
    return out;
  }, [rows, timeCol, valCol]);

  const width = 760;
  const height = 280;
  const pad = { top: 18, right: 20, bottom: 42, left: 60 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const minT = points.length ? points[0].t : 0;
  const maxT = points.length ? points[points.length - 1].t : 1;
  const ys = points.map((p) => p.v);
  let minV = ys.length ? Math.min(...ys) : 0;
  let maxV = ys.length ? Math.max(...ys) : 1;
  if (minV === maxV) {
    minV -= 1;
    maxV += 1;
  }

  const sx = (t: number) => pad.left + ((t - minT) / (maxT - minT || 1)) * innerW;
  const sy = (v: number) => pad.top + innerH - ((v - minV) / (maxV - minV || 1)) * innerH;

  return (
    <section className="ext-result-panel" aria-label="TimescaleDB time-series view">
      <div className="ext-result-toolbar">
        <label>
          Time column
          <select
            aria-label="Time-series time column"
            value={timeCol}
            onChange={(event) => setTimeCol(Number(event.target.value))}
          >
            {statement.columns.map((column, index) => (
              <option key={index} value={index}>
                {column.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Metric column
          <select
            aria-label="Time-series metric column"
            value={valCol}
            onChange={(event) => setValCol(Number(event.target.value))}
          >
            {statement.columns.map((column, index) => (
              <option key={index} value={index}>
                {column.name}
              </option>
            ))}
          </select>
        </label>
        <span className="ext-result-meta">
          {points.length.toLocaleString()} time-ordered samples
        </span>
      </div>
      <div className="ext-result-stage">
        {!points.length ? (
          <p className="ext-result-empty">
            Select a timestamp column and a numeric metric column to plot the time series.
          </p>
        ) : (
          <svg
            className="result-chart-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label="TimescaleDB time series plot"
          >
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={height - pad.bottom}
              y2={height - pad.bottom}
              className="chart-axis-line"
            />
            <line
              x1={pad.left}
              x2={pad.left}
              y1={pad.top}
              y2={height - pad.bottom}
              className="chart-axis-line"
            />
            {[minV, (minV + maxV) / 2, maxV].map((tick, index) => (
              <text
                key={index}
                x={pad.left - 8}
                y={sy(tick) + 4}
                textAnchor="end"
                className="chart-axis-text"
              >
                {formatStatNumber(tick)}
              </text>
            ))}
            {points.length > 1 && (
              <polyline
                fill="none"
                className="chart-line"
                points={points.map((point) => `${sx(point.t)},${sy(point.v)}`).join(' ')}
              />
            )}
            {points.slice(0, 400).map((point, index) => (
              <circle
                key={index}
                cx={sx(point.t)}
                cy={sy(point.v)}
                r={3}
                className="chart-point"
                onClick={() => onSelectRow(point.rowIndex)}
              >
                <title>
                  {point.label}: {formatStatNumber(point.v)}
                </title>
              </circle>
            ))}
            <text x={pad.left} y={height - 14} className="chart-axis-text">
              {points[0].label.slice(0, 19)}
            </text>
            <text
              x={width - pad.right}
              y={height - 14}
              textAnchor="end"
              className="chart-axis-text"
            >
              {points[points.length - 1].label.slice(0, 19)}
            </text>
          </svg>
        )}
      </div>
    </section>
  );
}
