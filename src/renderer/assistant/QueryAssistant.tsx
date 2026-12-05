import { Database, LoaderCircle, Sparkles } from 'lucide-react';
import type { AssistantMode, Reply, SchemaInfo } from '../../shared/types';
import { AssistantDiff } from './AssistantDiff';
import type { BackgroundJobsStore, JobOrigin } from '../app/backgroundJobs';
import { assistantRequest, useQueryAssistantState } from './useQueryAssistantState';
import './query-assistant.css';

export { assistantRequest };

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
  const {
    dialog,
    status,
    modelId,
    prompt,
    setPrompt,
    mode,
    automatic,
    setAutomatic,
    selected,
    setSelected,
    contextOpen,
    setContextOpen,
    search,
    setSearch,
    includeSql,
    setIncludeSql,
    suggestion,
    setSuggestion,
    accepted,
    setAccepted,
    error,
    setError,
    operation,
    canceling,
    connectingSource,
    markBackgrounded,
    model,
    needsConnection,
    busy,
    contextError,
    effectivePrompt,
    reviewing,
    changes,
    preview,
    partial,
    filtered,
    perform,
    connectSource,
    cancel,
    changeModel,
    changeMode,
  } = useQueryAssistantState({
    schema,
    currentSql,
    sourceName,
    sourceSelected,
    connectionId,
    initialMode,
    errorContext,
    activity,
    activityOrigin,
    onConnect,
    onClose,
  });
  return (
    <div className="modal-backdrop">
      <div
        className="confirm-dialog query-assistant"
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Build Query with Local AI"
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
                    markBackgrounded();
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
