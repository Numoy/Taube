import { useMemo, useState } from 'react';
import type { GridColumn, GridValue, StatementResult } from '../../shared/types';
import { parseGridImport, validateGridImport, type GridPasteTarget } from './gridImport';
import { useDialogFocus } from '../components/useDialogFocus';

export interface GridImportPreview {
  statement: StatementResult;
  text: string;
  delimiter: string;
  mapping: number[];
  target?: GridPasteTarget;
  fileName?: string;
}

export function GridImportDialog({
  preview,
  columns,
  onApply,
  onClose,
}: {
  preview: GridImportPreview;
  columns: GridColumn[];
  onApply(values: { column: number; value: GridValue }[][], append: boolean): string | null;
  onClose(): void;
}) {
  const [delimiter, setDelimiter] = useState(preview.delimiter);
  const [header, setHeader] = useState(!!preview.fileName);
  const [mapping, setMapping] = useState(preview.mapping);
  const [append, setAppend] = useState(!!preview.fileName);
  const [nullMarker, setNullMarker] = useState('\\N');
  const [defaultMarker, setDefaultMarker] = useState('');
  const [emptyAsNull, setEmptyAsNull] = useState(false);
  const [skipConfirmed, setSkipConfirmed] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);
  const dialog = useDialogFocus<HTMLFormElement>(true);
  const parsed = useMemo(() => {
    try {
      return { rows: parseGridImport(preview.text, delimiter), error: '' };
    } catch (error) {
      return { rows: [], error: error instanceof Error ? error.message : String(error) };
    }
  }, [preview.text, delimiter]);
  const source = header ? parsed.rows.slice(1) : parsed.rows;
  const width = parsed.rows[0]?.length ?? 0;
  const actualMapping = useMemo(
    () => Array.from({ length: width }, (_, index) => mapping[index] ?? -1),
    [width, mapping],
  );
  const validation = useMemo(
    () =>
      validateGridImport(source, actualMapping, columns, nullMarker, defaultMarker, emptyAsNull),
    [source, actualMapping, columns, nullMarker, defaultMarker, emptyAsNull],
  );
  const errors = [...(parsed.error ? [parsed.error] : []), ...validation.errors];
  if (!source.length && !parsed.error) errors.push('There are no data rows after the header.');
  if (append)
    columns.forEach((column, index) => {
      if (
        !column.generated &&
        !column.nullable &&
        !column.hasDefault &&
        !actualMapping.includes(index)
      )
        errors.push(`Map required column ${column.name}; it has no database default.`);
    });
  const availableRows = preview.target?.available ?? 0;
  if (!append && source.length > availableRows)
    errors.push(
      `Only ${availableRows} loaded rows are available from the selected cell. Choose Add new rows to import all ${source.length} rows.`,
    );
  const skipped = actualMapping.filter((index) => index < 0).length;
  function matchHeaders() {
    setMapping(
      (parsed.rows[0] ?? []).map((cell) =>
        columns.findIndex((column) => !column.generated && column.name === cell.text),
      ),
    );
    setSkipConfirmed(false);
  }
  return (
    <div className="modal-backdrop">
      <form
        ref={dialog}
        className="confirm-dialog grid-data-dialog grid-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Import rows preview"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!errors.length && (!skipped || skipConfirmed))
            setStageError(onApply(validation.values, append));
        }}
      >
        <header className="grid-dialog-header">
          <h2>{preview.fileName ? 'Import CSV / TSV' : 'Paste Cells'}</h2>
        </header>
        <div className="grid-dialog-body">
          <p>
            {preview.fileName ?? 'Clipboard'} · {source.length.toLocaleString()} data rows. Applying
            stages local edits; Submit or Commit writes them to PostgreSQL.
          </p>
          <div className="grid-import-options">
            <label>
              Delimiter
              <select
                aria-label="Import delimiter"
                value={delimiter}
                onChange={(event) => {
                  setDelimiter(event.target.value);
                  setMapping([]);
                  setSkipConfirmed(false);
                }}
              >
                <option value=",">Comma (CSV)</option>
                <option value={'\t'}>Tab (TSV)</option>
                <option value=";">Semicolon</option>
              </select>
            </label>
            <label>
              Destination
              <select
                aria-label="Import destination"
                value={append ? 'append' : 'replace'}
                onChange={(event) => setAppend(event.target.value === 'append')}
              >
                <option value="append">Add new rows</option>
                <option value="replace" disabled={!availableRows}>
                  Replace cells from selection
                </option>
              </select>
            </label>
            <label className="grid-checkbox">
              <input
                type="checkbox"
                checked={header}
                onChange={(event) => setHeader(event.target.checked)}
              />
              First row contains column names
            </label>
          </div>
          <div className="grid-import-markers">
            <label>
              Unquoted NULL marker
              <input
                aria-label="Import NULL marker"
                value={nullMarker}
                onChange={(event) => setNullMarker(event.target.value)}
              />
            </label>
            <label>
              Unquoted DEFAULT marker
              <input
                aria-label="Import DEFAULT marker"
                placeholder="Disabled"
                value={defaultMarker}
                onChange={(event) => setDefaultMarker(event.target.value)}
              />
            </label>
          </div>
          <label className="grid-checkbox">
            <input
              type="checkbox"
              checked={emptyAsNull}
              onChange={(event) => setEmptyAsNull(event.target.checked)}
            />
            Unquoted empty fields are SQL NULL (BirdSQL CSV exports)
          </label>
          <p>
            {emptyAsNull
              ? 'Quoted empty fields stay empty strings; unquoted empty fields become SQL NULL.'
              : 'Empty fields stay empty strings.'}{' '}
            Quoted markers stay literal text. Unmapped destination columns use DEFAULT for new rows.
          </p>
          {header && (
            <button className="subtle-button" type="button" onClick={matchHeaders}>
              Map matching column names
            </button>
          )}
          <div className="grid-import-preview">
            <table>
              <thead>
                <tr>
                  {Array.from({ length: width }, (_, index) => (
                    <th key={index}>
                      <span>{header ? parsed.rows[0][index].text : `Source ${index + 1}`}</span>
                      <select
                        aria-label={`Map source column ${index + 1}`}
                        value={actualMapping[index]}
                        onChange={(event) => {
                          const next = [...actualMapping];
                          next[index] = Number(event.target.value);
                          setMapping(next);
                          setSkipConfirmed(false);
                        }}
                      >
                        <option value={-1}>Skip this column</option>
                        {columns.map((column, target) => (
                          <option key={target} value={target} disabled={column.generated}>
                            {column.name}
                            {column.generated ? ' (generated)' : ''}
                          </option>
                        ))}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {source.slice(0, 10).map((row, index) => (
                  <tr key={index}>
                    {row.map((cell, column) => (
                      <td key={column}>
                        {cell.text ? (
                          cell.text
                        ) : emptyAsNull && !cell.quoted ? (
                          <i>NULL</i>
                        ) : (
                          <i>empty string</i>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {source.length > 10 && (
            <p>
              Preview shows 10 rows; all {source.length.toLocaleString()} rows are validated and
              will be staged.
            </p>
          )}
          {skipped > 0 && (
            <label className="grid-checkbox">
              <input
                type="checkbox"
                checked={skipConfirmed}
                onChange={(event) => setSkipConfirmed(event.target.checked)}
              />
              Skip the {skipped} unmapped source column{skipped === 1 ? '' : 's'}
            </label>
          )}
          {stageError && (
            <p className="grid-dialog-error" role="alert">
              {stageError}
            </p>
          )}
          {errors.length > 0 && (
            <div className="grid-dialog-error" role="alert">
              <strong>
                {errors.length.toLocaleString()} validation issue{errors.length === 1 ? '' : 's'}.
                No rows have been changed.
              </strong>
              <ul>
                {errors.slice(0, 30).map((error, index) => (
                  <li key={index}>{error}</li>
                ))}
              </ul>
              {errors.length > 30 && (
                <span>
                  {errors.length - 30} further issues. Correct the source file before importing.
                </span>
              )}
            </div>
          )}
        </div>
        <footer className="dialog-actions">
          <button type="button" className="subtle-button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary-button"
            type="submit"
            disabled={!!errors.length || (!!skipped && !skipConfirmed)}
          >
            Stage {source.length.toLocaleString()} rows
          </button>
        </footer>
      </form>
    </div>
  );
}
