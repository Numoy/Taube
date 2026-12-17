import { useState } from 'react';
import type { SchemaSnapshot } from '../../shared/schemaDesign';
import type { Reply, StatementResult } from '../../shared/types';
import { compareRows, comparisonKeys } from './compareTableRows';
import './table-comparison.css';

export type LoadRows = (
  sourceId: string,
  schema: string,
  table: string,
) => Promise<Reply<StatementResult>>;

interface Props {
  desired: SchemaSnapshot;
  target: SchemaSnapshot;
  sourceId: string;
  targetId: string;
  onLoad: LoadRows;
}

function cell(value: unknown) {
  if (value === undefined) return <em>Absent</em>;
  if (value === null) return <em>NULL</em>;
  if (value === '') return <em>Empty string</em>;
  return <code>{String(value)}</code>;
}

function Differences({ result }: { result: ReturnType<typeof compareRows> }) {
  const [offset, setOffset] = useState(0);
  const { differences, columns, excluded, identical } = result;
  return (
    <>
      <p role="status">
        <strong>{differences.length} differing rows</strong> · {identical} matching ·{' '}
        {columns.length} shared columns
      </p>
      {excluded.length > 0 && (
        <p>Excluded columns found on one side only — {excluded.join(', ')}</p>
      )}
      {differences.slice(offset, offset + 25).map((row) => (
        <details key={row.key} className="row-difference">
          <summary>
            <strong>{row.kind}</strong> <code>{row.key}</code>
          </summary>
          <table>
            <thead>
              <tr>
                <th>Column</th>
                <th>Source</th>
                <th>Target</th>
              </tr>
            </thead>
            <tbody>
              {columns.map(
                (col) =>
                  row.source?.[col.source] !== row.target?.[col.target] && (
                    <tr key={col.name}>
                      <th>{col.name}</th>
                      <td>{cell(row.source?.[col.source])}</td>
                      <td>{cell(row.target?.[col.target])}</td>
                    </tr>
                  ),
              )}
            </tbody>
          </table>
        </details>
      ))}
      {differences.length > 25 && (
        <div className="row-comparison-pages">
          <button disabled={offset === 0} onClick={() => setOffset(offset - 25)}>
            Previous
          </button>
          {offset + 1}–{Math.min(offset + 25, differences.length)} of {differences.length}
          <button
            disabled={offset + 25 >= differences.length}
            onClick={() => setOffset(offset + 25)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}

export function TableComparison({ desired, target, sourceId, targetId, onLoad }: Props) {
  const available = new Map(
    target.tables.filter((t) => t.kind === 'r' || t.kind === 'p').map((t) => [t.name, t]),
  );
  const tables = desired.tables.filter(
    (t) => (t.kind === 'r' || t.kind === 'p') && available.has(t.name),
  );
  const [tableName, setTableName] = useState(tables[0]?.name);
  const [keyIndex, setKeyIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ReturnType<typeof compareRows>>();
  const table = tables.find((t) => t.name === tableName);
  if (!table)
    return <p className="schema-design-empty">No tables with matching names in these schemas.</p>;
  const keys = comparisonKeys(table, available.get(table.name)!);
  const key = keys[keyIndex];
  function reset() {
    setResult(undefined);
    setError('');
  }
  async function compare() {
    reset();
    setBusy(true);
    try {
      const [sourceRows, targetRows] = await Promise.all([
        onLoad(sourceId, desired.schema, tableName),
        onLoad(targetId, target.schema, tableName),
      ]);
      if (!sourceRows.ok) throw new Error('Source: ' + sourceRows.error.message);
      if (!targetRows.ok) throw new Error('Target: ' + targetRows.error.message);
      setResult(compareRows(sourceRows.value, targetRows.value, key));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the selected tables.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Compare table data">
      <fieldset className="row-comparison-controls" disabled={busy}>
        <label>
          Table
          <select
            value={tableName}
            onChange={(event) => {
              setTableName(event.target.value);
              setKeyIndex(0);
              reset();
            }}
          >
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Unique key
          <select
            value={keyIndex}
            onChange={(event) => {
              setKeyIndex(Number(event.target.value));
              reset();
            }}
          >
            {keys.map((k, index) => (
              <option key={index} value={index}>
                {k.join(', ')}
              </option>
            ))}
          </select>
        </label>
        <button className="primary-button" disabled={!key} onClick={() => void compare()}>
          {busy ? 'Reading rows…' : 'Compare rows'}
        </button>
      </fieldset>
      <p>
        {key
          ? 'Reads up to 5,000 visible rows per table in separate read-only snapshots. Compares shared columns as PostgreSQL text. Only differences are shown.'
          : 'No common columns available for matching.'}
      </p>
      {error && (
        <p role="alert" className="schema-design-error">
          {error}
        </p>
      )}
      {result && <Differences result={result} />}
    </section>
  );
}
