import { useMemo, useState } from 'react';
import { ArrowRightLeft, Copy, PanelRight } from 'lucide-react';
import type { ExtensionResultViewProps } from '../types';
import { compactNumber, isVectorType, rankNeighbors, type Metric } from './vector';
import { VectorProfile } from './VectorInspector';

const metrics: Record<Metric, string> = {
  cosine: 'Cosine similarity',
  l2: 'Euclidean distance',
  inner: 'Inner product',
};

export default function VectorNeighbors({
  statement,
  rows,
  selectedRowIndex,
  onSelectRow,
  onInspectRow,
  onCopyText,
}: ExtensionResultViewProps) {
  const [chosenColumn, setChosenColumn] = useState(-1);
  const [metric, setMetric] = useState<Metric>('cosine');
  const [limit, setLimit] = useState(10);
  const columns = statement.columns.flatMap((column, i) =>
    isVectorType(statement.edit?.columns[i]?.dataType ?? column.dataType) ? [i] : [],
  );
  const column = columns.includes(chosenColumn) ? chosenColumn : columns[0];
  const labelColumn = statement.columns.findIndex(
    (col, i) =>
      !columns.includes(i) && /^(name|title|label|description|text|content)$/i.test(col.name),
  );
  const rowLabel = (index: number) => {
    const name = rows[index][labelColumn];
    return `Row ${index + 1}${name ? ' · ' + String(name).slice(0, 80) : ''}`;
  };
  const ranking = useMemo(
    () => rankNeighbors(rows, column, selectedRowIndex, metric),
    [rows, column, selectedRowIndex, metric],
  );
  const displayed = ranking?.neighbors.slice(0, limit) ?? [];
  const extent =
    metric === 'cosine' ? 1 : Math.max(...displayed.map(({ score }) => Math.abs(score))) || 1;
  const signed = metric !== 'l2';
  const zeroReference = metric === 'cosine' && ranking?.reference.norm === 0;
  return (
    <section className="pgvector-view" aria-label="Vector neighbors">
      <div className="pgvector-toolbar">
        <label>
          Column
          <select
            aria-label="Vector column"
            value={column}
            onChange={(event) => setChosenColumn(Number(event.target.value))}
          >
            {columns.map((i) => (
              <option key={i} value={i}>
                {statement.columns[i].name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Rank by
          <select value={metric} onChange={(event) => setMetric(event.target.value as Metric)}>
            {Object.entries(metrics).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Show
          <select value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
            {[10, 25, 100].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {!ranking ? (
        <p>No readable embeddings on this page.</p>
      ) : (
        <>
          <div className="pgvector-reference">
            <div className="pgvector-reference-info">
              <small>
                Reference · {ranking.reference.dimensions} dimensions · L2 norm{' '}
                {compactNumber(ranking.reference.norm)}
              </small>
              <strong title={rowLabel(ranking.referenceIndex)}>
                {rowLabel(ranking.referenceIndex)}
              </strong>
            </div>
            <VectorProfile vector={ranking.reference} />
            <div className="pgvector-tools">
              {onCopyText && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Copy reference vector"
                  title="Copy reference vector"
                  onClick={() => onCopyText(String(rows[ranking.referenceIndex][column]))}
                >
                  <Copy size={14} />
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label="Inspect reference row"
                title="Inspect reference row"
                onClick={() => onInspectRow(ranking.referenceIndex)}
              >
                <PanelRight size={14} />
              </button>
            </div>
          </div>
          <div className="pgvector-info" role="status">
            <strong>
              {displayed.length} of {ranking.neighbors.length} neighbors
            </strong>
            <span>Current page · {rows.length} rows</span>
            {ranking.skipped.missing > 0 && (
              <span>{ranking.skipped.missing} null or unreadable</span>
            )}
            {ranking.skipped.dimensions > 0 && (
              <span>{ranking.skipped.dimensions} different dimensions</span>
            )}
            {!zeroReference && ranking.skipped.zero > 0 && (
              <span>{ranking.skipped.zero} zero norm</span>
            )}
          </div>
          {zeroReference ? (
            <p>
              Cosine similarity is undefined for a zero vector. Choose Euclidean distance or select
              another row in Table.
            </p>
          ) : !displayed.length ? (
            <p>Include more rows with matching dimensions to compare embeddings.</p>
          ) : (
            <>
              <ol className="pgvector-ranking" aria-label={metrics[metric]}>
                {displayed.map(({ index, score }, i) => {
                  const size = (Math.abs(score) / extent) * (signed ? 50 : 100);
                  return (
                    <li key={index}>
                      <button
                        type="button"
                        title={`Use ${rowLabel(index)} as reference`}
                        aria-label={`Use ${rowLabel(index)} as reference, ${metrics[metric]} ${compactNumber(score)}`}
                        onClick={() => onSelectRow(index)}
                      >
                        <small>{i + 1}</small>
                        <span className="pgvector-label">{rowLabel(index)}</span>
                        <span
                          className={`pgvector-bar${signed ? ' signed' : ''}`}
                          aria-hidden="true"
                        >
                          <span
                            style={{
                              width: size + '%',
                              left: (signed ? 50 : 0) - (score < 0 ? size : 0) + '%',
                              background: score < 0 ? 'var(--warning)' : 'var(--accent)',
                            }}
                          />
                        </span>
                        <span className="pgvector-score">{compactNumber(score)}</span>
                        <ArrowRightLeft size={12} />
                      </button>
                    </li>
                  );
                })}
              </ol>
              <p>
                Choose a neighbor to use it as the reference.{' '}
                {metric === 'l2' ? 'Smaller distances are closer.' : 'Higher scores are closer.'}
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}
