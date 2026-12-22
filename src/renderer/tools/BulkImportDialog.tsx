import { useState } from 'react';
import { FileUp, FolderOpen, X } from 'lucide-react';
import type {
  BulkImportFilePreview,
  BulkImportOptions,
  BulkImportResult,
  Reply,
  SchemaInfo,
} from '../../shared/types';
import { useDialogFocus } from '../components/useDialogFocus';
import './bulk-import.css';

export interface BulkImportDialogProps {
  sourceName: string;
  readOnly?: boolean;
  schemaInfo?: SchemaInfo | null;
  initialSchema?: string;
  initialTable?: string;
  onChooseFile(): Promise<Reply<BulkImportFilePreview | null>>;
  onRun(options: BulkImportOptions): Promise<Reply<BulkImportResult>>;
  onClose(): void;
}

export function BulkImportDialog({
  sourceName,
  readOnly,
  schemaInfo,
  initialSchema,
  initialTable,
  onChooseFile,
  onRun,
  onClose,
}: BulkImportDialogProps) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: () => !busy && onClose() });
  const tables = (schemaInfo?.tables ?? []).filter(
    (table) => table.kind === 'table' || table.kind === 'partitioned table',
  );
  const defaultTable =
    tables.find((t) => t.schema === initialSchema && t.name === initialTable) ?? tables[0];

  const [file, setFile] = useState<BulkImportFilePreview | null>(null);
  const [schema, setSchema] = useState(initialSchema ?? defaultTable?.schema ?? 'public');
  const [table, setTable] = useState(initialTable ?? defaultTable?.name ?? '');
  const [format, setFormat] = useState<'csv' | 'tsv' | 'ndjson'>('csv');
  const [delimiter, setDelimiter] = useState(',');
  const [hasHeader, setHasHeader] = useState(true);
  const [nullString, setNullString] = useState('');
  const [columnsInput, setColumnsInput] = useState('');
  const [dryRun, setDryRun] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<BulkImportResult | null>(null);

  async function pickFile() {
    setError('');
    setResult(null);
    const reply = await onChooseFile();
    if (!reply.ok) {
      setError(reply.error.message);
      return;
    }
    if (!reply.value) return;
    setFile(reply.value);
    setFormat(reply.value.suggestedFormat);
    setDelimiter(reply.value.suggestedFormat === 'tsv' ? '\t' : ',');
    if (reply.value.headers.length && !columnsInput) {
      setColumnsInput(reply.value.headers.join(', '));
    }
  }

  async function submit() {
    if (!file || !schema.trim() || !table.trim() || busy || readOnly) return;
    setBusy(true);
    setError('');
    setResult(null);
    const columns = columnsInput
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const reply = await onRun({
      path: file.path,
      schema: schema.trim(),
      table: table.trim(),
      format,
      delimiter: format === 'tsv' ? '\t' : delimiter || ',',
      hasHeader: format !== 'ndjson' && hasHeader,
      nullString,
      columns,
      dryRun,
    });
    setBusy(false);
    if (!reply.ok) {
      setError(reply.error.message);
      return;
    }
    setResult(reply.value);
  }

  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Bulk COPY import"
        className="schema-design-dialog bulk-import-dialog"
        aria-busy={busy}
      >
        <header>
          <div>
            <h2>Bulk import (COPY FROM STDIN)</h2>
            <p>
              {sourceName} · Stream large CSV, TSV, or NDJSON files inside a single transaction.
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close bulk import"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="bulk-import-body">
          {readOnly && (
            <p role="alert" className="schema-design-error">
              This data source is read-only. Switch to a writable connection to bulk import rows.
            </p>
          )}
          <div className="bulk-import-file-row">
            <button
              type="button"
              className="subtle-button"
              disabled={busy}
              onClick={() => void pickFile()}
            >
              <FolderOpen size={14} />
              Choose CSV / TSV / NDJSON file…
            </button>
            {file && (
              <span className="bulk-import-file-info">
                <strong>{file.name}</strong> · {(file.bytes / 1024).toFixed(1)} KiB
              </span>
            )}
          </div>
          {file && file.sampleLines.length > 0 && (
            <pre className="bulk-import-preview" aria-label="File sample preview">
              {file.sampleLines.join('\n')}
            </pre>
          )}
          <fieldset className="bulk-import-grid" disabled={busy}>
            <label>
              Target schema
              <input
                aria-label="Bulk import schema"
                value={schema}
                onChange={(event) => setSchema(event.target.value)}
              />
            </label>
            <label>
              Target table
              <input
                aria-label="Bulk import table"
                value={table}
                list="bulk-import-tables"
                onChange={(event) => setTable(event.target.value)}
              />
              <datalist id="bulk-import-tables">
                {tables
                  .filter((item) => !schema || item.schema === schema)
                  .map((item) => (
                    <option key={`${item.schema}.${item.name}`} value={item.name} />
                  ))}
              </datalist>
            </label>
            <label>
              Format
              <select
                aria-label="Bulk import format"
                value={format}
                onChange={(event) => {
                  const next = event.target.value as 'csv' | 'tsv' | 'ndjson';
                  setFormat(next);
                  if (next === 'tsv') setDelimiter('\t');
                  else if (next === 'csv' && delimiter === '\t') setDelimiter(',');
                }}
              >
                <option value="csv">CSV</option>
                <option value="tsv">TSV (tab-delimited)</option>
                <option value="ndjson">NDJSON (JSON Lines)</option>
              </select>
            </label>
            {format === 'csv' && (
              <label>
                Delimiter
                <input
                  aria-label="CSV delimiter"
                  maxLength={1}
                  value={delimiter}
                  onChange={(event) => setDelimiter(event.target.value)}
                />
              </label>
            )}
            <label>
              Target columns (comma-separated, optional)
              <input
                aria-label="Bulk import target columns"
                placeholder="Leave blank for all table columns in order"
                value={columnsInput}
                onChange={(event) => setColumnsInput(event.target.value)}
              />
            </label>
            {format !== 'ndjson' && (
              <label>
                NULL marker
                <input
                  aria-label="Bulk import NULL marker"
                  placeholder="Empty for empty-field NULL, or \N"
                  value={nullString}
                  onChange={(event) => setNullString(event.target.value)}
                />
              </label>
            )}
          </fieldset>
          <div className="bulk-import-checks">
            {format !== 'ndjson' && (
              <label>
                <input
                  type="checkbox"
                  checked={hasHeader}
                  disabled={busy}
                  onChange={(event) => setHasHeader(event.target.checked)}
                />
                First row is a header
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={dryRun}
                disabled={busy}
                onChange={(event) => setDryRun(event.target.checked)}
              />
              Dry run (validate types &amp; constraints in PostgreSQL, then ROLLBACK)
            </label>
          </div>
          {error && (
            <p role="alert" className="schema-design-error">
              {error}
            </p>
          )}
          {result && (
            <p role="status" className="bulk-import-status">
              {result.rolledBack ? 'Dry run succeeded (rolled back): ' : 'Committed: '}
              {result.rows.toLocaleString()} row{result.rows === 1 ? '' : 's'} streamed (
              {(result.bytes / 1024).toFixed(1)} KiB) in {Math.round(result.durationMs)} ms.
            </p>
          )}
        </div>
        <footer>
          <p>
            {dryRun
              ? 'Dry run rolls back the transaction after verifying every row.'
              : 'Streams directly into PostgreSQL and commits on success.'}
          </p>
          <button type="button" disabled={busy} onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || readOnly || !file || !schema.trim() || !table.trim()}
            onClick={() => void submit()}
          >
            <FileUp size={14} />
            {busy ? 'Streaming…' : dryRun ? 'Validate dry run' : 'Import & commit'}
          </button>
        </footer>
      </div>
    </div>
  );
}
