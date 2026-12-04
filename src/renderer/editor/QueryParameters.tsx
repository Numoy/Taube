import { useState } from 'react';
import { bindSqlParameters, type ParameterBinding, type ParameterMode } from './sqlParameters';
import { useDialogFocus } from '../components/useDialogFocus';

const MAX_REMEMBERED_PARAMETERS = 200;
const remembered = new Map<string, ParameterBinding>();

function rememberParameter(key: string, binding: ParameterBinding) {
  if (remembered.has(key)) remembered.delete(key);
  remembered.set(key, binding);
  while (remembered.size > MAX_REMEMBERED_PARAMETERS) {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined) break;
    remembered.delete(oldest);
  }
}

interface Props {
  sql: string;
  names: string[];
  scope: string;
  onCancel(): void;
  onRun(sql: string): void;
}

export function QueryParameters({ sql, names, scope, onCancel, onRun }: Props) {
  const dialog = useDialogFocus<HTMLFormElement>(true);
  const [bindings, setBindings] = useState<Record<string, ParameterBinding>>(() =>
    Object.fromEntries(
      names.map((name) => [
        name,
        remembered.get(`${scope}\n${name}`) ?? { mode: 'value', text: '' },
      ]),
    ),
  );
  const change = (name: string, binding: Partial<ParameterBinding>) =>
    setBindings((current) => ({ ...current, [name]: { ...current[name], ...binding } }));
  const incomplete = names.some(
    (name) => bindings[name].mode === 'sql' && !bindings[name].text.trim(),
  );
  function run() {
    if (incomplete) return;
    for (const name of names) rememberParameter(`${scope}\n${name}`, bindings[name]);
    onRun(bindSqlParameters(sql, bindings));
  }
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <form
        ref={dialog}
        className="confirm-dialog query-parameters-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Query parameters"
        tabIndex={-1}
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <h2>Query parameters</h2>
        <p>
          Values are inserted as quoted literals. Choose SQL to insert a number list, expression or
          identifier exactly as typed.
        </p>
        {names.map((name, index) => (
          <div
            key={name}
            className="form-field"
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(90px, auto) 92px 1fr',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <code>:{name}</code>
            <select
              aria-label={`${name} kind`}
              value={bindings[name].mode}
              onChange={(event) => change(name, { mode: event.target.value as ParameterMode })}
            >
              <option value="value">Value</option>
              <option value="sql">SQL</option>
              <option value="null">NULL</option>
            </select>
            <input
              aria-label={name}
              autoFocus={index === 0}
              disabled={bindings[name].mode === 'null'}
              value={bindings[name].mode === 'null' ? '' : bindings[name].text}
              onChange={(event) => change(name, { text: event.target.value })}
            />
          </div>
        ))}
        <div className="dialog-actions">
          <button type="button" className="subtle-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="subtle-button" onClick={() => onRun(sql)}>
            Run as written
          </button>
          <button type="submit" className="primary-button" disabled={incomplete}>
            Run
          </button>
        </div>
      </form>
    </div>
  );
}
