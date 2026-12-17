import { Check, LoaderCircle, Plus } from 'lucide-react';
import type { AppError } from '../../shared/types';
import { OutputIcon, RunIcon } from '../components/DatabaseIcons';
import type { WorkspaceTab } from '../app/workspaceTab';

export function QueryRunning({ settling }: { settling: boolean }) {
  return (
    <div className="results-empty running-state">
      <LoaderCircle size={24} className="spin" />
      <h3>{settling ? 'Updating session…' : 'Running your query…'}</h3>
      <p>
        {settling
          ? 'Waiting for transaction and result details.'
          : 'You can cancel from the editor.'}
      </p>
    </div>
  );
}

export function QueryError({ error, output = false }: { error: AppError; output?: boolean }) {
  return (
    <div className={output ? 'output-error query-error' : 'query-error'} role="alert">
      <span className="error-tag">
        {error.code === '57014' ? 'Query canceled' : 'Query error'}
        {error.code && ` / ${error.code}`}
      </span>
      {output ? <strong>{error.message}</strong> : <h3>{error.message}</h3>}
      {error.detail && <p>{error.detail}</p>}
      {error.hint && <p>{error.hint}</p>}
      {error.code === '25P02' && <p>Run ROLLBACK; to end the failed transaction.</p>}
    </div>
  );
}

interface Props {
  tab: WorkspaceTab;
  selected: boolean;
  running: boolean;
  settling: boolean;
  busy: boolean;
  onRun(): void;
  onAddSource(): void;
}

export function QueryOutput({ tab, selected, running, settling, busy, onRun, onAddSource }: Props) {
  const result = tab.result;
  return (
    <div
      className="services-output"
      id={`query-output-${tab.id}`}
      role="tabpanel"
      aria-labelledby={`result-tab-${tab.id}-output`}
      hidden={!selected}
    >
      <div role="log" aria-label="Query output log">
        {tab.resultSql && <pre className="output-sql">{tab.resultSql}</pre>}
        {running && selected && <QueryRunning settling={settling} />}
        {tab.error && selected && <QueryError error={tab.error} output />}
        {!running &&
          !tab.error &&
          (result ? (
            <>
              {result.statements.map((statement, index) =>
                tab.retainedResults?.includes(index) ? null : (
                  <p key={index}>
                    <Check size={14} />
                    {statement.command} · {statement.rowCount.toLocaleString()} row
                    {statement.rowCount === 1 ? '' : 's'}
                    {statement.page ? ' in matching result' : ''}
                  </p>
                ),
              )}
              {tab.resultSql && <p>Completed in {Math.round(result.durationMs)} ms</p>}
              {result.notices.map((notice, index) => (
                <p key={`notice-${index}`}>{notice}</p>
              ))}
            </>
          ) : (
            <div className="query-output-empty">
              <OutputIcon size={26} />
              <h3>Ready for your first query</h3>
              <p>
                {tab.dataSourceId
                  ? 'Run SQL to see results, timing and database messages here.'
                  : 'Connect a PostgreSQL database, then run SQL to see your results here.'}
              </p>
              <div>
                {tab.dataSourceId ? (
                  <button
                    className="primary-button"
                    disabled={busy || !!tab.definition || !tab.sql.trim()}
                    onClick={onRun}
                  >
                    <RunIcon size={13} />
                    Run first query
                  </button>
                ) : (
                  <button className="primary-button" disabled={busy} onClick={onAddSource}>
                    <Plus size={14} />
                    Add data source
                  </button>
                )}
                <span>
                  <kbd>⌘ Return</kbd> Run statement
                </span>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}
