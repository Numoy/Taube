import { useEffect, useRef, useState } from 'react';
import type {
  ResultExportProgress,
  ResultExportRequest,
  ResultExportResult,
} from '../../shared/types';
import { useDialogFocus } from '../components/useDialogFocus';

export function GridExportDialog({
  selected,
  loaded,
  columns,
  token,
  allUnavailable,
  pending,
  progress,
  onExport,
  onCancel,
  onClose,
  onBackground,
}: {
  selected: unknown[][];
  loaded: unknown[][];
  columns: string[];
  token?: string;
  allUnavailable: string;
  pending: boolean;
  progress?: ResultExportProgress | null;
  onExport(request: ResultExportRequest): Promise<ResultExportResult | null>;
  onCancel?(exportId: string): Promise<void>;
  onClose(): void;
  onBackground?(): void;
}) {
  const [scope, setScope] = useState<ResultExportRequest['scope']>(
    selected.length ? 'selected' : 'loaded',
  );
  const [format, setFormat] = useState<ResultExportRequest['format']>('csv');
  const [active, setActive] = useState<string | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ResultExportResult | null>(null);
  const activeRef = useRef<string | null>(null);
  const background = useRef(false);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const dialog = useDialogFocus<HTMLFormElement>(true);
  useEffect(
    () => () => {
      if (activeRef.current && !background.current)
        void cancelRef.current?.(activeRef.current).catch(() => {});
    },
    [],
  );
  async function exportRows() {
    const exportId = crypto.randomUUID();
    activeRef.current = exportId;
    setActive(exportId);
    setError('');
    setResult(null);
    setCanceling(false);
    try {
      setResult(
        await onExport({
          exportId,
          format,
          scope,
          ...(scope === 'all'
            ? { token }
            : { columns, rows: scope === 'selected' ? selected : loaded }),
        }),
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      activeRef.current = null;
      setActive(null);
      setCanceling(false);
    }
  }
  async function cancel() {
    if (!active || !onCancel) return;
    setCanceling(true);
    try {
      await onCancel(active);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setCanceling(false);
    }
  }
  const currentProgress = progress?.exportId === active ? progress : null;
  return (
    <div className="modal-backdrop">
      <form
        ref={dialog}
        className="confirm-dialog grid-data-dialog grid-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Export query results"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape' && !active) {
            event.preventDefault();
            onClose();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void exportRows();
        }}
      >
        <header className="grid-dialog-header">
          <h2>Export Data</h2>
        </header>
        <div className="grid-dialog-body">
          <fieldset disabled={!!active}>
            <label>
              Rows
              <select
                aria-label="Export scope"
                value={scope}
                onChange={(event) => setScope(event.target.value as ResultExportRequest['scope'])}
              >
                <option value="selected" disabled={!selected.length}>
                  Selected rows ({selected.length.toLocaleString()})
                </option>
                <option value="loaded">Loaded rows ({loaded.length.toLocaleString()})</option>
                <option value="all" disabled={!!allUnavailable}>
                  All matching rows from PostgreSQL
                </option>
              </select>
            </label>
            <label>
              Format
              <select
                aria-label="Export format"
                value={format}
                onChange={(event) => setFormat(event.target.value as ResultExportRequest['format'])}
              >
                <option value="csv">CSV</option>
                <option value="json">JSON (columns and rows)</option>
              </select>
            </label>
          </fieldset>
          <p>
            {scope === 'all'
              ? 'Re-executes the original query against current database data, retaining its original LIMIT and current database filters and sorting. Results stream without the loaded-page limit. Loaded-page search and local sorting do not affect this export.'
              : 'Exports all columns for these loaded rows, including hidden columns. The toolbar search does not remove rows from this export.'}
          </p>
          {pending && scope !== 'all' && (
            <p>
              Local edits are included. Deleted rows are excluded; pending DEFAULT values are
              exported as the text DEFAULT.
            </p>
          )}
          {allUnavailable && <p>All matching rows: {allUnavailable}</p>}
          <p>
            {format === 'csv'
              ? 'CSV uses a header row. SQL NULL is unquoted empty; an empty string is quoted.'
              : 'JSON stores column names separately from row arrays, preserving duplicate column names and SQL NULL values.'}
          </p>
          {active && (
            <div role="status">
              <progress />
              {canceling
                ? 'Canceling export…'
                : currentProgress
                  ? `${currentProgress.rows.toLocaleString()} rows · ${(currentProgress.bytes / 1024).toFixed(1)} KiB written`
                  : 'Choose a destination; then export will begin.'}
            </div>
          )}
          {error && (
            <p role="alert" className="grid-dialog-error">
              {error}
            </p>
          )}
          {result && (
            <p role="status">
              Exported {result.rows.toLocaleString()} rows to {result.path}
            </p>
          )}
        </div>
        <footer className="dialog-actions">
          {active && onBackground && (
            <button
              type="button"
              className="subtle-button"
              disabled={canceling}
              onClick={() => {
                background.current = true;
                onBackground();
              }}
            >
              Run in background
            </button>
          )}
          {active ? (
            <button
              type="button"
              className="subtle-button"
              disabled={!onCancel || canceling}
              onClick={() => void cancel()}
            >
              Cancel export
            </button>
          ) : (
            <>
              <button type="button" className="subtle-button" onClick={onClose}>
                Close
              </button>
              <button type="submit" className="primary-button">
                Export…
              </button>
            </>
          )}
        </footer>
      </form>
    </div>
  );
}
