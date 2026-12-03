import { useRef, useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import type { DdlExportOptions, DdlExportResult, DdlScope, Reply } from '../../shared/types';
import { useDialogFocus } from '../components/useDialogFocus';
import './ddl-export.css';

interface Props {
  sourceName: string;
  database: string;
  initialScope: DdlScope;
  onExport(options: DdlExportOptions): Promise<Reply<DdlExportResult | null>>;
  onClose(): void;
  onBackground?(): void;
}

export function DdlExportDialog({
  sourceName,
  database,
  initialScope,
  onExport,
  onClose,
  onBackground,
}: Props) {
  const dialog = useDialogFocus<HTMLFormElement>(true);
  const [scope, setScope] = useState(initialScope.kind);
  const [schema, setSchema] = useState(initialScope.kind === 'database' ? '' : initialScope.schema);
  const [table, setTable] = useState(initialScope.kind === 'table' ? initialScope.table : '');
  const [owner, setOwner] = useState(false);
  const [privileges, setPrivileges] = useState(false);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<DdlExportResult | null>(null);
  const pending = useRef(false);
  const valid = scope === 'database' || (!!schema.trim() && (scope !== 'table' || !!table.trim()));
  async function submit() {
    if (pending.current || !valid) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const selected: DdlScope =
        scope === 'database'
          ? { kind: 'database' }
          : scope === 'schema'
            ? { kind: 'schema', schema }
            : { kind: 'table', schema, table };
      const response = await onExport({
        scope: selected,
        includeOwner: owner,
        includePrivileges: privileges,
        pgDumpPath: path.trim() || null,
      });
      if (response.ok) setResult(response.value);
      else setError(response.error.message);
    } catch {
      setError('DDL export could not be completed. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (!pending.current) onClose();
        }
      }}
    >
      <form
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog ddl-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Export DDL"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="database-tool-header">
          <h2>Export DDL</h2>
          <p>
            <strong>{sourceName}</strong>
            <span>{database}</span>
          </p>
        </header>
        <div className="database-tool-content">
          <fieldset disabled={busy} onChange={() => setResult(null)}>
            <label className="form-field">
              Export scope
              <select
                aria-label="Export scope"
                value={scope}
                onChange={(event) => {
                  setScope(event.target.value as DdlScope['kind']);
                  setResult(null);
                }}
              >
                <option value="database">Entire database</option>
                <option value="schema">Schema</option>
                <option value="table">Table or view</option>
              </select>
            </label>
            {scope !== 'database' && (
              <label className="form-field">
                Schema
                <input
                  aria-label="Schema"
                  value={schema}
                  onChange={(event) => setSchema(event.target.value)}
                  required
                />
              </label>
            )}
            {scope === 'table' && (
              <label className="form-field">
                Table or view
                <input
                  aria-label="Table or view"
                  value={table}
                  onChange={(event) => setTable(event.target.value)}
                  required
                />
              </label>
            )}
            <label className="ddl-export-option">
              <input
                type="checkbox"
                checked={owner}
                onChange={(event) => setOwner(event.target.checked)}
              />
              Include ownership
            </label>
            <label className="ddl-export-option">
              <input
                type="checkbox"
                checked={privileges}
                onChange={(event) => setPrivileges(event.target.checked)}
              />
              Include grants and privileges
            </label>
            <p>
              Exports structure only, with no table rows. Uses your saved credentials and SSH
              settings. Pending query transactions stay unchanged.
            </p>
            {scope !== 'database' && (
              <p>
                Schema and table exports can reference objects outside the selection. Export the
                entire database when you need those dependencies.
              </p>
            )}
            <details>
              <summary>PostgreSQL client tools</summary>
              <label className="form-field">
                pg_dump path (optional)
                <input
                  aria-label="pg_dump path (optional)"
                  placeholder="Automatically detected"
                  value={path}
                  onChange={(event) => setPath(event.target.value)}
                />
              </label>
              <p>
                Requires pg_dump at least as new as your server. BirdSQL checks Homebrew,
                Postgres.app and PATH. You can install client tools with{' '}
                <code>brew install libpq</code>.
              </p>
            </details>
          </fieldset>
          {error && (
            <p className="connection-error" role="alert">
              {error}
            </p>
          )}
          {result && (
            <div role="status" className="ddl-export-success">
              <strong>DDL exported</strong>
              <p>{result.path}</p>
              <small>{result.bytes.toLocaleString()} bytes</small>
              {result.warnings && <pre>{result.warnings}</pre>}
            </div>
          )}
        </div>
        <footer className="dialog-actions">
          {busy && onBackground && (
            <button type="button" className="subtle-button" onClick={onBackground}>
              Run in background
            </button>
          )}
          <button type="button" className="subtle-button" disabled={busy} onClick={onClose}>
            {result ? 'Done' : 'Cancel'}
          </button>
          <button type="submit" className="primary-button" disabled={busy || !valid}>
            {busy ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
            {busy ? 'Exporting…' : 'Export…'}
          </button>
        </footer>
      </form>
    </div>
  );
}
