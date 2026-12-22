import { useMemo, useState } from 'react';
import type { SchemaSnapshot } from '../../shared/schemaDesign';
import type { Reply, StatementResult } from '../../shared/types';
import { compareRows, comparisonKeys, generateTableSyncSql } from './compareTableRows';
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
  targetReadOnly?: boolean;
  onLoad: LoadRows;
  onOpenSql?(sql: string, targetSourceId: string, targetSchema: string): void;
}

function cell(value: unknown) {
  if (value === undefined) return <em>Absent</em>;
  if (value === null) return <em>NULL</em>;
  if (value === '') return <em>Empty string</em>;
  return <code>{String(value)}</code>;
}

function Differences({
  result,
  tableName,
  targetSchema,
  targetId,
  targetReadOnly,
  keyColumns,
  generatedColumns,
  onOpenSql,
}: {
  result: ReturnType<typeof compareRows>;
  tableName: string;
  targetSchema: string;
  targetId: string;
  targetReadOnly?: boolean;
  keyColumns: string[];
  generatedColumns: Set<string>;
  onOpenSql?(sql: string, targetSourceId: string, targetSchema: string): void;
}) {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showSql, setShowSql] = useState(false);
  const [deleteAck, setDeleteAck] = useState(false);
  const { differences, columns, excluded, identical } = result;

  const sync = useMemo(
    () =>
      generateTableSyncSql({
        targetSchema,
        tableName,
        keyColumns,
        columns,
        differences,
        selectedKeys: selected,
        generatedColumns,
      }),
    [targetSchema, tableName, keyColumns, columns, differences, selected, generatedColumns],
  );

  function toggleKey(key: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
    setDeleteAck(false);
  }

  return (
    <>
      <p role="status">
        <strong>{differences.length} differing rows</strong> · {identical} matching ·{' '}
        {columns.length} shared columns
      </p>
      {excluded.length > 0 && (
        <p>Excluded columns found on one side only — {excluded.join(', ')}</p>
      )}
      {differences.length > 0 && (
        <div className="row-comparison-sync-bar">
          <button
            type="button"
            className="subtle-button"
            onClick={() => {
              setSelected(
                new Set(
                  differences.filter((row) => row.kind !== 'Target only').map((row) => row.key),
                ),
              );
              setDeleteAck(false);
            }}
          >
            Select inserts &amp; updates
          </button>
          <button
            type="button"
            className="subtle-button"
            onClick={() => {
              setSelected(new Set(differences.map((row) => row.key)));
              setDeleteAck(false);
            }}
          >
            Select all
          </button>
          <button
            type="button"
            className="subtle-button"
            disabled={!selected.size}
            onClick={() => {
              setSelected(new Set());
              setShowSql(false);
              setDeleteAck(false);
            }}
          >
            Clear selection
          </button>
          <button
            type="button"
            className="subtle-button"
            disabled={!selected.size}
            onClick={() => setShowSql((value) => !value)}
          >
            {showSql ? 'Hide sync SQL' : `Preview sync SQL (${selected.size})`}
          </button>
        </div>
      )}
      {showSql && sync.sql && (
        <section className="row-comparison-sql" aria-label="Row synchronization SQL preview">
          <textarea
            aria-label="Row sync SQL"
            readOnly
            spellCheck={false}
            rows={8}
            value={sync.sql}
          />
          {sync.hasDeletes && (
            <label className="schema-destructive-confirm">
              <input
                type="checkbox"
                checked={deleteAck}
                onChange={(event) => setDeleteAck(event.target.checked)}
              />
              I reviewed the DELETE statements targeting {targetSchema}.{tableName}.
            </label>
          )}
          {onOpenSql && (
            <div className="row-comparison-sql-actions">
              <button
                type="button"
                className="primary-button"
                disabled={targetReadOnly || (sync.hasDeletes && !deleteAck)}
                title={
                  targetReadOnly
                    ? 'Target data source is read-only'
                    : 'Open this script in a new console without executing it'
                }
                onClick={() => onOpenSql(sync.sql, targetId, targetSchema)}
              >
                Open sync SQL in console
              </button>
            </div>
          )}
        </section>
      )}
      {differences.slice(offset, offset + 25).map((row) => (
        <details key={row.key} className="row-difference">
          <summary>
            <input
              type="checkbox"
              aria-label={`Select ${row.kind} ${row.key}`}
              checked={selected.has(row.key)}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => toggleKey(row.key, event.target.checked)}
            />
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

export function TableComparison({
  desired,
  target,
  sourceId,
  targetId,
  targetReadOnly,
  onLoad,
  onOpenSql,
}: Props) {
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
  const targetTable = table ? available.get(table.name) : undefined;
  if (!table || !targetTable)
    return <p className="schema-design-empty">No tables with matching names in these schemas.</p>;
  const keys = comparisonKeys(table, targetTable);
  const key = keys[keyIndex];
  const generatedColumns = new Set(
    targetTable.columns.filter((col) => !!col.generated).map((col) => col.name),
  );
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
          ? 'Reads up to 5,000 visible rows per table in separate read-only snapshots. Compares shared columns as PostgreSQL text. Select differing rows to prepare reviewable sync SQL.'
          : 'No common columns available for matching.'}
      </p>
      {error && (
        <p role="alert" className="schema-design-error">
          {error}
        </p>
      )}
      {result && (
        <Differences
          result={result}
          tableName={table.name}
          targetSchema={target.schema}
          targetId={targetId}
          targetReadOnly={targetReadOnly}
          keyColumns={key}
          generatedColumns={generatedColumns}
          onOpenSql={onOpenSql}
        />
      )}
    </section>
  );
}
