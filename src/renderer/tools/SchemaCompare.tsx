import { useEffect, useRef, useState } from 'react';
import { ArrowRight, RefreshCw, X } from 'lucide-react';
import type { Reply } from '../../shared/types';
import type { SchemaSnapshot } from '../../shared/schemaDesign';
import { compareSchemaStructures } from './schemaCompareEngine';
import { nonDestructiveSchemaSelection, selectedSchemaSql } from './schemaDesign';
import { useDialogFocus } from '../components/useDialogFocus';
import { TableComparison, type LoadRows } from './TableComparison';
import './schema-design.css';

export interface SchemaCompareSource {
  id: string;
  name: string;
  schemas?: string[];
  readOnly?: boolean;
}
export interface SchemaCompareProps {
  sources: SchemaCompareSource[];
  initialSourceId?: string;
  onLoad(sourceId: string, schema: string): Promise<Reply<SchemaSnapshot>>;
  onLoadRows: LoadRows;
  onOpenSql(sql: string, targetSourceId: string, targetSchema: string): void;
  onClose(): void;
}
interface ComparedSchemas {
  desired: SchemaSnapshot;
  target: SchemaSnapshot;
  targetId: string;
  sourceName: string;
  targetName: string;
}

export function SchemaCompare(props: SchemaCompareProps) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: props.onClose });
  const [sourceId, setSourceId] = useState(props.initialSourceId ?? props.sources[0]?.id ?? '');
  const [targetId, setTargetId] = useState(
    props.sources.find((source) => source.id !== (props.initialSourceId ?? props.sources[0]?.id))
      ?.id ??
      props.sources[0]?.id ??
      '',
  );
  const [sourceSchema, setSourceSchema] = useState('public'),
    [targetSchema, setTargetSchema] = useState('public');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [compared, setCompared] = useState<ComparedSchemas | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState(false),
    [acknowledged, setAcknowledged] = useState(false);
  const [data, setData] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const source = props.sources.find((source) => source.id === sourceId),
    target = props.sources.find((source) => source.id === targetId);
  const review = compared ? compareSchemaStructures(compared.desired, compared.target) : null;
  const generated = review ? selectedSchemaSql(review.changes, selected) : { sql: '', errors: [] };
  const destructive =
    review?.changes.some((change) => selected.has(change.id) && change.destructive) ?? false;
  function invalidate() {
    setData(false);
    setCompared(null);
    setPreview(false);
    setSelected(new Set());
    setAcknowledged(false);
    setError('');
  }
  async function compare() {
    if (busy || !source || !target || !sourceSchema || !targetSchema) return;
    setBusy(true);
    setError('');
    setData(false);
    setCompared(null);
    setPreview(false);
    setAcknowledged(false);
    const captured = { targetId, sourceName: source.name, targetName: target.name };
    try {
      const [desired, actual] = await Promise.all([
        props.onLoad(sourceId, sourceSchema),
        props.onLoad(targetId, targetSchema),
      ]);
      if (!live.current) return;
      if (!desired.ok || !actual.ok) {
        setError(
          !desired.ok
            ? `Source: ${desired.error.message}`
            : !actual.ok
              ? `Target: ${actual.error.message}`
              : 'Comparison failed.',
        );
        return;
      }
      setCompared({ desired: desired.value, target: actual.value, ...captured });
      setSelected(
        nonDestructiveSchemaSelection(compareSchemaStructures(desired.value, actual.value).changes),
      );
    } catch {
      if (live.current) setError('Could not load both schema snapshots. Try again.');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        className="schema-design-dialog schema-compare-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Compare schemas"
        tabIndex={-1}
        aria-busy={busy}
      >
        <header>
          <div>
            <h2>Compare schemas</h2>
            <p>Read both catalogs to compare structure or inspect table data.</p>
          </div>
          <button
            className="icon-button"
            aria-label="Close schema comparison"
            onClick={props.onClose}
          >
            <X size={16} />
          </button>
        </header>
        <fieldset className="schema-compare-sources" disabled={busy}>
          <div>
            <h3>Source</h3>
            <label>
              Data source
              <select
                aria-label="Desired data source"
                value={sourceId}
                onChange={(event) => {
                  setSourceId(event.target.value);
                  invalidate();
                }}
              >
                {props.sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Schema
              <input
                aria-label="Desired schema"
                value={sourceSchema}
                onChange={(event) => {
                  setSourceSchema(event.target.value);
                  invalidate();
                }}
                list="schema-compare-desired"
              />
            </label>
            <datalist id="schema-compare-desired">
              {source?.schemas?.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
          <ArrowRight size={20} />
          <div>
            <h3>Target</h3>
            <label>
              Data source
              <select
                aria-label="Target data source"
                value={targetId}
                onChange={(event) => {
                  setTargetId(event.target.value);
                  invalidate();
                }}
              >
                {props.sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                    {source.readOnly ? ' · read-only' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Schema
              <input
                aria-label="Target schema"
                value={targetSchema}
                onChange={(event) => {
                  setTargetSchema(event.target.value);
                  invalidate();
                }}
                list="schema-compare-target"
              />
            </label>
            <datalist id="schema-compare-target">
              {target?.schemas?.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
          <button
            className="primary-button"
            disabled={
              !source ||
              !target ||
              !sourceSchema ||
              !targetSchema ||
              (sourceId === targetId && sourceSchema === targetSchema)
            }
            onClick={() => void compare()}
          >
            <RefreshCw size={14} />
            {busy ? 'Reading catalogs…' : compared ? 'Refresh comparison' : 'Compare'}
          </button>
        </fieldset>
        {error && (
          <p role="alert" className="schema-design-error">
            {error}
          </p>
        )}
        {compared && (
          <div className="schema-design-tabs" role="group" aria-label="Comparison mode">
            <button aria-pressed={!data} onClick={() => setData(false)}>
              Structure
            </button>
            <button aria-pressed={data} onClick={() => setData(true)}>
              Table data
            </button>
          </div>
        )}
        <div className="schema-design-content" key={String(data)}>
          {!compared || !review ? (
            <p className="schema-design-empty">
              {busy
                ? 'Reading both schema catalogs using separate read-only connections…'
                : 'Compare columns, indexes and constraints, or select a table to compare its rows.'}
            </p>
          ) : data ? (
            <TableComparison
              {...compared}
              sourceId={sourceId}
              targetReadOnly={target?.readOnly}
              onLoad={props.onLoadRows}
              onOpenSql={props.onOpenSql}
            />
          ) : (
            <>
              <div className="schema-comparison-summary">
                <strong>{review.changes.length} differences</strong>
                <span>
                  {compared.sourceName}.{compared.desired.schema} → {compared.targetName}.
                  {compared.target.schema}
                </span>
                <button onClick={() => setPreview((value) => !value)}>
                  {preview ? 'Choose changes' : 'SQL preview'}
                </button>
              </div>
              {!preview ? (
                <>
                  <div className="schema-change-actions">
                    <button
                      onClick={() => {
                        setSelected(nonDestructiveSchemaSelection(review.changes));
                        setAcknowledged(false);
                      }}
                    >
                      Select non-destructive
                    </button>
                    <button
                      onClick={() => {
                        setSelected(new Set());
                        setAcknowledged(false);
                      }}
                    >
                      Clear selection
                    </button>
                  </div>
                  <div className="schema-change-list">
                    {review.changes.length ? (
                      review.changes.map((change) => (
                        <label
                          key={change.id}
                          className={`schema-change ${change.unsupported ? 'unsupported' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={selected.has(change.id)}
                            disabled={!!change.unsupported}
                            aria-label={`${change.action} ${change.kind} ${change.table}.${change.name}`}
                            onChange={(event) => {
                              setSelected((previous) => {
                                const next = new Set(previous);
                                if (event.target.checked) next.add(change.id);
                                else next.delete(change.id);
                                return next;
                              });
                              setAcknowledged(false);
                            }}
                          />
                          <span className={`schema-change-action ${change.action}`}>
                            {change.action}
                          </span>
                          <span>
                            <strong>
                              {change.table}
                              {change.kind !== 'table' ? `.${change.name}` : ''}
                            </strong>
                            <small>
                              {change.kind}
                              {change.destructive ? ' · destructive / validation required' : ''}
                            </small>
                            {(change.unsupported || change.warning) && (
                              <p>{change.unsupported ?? change.warning}</p>
                            )}
                          </span>
                        </label>
                      ))
                    ) : (
                      <p className="schema-design-empty">
                        No differences in the supported structure. Excluded objects and settings are
                        listed below.
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <section aria-label="Migration SQL preview">
                  <p>
                    This script targets{' '}
                    <strong>
                      {compared.targetName} · {compared.target.schema}
                    </strong>
                    . It is a proposal based on the captured catalogs; review locks, data conversion
                    and external dependencies before executing.
                  </p>
                  {generated.errors.map((error) => (
                    <p key={error} role="alert" className="schema-design-error">
                      {error}
                    </p>
                  ))}
                  <textarea
                    aria-label="Schema migration SQL"
                    value={generated.sql}
                    readOnly
                    spellCheck={false}
                    placeholder="Select supported changes to generate a script."
                  />
                  {destructive && (
                    <label className="schema-destructive-confirm">
                      <input
                        type="checkbox"
                        checked={acknowledged}
                        onChange={(event) => setAcknowledged(event.target.checked)}
                      />
                      I reviewed the destructive changes and validation requirements.
                    </label>
                  )}
                </section>
              )}
              <details className="schema-compare-limitations">
                <summary>Scope and dependencies</summary>
                {review.warnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
                {[compared.desired, compared.target].flatMap((snapshot, at) =>
                  snapshot.tables.flatMap((table) =>
                    table.warnings.map((warning) => (
                      <p key={`${at}:${table.schema}.${table.name}:${warning}`}>
                        {at === 0 ? 'Desired' : 'Target'} · {table.schema}.{table.name}: {warning}
                      </p>
                    )),
                  ),
                )}
                <p>
                  Captured source: {compared.desired.capturedAt}
                  <br />
                  Captured target: {compared.target.capturedAt}
                </p>
              </details>
            </>
          )}
        </div>
        <footer>
          <p>
            {data
              ? 'Read-only comparison · no changes will be applied'
              : target?.readOnly
                ? 'Target is read-only · SQL preview available'
                : 'No changes are executed automatically.'}
          </p>
          <button onClick={props.onClose}>Cancel</button>
          {data ? null : !preview ? (
            <button
              className="primary-button"
              disabled={!selected.size}
              onClick={() => setPreview(true)}
            >
              Review selected SQL
            </button>
          ) : (
            <button
              className="primary-button"
              disabled={
                !generated.sql ||
                !!generated.errors.length ||
                target?.readOnly ||
                (destructive && !acknowledged) ||
                !compared ||
                !props.sources.some((source) => source.id === compared.targetId)
              }
              onClick={() => {
                if (compared)
                  props.onOpenSql(generated.sql, compared.targetId, compared.target.schema);
              }}
            >
              Open migration in console
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
