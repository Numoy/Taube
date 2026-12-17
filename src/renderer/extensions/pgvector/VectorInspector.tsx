import { useMemo } from 'react';
import type { ExtensionInspectorPreviewProps } from '../types';
import { compactNumber, parseEmbedding, peakBins, type Embedding } from './vector';
import './pgvector.css';

export function VectorProfile({ vector }: { vector: Embedding }) {
  const bins = peakBins(vector);
  const amplitude = Math.max(...bins.map(Math.abs)) || 1;
  return (
    <svg
      className="pgvector-profile"
      role="img"
      aria-label="Embedding components above and below zero"
      viewBox={`0 0 ${bins.length} 2`}
      preserveAspectRatio="none"
    >
      <title>Largest absolute component per interval, in dimension order</title>
      <rect x={0} y={0.988} width={bins.length} height={0.024} fill="var(--border)" />
      {bins.map((value, i) => {
        const height = Math.abs(value) / amplitude;
        const start = Math.ceil((i * vector.dimensions) / bins.length) + 1;
        const end = Math.ceil(((i + 1) * vector.dimensions) / bins.length);
        return (
          <rect
            key={i}
            x={i + 0.06}
            y={value > 0 ? 1 - height : 1}
            width={0.88}
            height={height}
            fill={value >= 0 ? 'var(--accent)' : 'var(--warning)'}
          >
            <title>
              {start === end ? `Dimension ${start}` : `Peak in dimensions ${start}–${end}`} ·{' '}
              {compactNumber(value)}
            </title>
          </rect>
        );
      })}
    </svg>
  );
}

export function VectorInspector({ value, column }: ExtensionInspectorPreviewProps) {
  const vector = useMemo(() => parseEmbedding(value), [value]);
  return (
    <div className="pgvector-inspector">
      {vector ? (
        <>
          <div className="pgvector-info">
            <strong>{vector.dimensions} dimensions</strong>
            <span>{vector.values.length} nonzero</span>
            <span>L2 norm {compactNumber(vector.norm)}</span>
          </div>
          <VectorProfile vector={vector} />
        </>
      ) : (
        <span>Cannot read this embedding.</span>
      )}
      <textarea
        aria-label={`${column.name} value`}
        rows={3}
        readOnly
        spellCheck={false}
        value={value}
      />
    </div>
  );
}
