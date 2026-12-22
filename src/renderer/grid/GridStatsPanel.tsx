import { useMemo } from 'react';
import { X } from 'lucide-react';
import type { StatementResult } from '../../shared/types';
import type { GridDisplayRow, GridDraft } from './gridDrafts';
import { computeColumnStats, formatStatNumber } from './gridStats';
import './grid-stats.css';

interface GridStatsPanelProps {
  statement: StatementResult;
  rows: GridDisplayRow[];
  draft: GridDraft;
  selectedColumnIndex: number;
  onSelectColumn(index: number): void;
  onClose(): void;
}

export function GridStatsPanel({
  statement,
  rows,
  draft,
  selectedColumnIndex,
  onSelectColumn,
  onClose,
}: GridStatsPanelProps) {
  const safeIndex =
    selectedColumnIndex >= 0 && selectedColumnIndex < statement.columns.length
      ? selectedColumnIndex
      : 0;
  const stats = useMemo(
    () => computeColumnStats(statement, rows, draft, safeIndex),
    [statement, rows, draft, safeIndex],
  );

  return (
    <aside className="grid-stats-panel" aria-label="Column statistics">
      <header className="grid-stats-header">
        <strong>Column stats</strong>
        <button
          type="button"
          className="icon-button"
          aria-label="Close column statistics"
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </header>
      <div className="grid-stats-body">
        <label className="grid-stats-picker">
          <span>Column</span>
          <select
            aria-label="Statistics column"
            value={safeIndex}
            onChange={(event) => onSelectColumn(Number(event.target.value))}
          >
            {statement.columns.map((column, index) => (
              <option key={`${column.name}-${index}`} value={index}>
                {column.name}
                {column.dataType ? ` (${column.dataType})` : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="grid-stats-scope">
          Computed on {stats.total.toLocaleString()} loaded row{stats.total === 1 ? '' : 's'}.
        </p>
        <dl className="grid-stats-metrics">
          <div>
            <dt>Non-null</dt>
            <dd>{stats.nonNull.toLocaleString()}</dd>
          </div>
          <div>
            <dt>NULL</dt>
            <dd>
              {stats.nullCount.toLocaleString()} ({stats.nullPercent.toFixed(1)}%)
            </dd>
          </div>
          <div>
            <dt>Distinct</dt>
            <dd>{stats.distinctCount.toLocaleString()}</dd>
          </div>
          {stats.minLength !== null && stats.maxLength !== null && (
            <div>
              <dt>Text length</dt>
              <dd>
                {stats.minLength}–{stats.maxLength}
              </dd>
            </div>
          )}
          {stats.numericCount > 0 && (
            <>
              <div>
                <dt>Min</dt>
                <dd>{formatStatNumber(stats.min!)}</dd>
              </div>
              <div>
                <dt>Max</dt>
                <dd>{formatStatNumber(stats.max!)}</dd>
              </div>
              <div>
                <dt>Sum</dt>
                <dd>{formatStatNumber(stats.sum!)}</dd>
              </div>
              <div>
                <dt>Mean</dt>
                <dd>{formatStatNumber(stats.mean!)}</dd>
              </div>
              <div>
                <dt>Median</dt>
                <dd>{formatStatNumber(stats.median!)}</dd>
              </div>
            </>
          )}
        </dl>
        {stats.topValues.length > 0 && (
          <section className="grid-stats-distribution" aria-label="Top values">
            <h4>Top values</h4>
            <ul>
              {stats.topValues.map((item) => (
                <li key={item.value}>
                  <div className="grid-stats-value-row">
                    <span className="grid-stats-value-label" title={item.value}>
                      {item.value === '' ? '(empty string)' : item.value}
                    </span>
                    <span className="grid-stats-value-count">
                      {item.count.toLocaleString()} ({item.percent.toFixed(0)}%)
                    </span>
                  </div>
                  <div className="grid-stats-bar-track" aria-hidden="true">
                    <div
                      className="grid-stats-bar-fill"
                      style={{ width: `${Math.max(4, Math.min(100, item.percent))}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}
