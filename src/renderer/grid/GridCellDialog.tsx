import { useState } from 'react';
import type { GridColumn, GridValue } from '../../shared/types';
import {
  formatGridJson,
  gridArrayDelimiter,
  gridEditorKind,
  normalizeGridInput,
  validateGridValue,
} from './gridCellTypes';
import { useDialogFocus } from '../components/useDialogFocus';

export function GridCellDialog({
  column,
  initial,
  onApply,
  onClose,
}: {
  column: GridColumn;
  initial: GridValue;
  onApply(value: GridValue): void;
  onClose(): void;
}) {
  const kind = gridEditorKind(column);
  const [mode, setMode] = useState(initial.kind);
  const [text, setText] = useState(initial.kind === 'value' ? initial.value : '');
  const [error, setError] = useState('');
  const dialog = useDialogFocus<HTMLFormElement>(true);
  const picker =
    kind === 'date'
      ? 'date'
      : kind === 'time'
        ? 'time'
        : kind === 'timestamp'
          ? 'datetime-local'
          : null;
  function apply() {
    try {
      const value: GridValue =
        mode === 'value' ? { kind: mode, value: normalizeGridInput(column, text) } : { kind: mode };
      const failure = validateGridValue(column, value);
      if (failure) {
        setError(failure);
        return;
      }
      onApply(value);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  function format() {
    if (kind !== 'array' && kind !== 'json') return;
    try {
      setText(formatGridJson(text, kind, gridArrayDelimiter(column)));
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  function pickTemporal(value: string) {
    if (!value) return;
    const zone =
      kind === 'date'
        ? null
        : /\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?|[a-z_]+\/[a-z_/]+|[a-z]{2,5})$/i.exec(
            text,
          )?.[1];
    setText(value.replace('T', ' ') + (zone ? ` ${zone}` : ''));
    setError('');
  }
  return (
    <div className="modal-backdrop">
      <form
        ref={dialog}
        className="confirm-dialog grid-data-dialog grid-cell-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${column.name} value`}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            apply();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <header className="grid-dialog-header">
          <h2>{column.name}</h2>
        </header>
        <div className="grid-dialog-body">
          <p>{column.dataType ?? 'Text'} · Changes stay local until Submit or Commit.</p>
          <label>
            Value kind
            <select
              aria-label="Cell value kind"
              value={mode}
              onChange={(event) => {
                setMode(event.target.value as GridValue['kind']);
                setError('');
              }}
            >
              <option value="value">Value (empty text is an empty string)</option>
              <option value="null" disabled={!column.nullable}>
                SQL NULL
              </option>
              <option value="default">Database DEFAULT</option>
            </select>
          </label>
          {mode === 'value' && (
            <>
              {kind === 'enum' ? (
                <label>
                  Value
                  <select
                    aria-label={`Edit ${column.name}`}
                    value={text}
                    onChange={(event) => {
                      setText(event.target.value);
                      setError('');
                    }}
                  >
                    {!column.enumValues?.includes(text) && (
                      <option value={text}>{text || 'Choose a value'}</option>
                    )}
                    {column.enumValues?.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <label>
                  {kind === 'array'
                    ? 'JSON array or PostgreSQL array literal'
                    : kind === 'json'
                      ? 'JSON value'
                      : 'Value'}
                  <textarea
                    aria-label={`Edit ${column.name}`}
                    rows={8}
                    value={text}
                    onChange={(event) => {
                      setText(event.target.value);
                      setError('');
                    }}
                    spellCheck={false}
                  />
                </label>
              )}
              {picker && (
                <label>
                  Choose {kind}
                  <input
                    aria-label={`Choose ${kind}`}
                    type={picker}
                    step={kind === 'date' ? undefined : 'any'}
                    onChange={(event) => pickTemporal(event.target.value)}
                  />
                </label>
              )}
              {(kind === 'array' || kind === 'json') && (
                <button type="button" className="subtle-button" onClick={format}>
                  Format {kind === 'array' ? 'array as JSON' : 'JSON'}
                </button>
              )}
            </>
          )}
          {error && (
            <p className="grid-dialog-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="dialog-actions">
          <button type="button" className="subtle-button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" type="submit">
            Apply value
          </button>
        </footer>
      </form>
    </div>
  );
}
