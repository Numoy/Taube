import { useRef, useState } from 'react';
import { Download, LoaderCircle, Upload } from 'lucide-react';
import type {
  BackupContent,
  BackupEntry,
  BackupFile,
  BackupFormat,
  BackupOptions,
  DdlExportResult,
  DdlScope,
  Reply,
  RestoreOptions,
  RestoreResult,
} from '../../shared/types';
import { api } from '../api';
import { useDialogFocus } from '../components/useDialogFocus';
import './ddl-export.css';

interface Props {
  mode: 'backup' | 'restore';
  sourceName: string;
  target: string;
  initialScope: DdlScope;
  sshEnabled?: boolean;
  onBackup(requestId: string, options: BackupOptions): Promise<Reply<DdlExportResult | null>>;
  onRestore(requestId: string, options: RestoreOptions): Promise<Reply<RestoreResult>>;
  onClose(): void;
  onBackground?(): void;
  onCancel?(requestId: string): Promise<void>;
}

export function PgToolsDialog({
  mode,
  sourceName,
  target,
  initialScope,
  sshEnabled = false,
  onBackup,
  onRestore,
  onClose,
  onBackground,
  onCancel,
}: Props) {
  const restoring = mode === 'restore';
  const title = restoring ? 'Restore Database' : 'Back Up Database';
  const dialog = useDialogFocus<HTMLFormElement>(true);
  const [scope, setScope] = useState<DdlScope['kind'] | 'globals'>(initialScope.kind);
  const [jobs, setJobs] = useState(1);
  const [entries, setEntries] = useState<BackupEntry[] | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [entryFilter, setEntryFilter] = useState('');
  const [listing, setListing] = useState(false);
  const [schema, setSchema] = useState(initialScope.kind === 'database' ? '' : initialScope.schema);
  const [table, setTable] = useState(initialScope.kind === 'table' ? initialScope.table : '');
  const [format, setFormat] = useState<BackupFormat>('custom');
  const [content, setContent] = useState<BackupContent>('all');
  const [owner, setOwner] = useState(false);
  const [privileges, setPrivileges] = useState(false);
  const [clean, setClean] = useState(false);
  const [path, setPath] = useState('');
  const [file, setFile] = useState<BackupFile | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<DdlExportResult | RestoreResult | null>(null);
  const pending = useRef<string | null>(null);
  const plainRestore = restoring && file?.format === 'plain';
  const globals = !restoring && scope === 'globals';
  const tool = restoring
    ? plainRestore
      ? 'psql'
      : 'pg_restore'
    : globals
      ? 'pg_dumpall'
      : 'pg_dump';
  const parallelFormat = restoring
    ? file?.format === 'custom' || file?.format === 'directory'
    : format === 'directory' && !globals;
  const parallelJobs = parallelFormat && !sshEnabled && jobs > 1 ? jobs : null;
  const valid = restoring
    ? !!file && confirmed && (!entries || chosen.size > 0)
    : globals || scope === 'database' || (!!schema.trim() && (scope !== 'table' || !!table.trim()));
  const shownEntries =
    entries?.filter((entry) =>
      entry.label.toLowerCase().includes(entryFilter.trim().toLowerCase()),
    ) ?? [];

  async function chooseFile(folder = false) {
    if (pending.current) return;
    pending.current = 'chooser';
    setChoosing(true);
    setError('');
    try {
      const response = folder ? await api.chooseBackupDirectory() : await api.chooseBackupFile();
      if (!response.ok) setError(response.error.message);
      else if (response.value) {
        setFile(response.value);
        setConfirmed(false);
        setResult(null);
        setContent('all');
        setClean(false);
        setPath('');
        setJobs(1);
        setEntries(null);
        setChosen(new Set());
      }
    } finally {
      pending.current = null;
      setChoosing(false);
    }
  }
  async function loadEntries() {
    if (pending.current || !file) return;
    pending.current = 'chooser';
    setChoosing(true);
    setListing(true);
    setError('');
    setConfirmed(false);
    try {
      const response = await api.listBackupContents(file, path.trim() || null);
      if (response.ok) {
        setEntries(response.value);
        setChosen(new Set());
        setEntryFilter('');
      } else setError(response.error.message);
    } finally {
      pending.current = null;
      setChoosing(false);
      setListing(false);
    }
  }
  function choose(ids: number[], selected: boolean) {
    setConfirmed(false);
    setChosen((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  async function submit() {
    if (pending.current || !valid) return;
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    setBusy(true);
    setError('');
    setResult(null);
    setCancelling(false);
    try {
      const selected: DdlScope =
        scope === 'database' || scope === 'globals'
          ? { kind: 'database' }
          : scope === 'schema'
            ? { kind: 'schema', schema }
            : { kind: 'table', schema, table };
      const response =
        restoring && file
          ? await onRestore(requestId, {
              file,
              content,
              clean,
              includeOwner: owner,
              includePrivileges: privileges,
              toolPath: path.trim() || null,
              jobs: parallelJobs,
              selected: entries ? [...chosen] : null,
            })
          : await onBackup(
              requestId,
              globals
                ? {
                    scope: selected,
                    content: 'all',
                    format: 'plain',
                    includeOwner: true,
                    includePrivileges: true,
                    pgDumpPath: path.trim() || null,
                    globals: true,
                  }
                : {
                    scope: selected,
                    content,
                    format,
                    includeOwner: owner,
                    includePrivileges: privileges,
                    pgDumpPath: path.trim() || null,
                    jobs: parallelJobs,
                  },
            );
      if (response.ok) setResult(response.value);
      else setError(response.error.message);
    } catch {
      setError(`${title} could not be completed. Check the connection and try again.`);
    } finally {
      pending.current = null;
      setBusy(false);
      setCancelling(false);
      if (restoring) setConfirmed(false);
    }
  }
  async function cancel() {
    if (!pending.current || choosing) return;
    const requestId = pending.current;
    setCancelling(true);
    if (onCancel) {
      try {
        await onCancel(requestId);
      } catch (failure) {
        if (pending.current === requestId) {
          setCancelling(false);
          setError(
            failure instanceof Error ? failure.message : 'Cancellation could not be requested.',
          );
        }
      }
      return;
    }
    try {
      const response = await api.cancelDatabaseTool(requestId);
      if (pending.current !== requestId) return;
      if (response.ok && response.value) setError('');
      else {
        setCancelling(false);
        setError(
          response.ok
            ? 'The tool has not started yet. Close the system file chooser or try Cancel operation again.'
            : response.error.message,
        );
      }
    } catch (failure) {
      if (pending.current === requestId) {
        setCancelling(false);
        setError(
          failure instanceof Error ? failure.message : 'Cancellation could not be requested.',
        );
      }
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
        className="confirm-dialog ddl-export-dialog pg-tools-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-busy={busy || choosing}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="database-tool-header">
          <h2>{title}</h2>
          <p className="pg-tools-target">
            <strong>{sourceName}</strong>
            <span>{target}</span>
          </p>
        </header>
        <div className="database-tool-content">
          <fieldset
            disabled={busy || choosing}
            onChange={() => {
              setResult(null);
              setConfirmed(false);
            }}
          >
            {restoring ? (
              <>
                <div className="pg-tools-file-actions">
                  <button type="button" className="subtle-button" onClick={() => void chooseFile()}>
                    {choosing && !listing ? 'Choosing…' : 'Choose backup file…'}
                  </button>{' '}
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => void chooseFile(true)}
                  >
                    Choose backup folder…
                  </button>
                </div>
                {file && (
                  <p className="pg-tools-file">
                    {file.path}
                    <br />
                    <small>
                      {file.format === 'plain'
                        ? 'SQL script · psql'
                        : `${file.format === 'custom' ? 'Custom' : file.format === 'tar' ? 'Tar' : 'Directory'} archive · pg_restore`}{' '}
                      · {file.bytes.toLocaleString()} bytes
                    </small>
                  </p>
                )}
              </>
            ) : (
              <>
                <label className="form-field">
                  Backup scope
                  <select
                    aria-label="Backup scope"
                    value={scope}
                    onChange={(event) =>
                      setScope(event.target.value as DdlScope['kind'] | 'globals')
                    }
                  >
                    <option value="database">Entire database</option>
                    <option value="schema">Schema</option>
                    <option value="table">Table or view</option>
                    <option value="globals">Roles and tablespaces (cluster globals)</option>
                  </select>
                </label>
                {(scope === 'schema' || scope === 'table') && (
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
                {!globals && (
                  <label className="form-field">
                    Format
                    <select
                      aria-label="Format"
                      value={format}
                      onChange={(event) => setFormat(event.target.value as BackupFormat)}
                    >
                      <option value="custom">Custom archive (.dump)</option>
                      <option value="plain">SQL script (.sql)</option>
                      <option value="tar">Tar archive (.tar)</option>
                      <option value="directory">Directory archive (folder, parallel)</option>
                    </select>
                  </label>
                )}
              </>
            )}
            {!globals && (
              <label className="form-field">
                Contents
                <select
                  aria-label="Contents"
                  disabled={plainRestore}
                  value={content}
                  onChange={(event) => {
                    const value = event.target.value as BackupContent;
                    setContent(value);
                    if (value === 'data') setClean(false);
                  }}
                >
                  <option value="all">Schema and data</option>
                  <option value="schema">Schema only</option>
                  <option value="data">Data only</option>
                </select>
              </label>
            )}
            {parallelFormat && (
              <>
                <label className="form-field">
                  Parallel jobs
                  <input
                    aria-label="Parallel jobs"
                    type="number"
                    min={1}
                    max={16}
                    disabled={sshEnabled}
                    value={sshEnabled ? 1 : jobs}
                    onChange={(event) =>
                      setJobs(
                        Math.min(16, Math.max(1, Math.trunc(Number(event.target.value)) || 1)),
                      )
                    }
                  />
                </label>
                {sshEnabled && (
                  <p>
                    Parallel jobs are unavailable through an SSH tunnel. This operation uses one
                    job.
                  </p>
                )}
              </>
            )}
            {restoring && file && !plainRestore && (
              <div className="pg-tools-entries">
                {entries ? (
                  <>
                    <label className="form-field">
                      Objects to restore ({chosen.size} of {entries.length} selected)
                      <input
                        aria-label="Filter backup objects"
                        value={entryFilter}
                        placeholder="Filter"
                        onChange={(event) => setEntryFilter(event.target.value)}
                      />
                    </label>
                    <div className="pg-tools-file-actions">
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() =>
                          choose(
                            shownEntries.map((entry) => entry.id),
                            true,
                          )
                        }
                      >
                        Select shown
                      </button>{' '}
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() =>
                          choose(
                            shownEntries.map((entry) => entry.id),
                            false,
                          )
                        }
                      >
                        Clear shown
                      </button>{' '}
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() => {
                          setEntries(null);
                          setChosen(new Set());
                          setConfirmed(false);
                        }}
                      >
                        Restore everything
                      </button>
                    </div>
                    <ul aria-label="Backup objects">
                      {shownEntries.slice(0, 500).map((entry) => (
                        <li key={entry.id}>
                          <label className="ddl-export-option">
                            <input
                              type="checkbox"
                              checked={chosen.has(entry.id)}
                              onChange={(event) => choose([entry.id], event.target.checked)}
                            />
                            {entry.label}
                          </label>
                        </li>
                      ))}
                    </ul>
                    {shownEntries.length > 500 && (
                      <p>
                        Showing the first 500 of {shownEntries.length} matching objects. Filter to
                        narrow the list; Select shown applies to all matches.
                      </p>
                    )}
                    <p>
                      Only the selected entries are restored. A table and its data are separate
                      entries, and dependencies are not added automatically.
                    </p>
                  </>
                ) : (
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => void loadEntries()}
                  >
                    {listing ? 'Reading backup…' : 'Select objects to restore…'}
                  </button>
                )}
              </div>
            )}
            {!plainRestore && !globals && (
              <>
                {(restoring || format === 'plain') && (
                  <label className="ddl-export-option">
                    <input
                      type="checkbox"
                      checked={owner}
                      onChange={(event) => setOwner(event.target.checked)}
                    />
                    Include ownership
                  </label>
                )}
                <label className="ddl-export-option">
                  <input
                    type="checkbox"
                    checked={privileges}
                    onChange={(event) => setPrivileges(event.target.checked)}
                  />
                  Include grants and privileges
                </label>
                {restoring && (
                  <label className="ddl-export-option">
                    <input
                      type="checkbox"
                      disabled={content === 'data'}
                      checked={clean}
                      onChange={(event) => setClean(event.target.checked)}
                    />
                    Drop matching objects before restoring
                  </label>
                )}
              </>
            )}
            {restoring ? (
              <p>
                {plainRestore
                  ? 'Runs the SQL file as written, including any psql commands. Scripts with their own transaction commands can leave partial changes on failure.'
                  : parallelJobs
                    ? 'Restores into this existing database with parallel connections, not in one transaction: a failure or cancellation leaves the objects restored so far. Dropping matching objects replaces their data; unrelated objects remain.'
                    : 'Restores into this existing database in one transaction. Dropping matching objects replaces their data; unrelated objects remain.'}{' '}
                The current query connection will be closed; fetched rows become snapshots. Other
                windows and applications can still use this database.
              </p>
            ) : (
              <p>
                Uses a separate connection with saved credentials and SSH settings.{' '}
                {globals ? (
                  'Saves roles, role memberships and tablespaces for the whole server as one SQL script with pg_dumpall. Role passwords are left out; no database contents are included.'
                ) : (
                  <>
                    Only committed data is included.{' '}
                    {scope !== 'database' &&
                      'Selected objects can depend on objects outside the backup. '}
                    {format !== 'plain' && 'Ownership is chosen when restoring the archive.'}
                    {format === 'directory' &&
                      ' A directory backup is written to a new folder and never replaces an existing one.'}
                  </>
                )}
              </p>
            )}
            <details>
              <summary>PostgreSQL client tools</summary>
              <label className="form-field">
                {tool} path (optional)
                <input
                  aria-label={`${tool} path (optional)`}
                  value={path}
                  placeholder="Automatically detected"
                  onChange={(event) => setPath(event.target.value)}
                />
              </label>
              <p>
                Checks Homebrew, Postgres.app and PATH. Install with <code>brew install libpq</code>
                . Use pg_dump at least as new as the server, and restore tools compatible with the
                backup and destination.
              </p>
            </details>
          </fieldset>
          {restoring && (
            <label className="ddl-export-option">
              <input
                type="checkbox"
                disabled={busy || choosing || !file}
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              I trust this backup and want to restore it into {target}.
            </label>
          )}
          {busy && (
            <p role="status">
              {cancelling
                ? 'Cancelling…'
                : restoring
                  ? 'Restoring database…'
                  : 'Backing up database…'}{' '}
              Keep BirdSQL open until this finishes.
            </p>
          )}
          {error && (
            <p className="connection-error" role="alert">
              {error}
              {restoring &&
                ' Verify the destination before retrying; cancellation near completion cannot confirm whether the final commit reached the server.'}
            </p>
          )}
          {result && (
            <div role="status" className="ddl-export-success">
              <strong>{restoring ? 'Database restored' : 'Backup saved'}</strong>
              {'path' in result && (
                <p>
                  {result.path}
                  <br />
                  <small>{result.bytes.toLocaleString()} bytes</small>
                </p>
              )}
              {result.warnings && <pre>{result.warnings}</pre>}
            </div>
          )}
        </div>
        <footer className="dialog-actions">
          {busy && onBackground && (
            <button
              type="button"
              className="subtle-button"
              disabled={cancelling}
              onClick={onBackground}
            >
              Run in background
            </button>
          )}
          <button
            type="button"
            className="subtle-button"
            disabled={choosing || cancelling}
            onClick={() => {
              if (busy) void cancel();
              else onClose();
            }}
          >
            {busy ? 'Cancel operation' : result ? 'Done' : 'Cancel'}
          </button>
          <button type="submit" className="primary-button" disabled={busy || choosing || !valid}>
            {busy ? (
              <LoaderCircle size={14} className="spin" />
            ) : restoring ? (
              <Upload size={14} />
            ) : (
              <Download size={14} />
            )}
            {restoring ? 'Restore' : 'Back Up…'}
          </button>
        </footer>
      </form>
    </div>
  );
}
