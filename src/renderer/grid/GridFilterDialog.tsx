import { useState } from 'react';
import type { GridFilter, ResultColumn } from '../../shared/types';
import { useDialogFocus } from '../components/useDialogFocus';

const operators: [GridFilter['operator'], string][] = [
  ['eq', 'equals'],
  ['neq', 'does not equal'],
  ['contains', 'contains'],
  ['gt', 'greater than'],
  ['gte', 'greater than or equal'],
  ['lt', 'less than'],
  ['lte', 'less than or equal'],
  ['between', 'between'],
  ['isNull', 'is NULL'],
  ['isNotNull', 'is not NULL'],
];

export function GridFilterDialog({
  columns,
  filters,
  onApply,
  onClose,
}: {
  columns: ResultColumn[];
  filters: GridFilter[];
  onApply(filters: GridFilter[]): Promise<void>;
  onClose(): void;
}) {
  const [conditions, setConditions] = useState(filters);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useDialogFocus<HTMLFormElement>(true);
  function update(index: number, change: Partial<GridFilter>) {
    setConditions(
      conditions.map((condition, current) =>
        current === index ? { ...condition, ...change } : condition,
      ),
    );
  }
  async function apply() {
    setBusy(true);
    setError('');
    try {
      await onApply(
        conditions.map((condition) =>
          ['isNull', 'isNotNull'].includes(condition.operator)
            ? { column: condition.column, operator: condition.operator }
            : {
                ...condition,
                value: condition.value ?? '',
                upper: condition.operator === 'between' ? (condition.upper ?? '') : undefined,
              },
        ),
      );
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <form
        ref={dialog}
        className="confirm-dialog grid-data-dialog grid-filter-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Database row filters"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            onClose();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void apply();
        }}
      >
        <header className="grid-dialog-header">
          <h2>Database Row Filters</h2>
        </header>
        <div className="grid-dialog-body">
          <p>
            All conditions must match. PostgreSQL applies these conditions before sorting, counting
            and paging. Contains matches literal, case-sensitive text. The toolbar search only
            searches the loaded page.
          </p>
          <fieldset disabled={busy}>
            {conditions.map((condition, index) => (
              <div className="grid-filter-condition" key={index}>
                <select
                  aria-label={`Filter ${index + 1} column`}
                  value={condition.column}
                  onChange={(event) => update(index, { column: Number(event.target.value) })}
                >
                  {columns.map((column, index) => (
                    <option key={index} value={index}>
                      {column.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`Filter ${index + 1} operator`}
                  value={condition.operator}
                  onChange={(event) =>
                    update(index, { operator: event.target.value as GridFilter['operator'] })
                  }
                >
                  {operators.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                {!['isNull', 'isNotNull'].includes(condition.operator) && (
                  <input
                    aria-label={`Filter ${index + 1} value`}
                    value={condition.value ?? ''}
                    onChange={(event) => update(index, { value: event.target.value })}
                  />
                )}
                {condition.operator === 'between' && (
                  <input
                    aria-label={`Filter ${index + 1} upper value`}
                    value={condition.upper ?? ''}
                    onChange={(event) => update(index, { upper: event.target.value })}
                  />
                )}
                <button
                  type="button"
                  aria-label={`Remove filter ${index + 1}`}
                  onClick={() =>
                    setConditions(conditions.filter((_, current) => current !== index))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="subtle-button"
              disabled={conditions.length >= 20}
              onClick={() =>
                setConditions([...conditions, { column: 0, operator: 'eq', value: '' }])
              }
            >
              Add condition
            </button>
            {conditions.length > 0 && (
              <button type="button" className="subtle-button" onClick={() => setConditions([])}>
                Clear all conditions
              </button>
            )}
          </fieldset>
          {error && (
            <p className="grid-dialog-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="dialog-actions">
          <button type="button" className="subtle-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={busy} type="submit">
            {busy ? 'Applying…' : 'Apply filters'}
          </button>
        </footer>
      </form>
    </div>
  );
}
