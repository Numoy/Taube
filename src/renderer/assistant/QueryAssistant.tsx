import { useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Database, LoaderCircle, Sparkles } from 'lucide-react';
import type {
  AssistantMode,
  AssistantStatus,
  QueryAssistantRequest,
  QuerySuggestion,
  Reply,
  SchemaInfo,
} from '../../shared/types';
import { api } from '../api';
import { applyAssistantChanges, assistantChanges } from './assistantReview';
import { AssistantDiff } from './AssistantDiff';
import type { BackgroundJobsStore, JobOrigin } from '../app/backgroundJobs';
import './query-assistant.css';

export function assistantRequest(
  prompt: string,
  schema: SchemaInfo | null,
  selected: Set<string>,
  currentSql: string | null,
  connectionId: string | null = null,
  automatic = true,
  mode: AssistantMode = 'generate',
  errorContext?: string | null,
): QueryAssistantRequest {
  const tables = automatic
    ? []
    : (schema?.tables.filter((table) => selected.has(JSON.stringify([table.schema, table.name]))) ??
      []);
  const has = (schema: string, table: string) =>
    tables.some((value) => value.schema === schema && value.name === table);
  return {
    automatic,
    prompt,
    tables,
    foreignKeys:
      schema?.foreignKeys?.filter(
        (key) => has(key.schema, key.table) && has(key.referencedSchema, key.referencedTable),
      ) ?? [],
    currentSql,
    connectionId,
    searchPath: schema?.searchPath ?? [],
    ...(mode === 'generate' ? {} : { mode }),
    ...(mode === 'fix' && errorContext ? { errorContext } : {}),
  };
}

export function QueryAssistant({
  schema,
  currentSql,
  sourceName,
  sourceSelected,
  connectionId,
  initialMode = 'generate',
  selectionLabel = 'Current SQL draft',
  errorContext,
  activity,
  activityOrigin,
  onBackground,
  onConnect,
  onClose,
  onApply,
  onReplace,
}: {
  schema: SchemaInfo | null;
  currentSql: string;
  sourceName: string;
  sourceSelected: boolean;
  connectionId: string | null;
  initialMode?: AssistantMode;
  selectionLabel?: string;
  errorContext?: string | null;
  activity?: BackgroundJobsStore;
  activityOrigin?: JobOrigin;
  onBackground?(): void;
  onConnect(): Promise<Reply<void>>;
  onClose(): void;
  onApply(sql: string): string | undefined;
  onReplace?(sql: string): string | undefined;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [modelId, setModelId] = useState(() => {
    try {
      return localStorage.getItem('birdsql-local-model') ?? '';
    } catch {
      return '';
    }
  });
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<AssistantMode>(initialMode);
  const [automatic, setAutomatic] = useState(true);
  const [selected, setSelected] = useState(
    () =>
      new Set(
        schema?.tables.length &&
          schema.tables.length <= 24 &&
          schema.tables.reduce((count, table) => count + table.columns.length, 0) <= 400
          ? schema.tables.map((table) => JSON.stringify([table.schema, table.name]))
          : [],
      ),
  );
  const [contextOpen, setContextOpen] = useState(!selected.size);
  const [search, setSearch] = useState('');
  const [includeSql, setIncludeSql] = useState(initialMode !== 'generate');
  const [suggestion, setSuggestion] = useState<QuerySuggestion | null>(null);
  const [accepted, setAccepted] = useState(new Set<string>());
  const [error, setError] = useState('');
  const [operation, setOperation] = useState<'download' | 'generate' | 'remove' | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [connectingSource, setConnectingSource] = useState(false);
  const connectionPending = useRef(false);
  const pending = useRef<string | null>(null);
  const canceled = useRef(false);
  const alive = useRef(true);
  const backgrounding = useRef(false);
  const model = status?.models.find((model) => model.id === modelId);
  const needsConnection = mode !== 'explain' && sourceSelected && !connectionId;
  const busy = operation !== null || connectingSource;
  const contextError =
    mode !== 'generate' && !currentSql.trim()
      ? 'Select SQL or open a SQL draft before using this action.'
      : mode === 'fix' && !errorContext
        ? 'Fix SQL requires a captured database error. Execute the query and choose Fix error from that console.'
        : needsConnection
          ? `Connect to this data source (${sourceName}) to discover and check its tables and columns. Your request stays here.`
          : !automatic && schema?.tables.length && !selected.size
            ? 'Select the tables this query needs before generating SQL.'
            : '';
  const effectivePrompt =
    prompt.trim() ||
    (mode === 'explain'
      ? 'Explain this SQL and any important caveats.'
      : mode === 'fix'
        ? 'Fix the SQL using the included database diagnostic.'
        : '');
  const reviewing = mode === 'fix' || mode === 'modify';
  const changes = useMemo(
    () => (suggestion && reviewing ? assistantChanges(currentSql, suggestion.sql) : []),
    [suggestion, currentSql, reviewing],
  );
  const preview =
    suggestion && reviewing
      ? applyAssistantChanges(currentSql, changes, accepted)
      : (suggestion?.sql ?? '');
  const partial = reviewing && accepted.size !== changes.length;
  useEffect(() => {
    setSuggestion(null);
    if (connectionId) setError('');
  }, [connectionId]);
  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    let stop: (() => void) | undefined;
    void listen<AssistantStatus>('assistant-status', (event) => {
      if (alive.current) setStatus(event.payload);
    })
      .then((value) => {
        if (alive.current) stop = value;
        else value();
      })
      .catch(() => {
        if (alive.current)
          setError('Local model progress could not be connected. Reopen the assistant to retry.');
      });
    void api.assistantStatus().then((reply) => {
      if (!alive.current) return;
      if (!reply.ok) {
        setError(reply.error.message);
        return;
      }
      setStatus(reply.value);
      setModelId((current) =>
        reply.value.models.some((model) => model.id === current)
          ? current
          : (reply.value.models.find((model) => model.ready)?.id ??
            (reply.value.memoryGB >= 16 ? 'qwen-coder-7b' : 'qwen-coder-compact')),
      );
    });
    return () => {
      alive.current = false;
      stop?.();
      if (pending.current && !backgrounding.current) void api.cancelAssistant(pending.current);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  async function perform(kind: 'download' | 'generate' | 'remove') {
    if (
      !model ||
      pending.current ||
      connectionPending.current ||
      (kind === 'generate' && contextError)
    )
      return;
    const id = crypto.randomUUID();
    pending.current = id;
    canceled.current = false;
    setOperation(kind);
    setCanceling(false);
    setError('');
    if (kind === 'generate') setSuggestion(null);
    let stopProgress: (() => void) | undefined;
    const job =
      kind === 'download' && activity && activityOrigin
        ? activity.begin({
            id,
            kind: 'model',
            label: `Download ${model.label}`,
            origin: activityOrigin,
            cancel: async () => {
              const reply = await api.cancelAssistant(id);
              if (!reply.ok) throw new Error(reply.error.message);
              return true;
            },
          })
        : null;
    if (job && activity) {
      activity.update(job, {
        phase: 'Downloading model',
        bytes: model.downloaded,
        total: model.bytes,
      });
      try {
        stopProgress = await listen<AssistantStatus>('assistant-status', (event) => {
          const progress = event.payload.models.find((item) => item.id === model.id);
          if (progress)
            activity.update(job, {
              bytes: progress.downloaded,
              total: progress.bytes,
              phase: progress.phase === 'verifying' ? 'Verifying model' : 'Downloading model',
            });
        });
      } catch {
        activity.update(job, { phase: 'Downloading model; progress unavailable' });
      }
      if (!alive.current) {
        stopProgress?.();
        activity.canceled(job);
        pending.current = null;
        return;
      }
    }
    try {
      const reply =
        kind === 'download'
          ? await api.downloadAssistantModel(id, model.id)
          : kind === 'remove'
            ? await api.removeAssistantModel(id, model.id)
            : await api.generateQuery(
                id,
                model.id,
                assistantRequest(
                  effectivePrompt,
                  mode === 'explain' && !connectionId ? null : schema,
                  selected,
                  includeSql || mode !== 'generate' ? currentSql : null,
                  connectionId,
                  automatic,
                  mode,
                  errorContext,
                ),
              );
      if (job && activity) {
        if (reply.ok)
          activity.finish(job, { detail: 'Model downloaded and verified. Available offline.' });
        else if (canceled.current) activity.canceled(job);
        else activity.fail(job, reply.error.message);
      }
      if (!alive.current || pending.current !== id) return;
      if (canceled.current && kind === 'generate') setError('Generation canceled.');
      else if (!reply.ok)
        setError(
          [
            reply.error.message,
            reply.error.code ? `(${reply.error.code})` : null,
            reply.error.detail,
            reply.error.hint,
          ]
            .filter(Boolean)
            .join(' '),
        );
      else if (kind === 'generate') {
        const value = reply.value as QuerySuggestion;
        if (mode === 'explain' && !value.explanation?.trim())
          setError('The model did not return an explanation. Try a shorter SQL selection.');
        else {
          setSuggestion(value);
          setAccepted(
            new Set(
              reviewing ? assistantChanges(currentSql, value.sql).map((change) => change.id) : [],
            ),
          );
        }
      }
      const fresh = await api.assistantStatus();
      if (alive.current && fresh.ok) setStatus(fresh.value);
    } catch (failure) {
      const message =
        failure instanceof Error ? failure.message : 'The assistant request could not finish.';
      if (job && activity) activity.fail(job, message);
      if (alive.current && pending.current === id) setError(message);
    } finally {
      stopProgress?.();
      if (pending.current === id) {
        pending.current = null;
        if (alive.current) {
          setOperation(null);
          setCanceling(false);
        }
      }
    }
  }
  async function connectSource() {
    if (pending.current || connectionPending.current) return;
    connectionPending.current = true;
    setConnectingSource(true);
    setError('');
    setSuggestion(null);
    try {
      const reply = await onConnect();
      if (alive.current && !reply.ok)
        setError(
          [reply.error.message, reply.error.code ? `(${reply.error.code})` : null]
            .filter(Boolean)
            .join(' '),
        );
    } catch {
      if (alive.current)
        setError(
          'The connection could not be completed. Your request is unchanged; try connecting again.',
        );
    } finally {
      connectionPending.current = false;
      if (alive.current) setConnectingSource(false);
    }
  }
  async function cancel() {
    if (!pending.current) return;
    canceled.current = true;
    setCanceling(true);
    const reply = await api.cancelAssistant(pending.current);
    if (alive.current && !reply.ok) {
      setError(reply.error.message);
      setCanceling(false);
    }
  }
  function changeModel(value: string) {
    setModelId(value);
    try {
      localStorage.setItem('birdsql-local-model', value);
    } catch {}
    setSuggestion(null);
    setError('');
  }
  function changeMode(value: AssistantMode) {
    setMode(value);
    setIncludeSql(value !== 'generate');
    setSuggestion(null);
    setError('');
  }
  const filtered =
    schema?.tables.filter((table) =>
      `${table.schema}.${table.name}`.toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
  return (
    <div className="modal-backdrop">
      <div
        className="confirm-dialog query-assistant"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Build Query with Local AI"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) onClose();
          }
          if (event.key === 'Tab') {
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'textarea:not(:disabled),select:not(:disabled),input:not(:disabled),button:not(:disabled),summary',
              ),
            ).filter((element) => element.getClientRects().length > 0);
            if (event.shiftKey && document.activeElement === controls[0]) {
              event.preventDefault();
              controls.at(-1)?.focus();
            } else if (!event.shiftKey && document.activeElement === controls.at(-1)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
      >
        <div className="assistant-header">
          <h2>
            <Sparkles size={18} />
            Build Query with Local AI
          </h2>
          <p>
            Describe the query you need. Prompts and selected schema stay on this Mac. Generated SQL
            is never run automatically.
          </p>
        </div>
        <div className="assistant-content">
          <div className="assistant-composer">
            <div className="assistant-mode-picker" role="group" aria-label="Assistant action">
              {(
                [
                  { id: 'generate', label: 'Generate' },
                  { id: 'explain', label: 'Explain' },
                  { id: 'fix', label: 'Fix error' },
                  { id: 'modify', label: 'Modify' },
                ] as const
              ).map((action) => (
                <button
                  key={action.id}
                  aria-pressed={mode === action.id}
                  disabled={
                    busy ||
                    (action.id !== 'generate' && !currentSql.trim()) ||
                    (action.id === 'fix' && !errorContext)
                  }
                  title={
                    action.id === 'fix' && !errorContext
                      ? 'Run a query first to capture its database error.'
                      : action.label
                  }
                  onClick={() => changeMode(action.id)}
                >
                  {action.label}
                </button>
              ))}
            </div>
            <label className="assistant-field assistant-request">
              {mode === 'generate'
                ? 'What should the query do?'
                : mode === 'explain'
                  ? 'What would you like explained? (optional)'
                  : mode === 'fix'
                    ? 'How should this error be fixed? (optional)'
                    : 'What should change in this SQL?'}
              <textarea
                aria-label="Query request"
                rows={3}
                value={prompt}
                disabled={busy}
                placeholder="For example: Show the ten customers with the highest total order value this month."
                onChange={(event) => {
                  setPrompt(event.target.value);
                  setSuggestion(null);
                }}
              />
            </label>
            <div className="assistant-model-panel">
              <label className="assistant-field">
                Local model
                <select
                  aria-label="Local model"
                  value={modelId}
                  disabled={busy || !status}
                  onChange={(event) => changeModel(event.target.value)}
                >
                  {!status && <option value="">Loading models…</option>}
                  {status?.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label}
                    </option>
                  ))}
                </select>
              </label>
              {model && (
                <div className="assistant-model">
                  <span className={`assistant-model-status ${model.ready ? 'ready' : ''}`}>
                    {model.ready ? 'Available offline' : 'Not downloaded'}
                  </span>
                  <span>
                    {(model.bytes / 1e9).toFixed(1)} GB download · {model.memoryGB} GB memory
                    recommended
                  </span>
                  <div className="assistant-model-actions">
                    {!busy && !model.ready && (
                      <button className="subtle-button" onClick={() => void perform('download')}>
                        Download Model
                      </button>
                    )}
                    {!busy && model.present && (
                      <button className="subtle-button" onClick={() => void perform('remove')}>
                        Remove Model
                      </button>
                    )}
                  </div>
                </div>
              )}
              {model && !model.ready && (
                <p className="assistant-detail">
                  One-time download from Hugging Face. Qwen2.5-Coder by Qwen, Apache 2.0. BirdSQL
                  verifies the model before using it.
                </p>
              )}
              {model && ['downloading', 'verifying'].includes(model.phase) && (
                <div role="status">
                  <progress
                    aria-label="Model download progress"
                    value={model.downloaded}
                    max={model.bytes}
                  />
                  <span>
                    {model.phase === 'verifying'
                      ? 'Verifying model…'
                      : `Downloading model… ${(model.downloaded / 1e9).toFixed(2)} of ${(model.bytes / 1e9).toFixed(2)} GB`}
                  </span>
                </div>
              )}
            </div>
          </div>
          <div className="assistant-context-panel">
            <div className="assistant-context-heading">
              <Database size={16} aria-hidden="true" />
              <div>
                <strong>Query context</strong>
                <span title={sourceName}>{sourceName}</span>
              </div>
            </div>
            {contextError && (
              <p className="assistant-detail" role="status">
                {contextError}
              </p>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={automatic}
                disabled={busy}
                onChange={(event) => {
                  setAutomatic(event.target.checked);
                  setContextOpen(true);
                  setSuggestion(null);
                  setError('');
                }}
              />
              Find relevant tables automatically
            </label>
            {automatic && (
              <p className="assistant-detail">
                {connectionId
                  ? `Finds matching tables and columns in ${sourceName}, including relationships for joins. Only schema metadata is read; row values stay out of the model.`
                  : sourceSelected
                    ? 'Connect data source uses its saved database and SSH settings. Connecting does not generate or execute SQL.'
                    : 'Choose and connect a data source for automatic schema discovery. You can still draft general PostgreSQL SQL without a connection.'}
              </p>
            )}
            {!automatic && (
              <details
                className="assistant-schema"
                open={contextOpen}
                onToggle={(event) => setContextOpen(event.currentTarget.open)}
              >
                <summary>
                  Table context · {selected.size} selected · {sourceName}
                </summary>
                {schema?.tables.length ? (
                  <>
                    <input
                      aria-label="Search table context"
                      placeholder="Search tables…"
                      value={search}
                      disabled={busy}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    <div className="assistant-tables">
                      {filtered.map((table) => {
                        const key = JSON.stringify([table.schema, table.name]);
                        return (
                          <label className="checkbox-row" key={key}>
                            <input
                              type="checkbox"
                              checked={selected.has(key)}
                              disabled={busy || (!selected.has(key) && selected.size >= 24)}
                              onChange={(event) => {
                                const next = new Set(selected);
                                if (event.target.checked) next.add(key);
                                else next.delete(key);
                                setSelected(next);
                                setSuggestion(null);
                              }}
                            />
                            <span
                              className="assistant-table-name"
                              title={table.columns
                                .map((column) => `${column.name}: ${column.dataType}`)
                                .join('\n')}
                            >
                              {table.schema}.{table.name}
                            </span>
                            <small>{table.columns.length} columns</small>
                          </label>
                        );
                      })}
                      {!filtered.length && (
                        <p className="assistant-table-empty" role="status">
                          No tables match “{search}”.
                        </p>
                      )}
                    </div>
                    <p className="assistant-detail">
                      Select up to 24 tables. Only selected table/column names, types, keys and
                      relationships are included. Row values, credentials and query history are
                      excluded.
                    </p>
                  </>
                ) : (
                  <p className="assistant-detail">
                    No cached schema available. Select a data source and refresh its structure for
                    queries using your tables. You can still request general PostgreSQL SQL.
                  </p>
                )}
              </details>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={includeSql}
                disabled={busy || mode !== 'generate' || !currentSql.trim()}
                onChange={(event) => {
                  setIncludeSql(event.target.checked);
                  setSuggestion(null);
                }}
              />
              Include the current SQL draft
            </label>
            {(includeSql || mode !== 'generate') && (
              <details className="assistant-draft">
                <summary>
                  {mode === 'generate'
                    ? 'SQL draft included with this request'
                    : `${selectionLabel} included with this request`}
                </summary>
                <pre>{currentSql}</pre>
              </details>
            )}
            {mode === 'fix' && errorContext && (
              <details className="assistant-draft" open>
                <summary>Database diagnostic included</summary>
                <pre className="assistant-captured-error">{errorContext}</pre>
                <p className="assistant-detail">
                  Quoted values, credentials, detail and hint fields are omitted. Review this
                  diagnostic before generating.
                </p>
              </details>
            )}
          </div>
          {operation === 'generate' && (
            <p className="assistant-working" role="status">
              <LoaderCircle size={15} className="spin" />
              {canceling
                ? 'Canceling generation…'
                : mode === 'explain'
                  ? 'Explaining SQL on this Mac…'
                  : 'Generating SQL on this Mac…'}
            </p>
          )}
          {suggestion && suggestion.contextTables.length > 0 && (
            <details className="assistant-draft">
              <summary>
                Schema used · {suggestion.contextTables.length} tables ·{' '}
                {suggestion.contextTables.reduce((count, table) => count + table.columns.length, 0)}{' '}
                columns
              </summary>
              {suggestion.contextTables.map((table) => (
                <p className="assistant-detail" key={JSON.stringify([table.schema, table.name])}>
                  <strong>
                    {table.schema}.{table.name}
                  </strong>
                  <br />
                  {table.columns.map((column) => `${column.name} (${column.dataType})`).join(', ')}
                </p>
              ))}
            </details>
          )}
          {suggestion && mode === 'explain' && (
            <section className="assistant-explanation" aria-label="SQL explanation">
              <h3>{selectionLabel}</h3>
              <pre>{suggestion.explanation}</pre>
              <p className="assistant-detail">
                Explanation from the local model. SQL was not executed or checked against
                PostgreSQL.
              </p>
            </section>
          )}
          {suggestion && mode !== 'explain' && (
            <section className="assistant-preview">
              {reviewing && (
                <AssistantDiff changes={changes} selected={accepted} onChange={setAccepted} />
              )}
              <label className="assistant-field">
                {reviewing ? 'Selected changes preview' : 'SQL preview'}
                <textarea
                  aria-label="Generated SQL"
                  autoFocus
                  readOnly
                  rows={8}
                  value={preview}
                  spellCheck={false}
                />
              </label>
              <p className="assistant-detail" role="status">
                {partial
                  ? 'This combination of selected changes has not been checked against PostgreSQL. Review it before execution.'
                  : suggestion.validated
                    ? 'Syntax and references checked by PostgreSQL. Query logic is not verified. Query was not executed.'
                    : 'Not checked against a database. Connect to check syntax and references. Query was not executed.'}
              </p>
              <p className="assistant-detail">
                {reviewing
                  ? `Apply Selected Changes replaces only the captured ${selectionLabel.toLowerCase()} if its document is still unchanged. `
                  : ''}
                Open in New Console keeps the current draft intact.
              </p>
            </section>
          )}
          {(error || model?.error) && (
            <p className="connection-error" role="alert">
              {error || model?.error}
            </p>
          )}
        </div>
        <div className="dialog-actions">
          <button className="subtle-button" disabled={busy} onClick={onClose}>
            Close
          </button>
          {connectingSource ? (
            <button className="primary-button" disabled>
              <LoaderCircle size={14} className="spin" />
              Connecting…
            </button>
          ) : busy ? (
            <>
              {operation === 'download' && activity && activityOrigin && (
                <button
                  className="subtle-button"
                  onClick={() => {
                    backgrounding.current = true;
                    onClose();
                    onBackground?.();
                  }}
                >
                  Run in background
                </button>
              )}
              <button
                className="subtle-button"
                disabled={canceling || operation === 'remove'}
                onClick={() => void cancel()}
              >
                {canceling ? 'Canceling…' : 'Cancel'}
              </button>
            </>
          ) : needsConnection ? (
            <button className="primary-button" onClick={() => void connectSource()}>
              Connect data source
            </button>
          ) : (
            <>
              <button
                className={suggestion ? 'subtle-button' : 'primary-button'}
                disabled={!model?.ready || !effectivePrompt || !!contextError}
                onClick={() => void perform('generate')}
              >
                <Sparkles size={14} />
                {suggestion
                  ? mode === 'explain'
                    ? 'Explain Again'
                    : 'Generate Again'
                  : mode === 'explain'
                    ? 'Explain SQL'
                    : mode === 'fix'
                      ? 'Suggest Fix'
                      : mode === 'modify'
                        ? 'Suggest Changes'
                        : 'Generate SQL'}
              </button>
              {suggestion && mode !== 'explain' && (
                <>
                  {reviewing && onReplace && (
                    <button
                      className="primary-button"
                      disabled={!accepted.size || preview === currentSql}
                      onClick={() => {
                        const error = onReplace(preview);
                        if (error) setError(error);
                      }}
                    >
                      Apply Selected Changes
                    </button>
                  )}
                  <button
                    className={reviewing && onReplace ? 'subtle-button' : 'primary-button'}
                    disabled={!preview.trim()}
                    onClick={() => {
                      const error = onApply(preview);
                      if (error) setError(error);
                    }}
                  >
                    Open in New Console
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
