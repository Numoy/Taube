import { useState } from 'react';
import type { GridColumn, GridValue } from '../../shared/types';
import { findGridColumnExtension } from '../extensions/registry';
import type { ExtensionHostContext } from '../extensions/types';
import {
  formatGridJson,
  gridArrayDelimiter,
  gridEditorKind,
  normalizeGridInput,
  validateGridValue,
} from './gridCellTypes';
import { useDialogFocus } from '../components/useDialogFocus';
import { JsonTreeViewer, parseJsonSafe } from './JsonTreeViewer';

export function GridCellDialog({
  column,
  initial,
  extensionHost,
  onApply,
  onClose,
}: {
  column: GridColumn;
  initial: GridValue;
  extensionHost?: ExtensionHostContext;
  onApply(value: GridValue): void;
  onClose(): void;
}) {
  const kind = gridEditorKind(column);
  const extensionEditor =
    kind === 'extension' ? findGridColumnExtension(column)?.cellEditor : undefined;
  const [mode, setMode] = useState(initial.kind);
  const [text, setText] = useState(() => {
    if (initial.kind !== 'value') return '';
    if (extensionEditor?.formatInitialValue) {
      return extensionEditor.formatInitialValue(initial.value, column);
    }
    return initial.value;
  });
  const [error, setError] = useState('');
  const dialog = useDialogFocus<HTMLFormElement>(true, { onEscape: onClose });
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
  const ExtensionEditorComponent = extensionEditor?.Component;
  return (
    <div className="modal-backdrop">
      <form
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog grid-data-dialog grid-cell-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${column.name} value`}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation();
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
              ) : ExtensionEditorComponent ? (
                <ExtensionEditorComponent
                  column={column}
                  value={text}
                  host={extensionHost}
                  onChange={(next) => {
                    setText(next);
                    setError('');
                  }}
                />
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
              {kind === 'json' && parseJsonSafe(text).ok && <JsonTreeViewer raw={text} />}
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
