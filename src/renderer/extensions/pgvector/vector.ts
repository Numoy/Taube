export type Metric = 'cosine' | 'l2' | 'inner';

export interface Embedding {
  dimensions: number;
  indices: number[];
  values: number[];
  norm: number;
}

export function isVectorType(type?: string) {
  return /^(?:(?:"(?:[^"]|"")+"|[a-z_][\w$]*)\.)?(?:vector|halfvec|sparsevec)(?:\(\s*\d+\s*\))?$/i.test(
    type?.trim() ?? '',
  );
}

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function parseEmbedding(raw: unknown): Embedding | null {
  if (typeof raw !== 'string' || raw.length > 1_000_000) return null;
  const text = raw.trim();
  const sparse = /^\{([^{}]*)\}\s*\/\s*(\d+)$/.exec(text);
  if (!sparse && !(text.startsWith('[') && text.endsWith(']'))) return null;
  const body = sparse ? sparse[1].trim() : text.slice(1, -1);
  const fields = sparse && !body ? [] : body.split(',', 16_001);
  const dimensions = sparse ? Number(sparse[2]) : fields.length;
  if (fields.length > 16_000 || dimensions < 1 || dimensions > 1_000_000_000) return null;
  const indices: number[] = [];
  const values: number[] = [];
  let previous = -1;
  let squared = 0;
  for (let i = 0; i < fields.length; i++) {
    let index = i;
    let token = fields[i].trim();
    if (sparse) {
      const pair = /^(\d+)\s*:\s*(\S+)$/.exec(token);
      if (!pair) return null;
      index = Number(pair[1]) - 1;
      if (index <= previous || index >= dimensions) return null;
      previous = index;
      token = pair[2];
    }
    if (!numeric.test(token)) return null;
    const value = Number(token);
    if (!Number.isFinite(Math.fround(value))) return null;
    if (value !== 0) {
      indices.push(index);
      values.push(value);
      squared += value * value;
    }
  }
  return { dimensions, indices, values, norm: Math.sqrt(squared) };
}

export function measure(a: Embedding, b: Embedding, metric: Metric): number | null {
  if (a.dimensions !== b.dimensions) return null;
  if (metric === 'cosine' && (!a.norm || !b.norm)) return null;
  let i = 0;
  let j = 0;
  let total = 0;
  while (i < a.values.length || j < b.values.length) {
    const index = Math.min(a.indices[i] ?? Infinity, b.indices[j] ?? Infinity);
    const x = a.indices[i] === index ? a.values[i++] : 0;
    const y = b.indices[j] === index ? b.values[j++] : 0;
    total += metric === 'l2' ? (x - y) ** 2 : x * y;
  }
  if (metric === 'l2') return Math.sqrt(total);
  if (metric === 'inner') return total;
  return Math.min(1, Math.max(-1, total / (a.norm * b.norm)));
}

export function rankNeighbors(
  rows: unknown[][],
  column: number,
  selectedRow: number | null,
  metric: Metric,
) {
  let referenceIndex = selectedRow ?? -1;
  let reference = parseEmbedding(rows[referenceIndex]?.[column]);
  if (!reference) {
    for (let index = 0; index < rows.length; index++) {
      reference = parseEmbedding(rows[index][column]);
      if (reference) {
        referenceIndex = index;
        break;
      }
    }
  }
  if (!reference) return null;
  const neighbors: { index: number; score: number }[] = [];
  const skipped = { missing: 0, dimensions: 0, zero: 0 };
  for (let index = 0; index < rows.length; index++) {
    if (index === referenceIndex) continue;
    const vector = parseEmbedding(rows[index][column]);
    if (!vector) {
      skipped.missing++;
      continue;
    }
    if (vector.dimensions !== reference.dimensions) {
      skipped.dimensions++;
      continue;
    }
    const score = measure(reference, vector, metric);
    if (score === null) skipped.zero++;
    else neighbors.push({ index, score });
  }
  neighbors.sort((a, b) => (metric === 'l2' ? a.score - b.score : b.score - a.score));
  return { reference, referenceIndex, neighbors, skipped };
}

export function peakBins(vector: Embedding) {
  const count = Math.min(80, vector.dimensions);
  const bins: number[] = Array(count).fill(0);
  for (let i = 0; i < vector.values.length; i++) {
    const bin = Math.floor((vector.indices[i] * count) / vector.dimensions);
    if (Math.abs(vector.values[i]) > Math.abs(bins[bin])) bins[bin] = vector.values[i];
  }
  return bins;
}

export function compactNumber(value: number) {
  return String(Number(value.toPrecision(5)));
}
