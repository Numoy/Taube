import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { Reply } from '../../shared/types';
import type {
  SchemaConstraint,
  SchemaIndex,
  SchemaSnapshot,
  SchemaTable,
} from '../../shared/schemaDesign';
import { designTable, type ColumnEdit } from './schemaDesign';
import { useDialogFocus } from '../components/useDialogFocus';
import './schema-design.css';

export interface SchemaDesignerProps {
  sourceName: string;
  schema: string;
  table?: string;
  readOnly?: boolean;
  onLoad(schema: string): Promise<Reply<SchemaSnapshot>>;
  onOpenSql(sql: string): void;
  onClose(): void;
}
const editColumns = (table: SchemaTable | undefined): ColumnEdit[] =>
  table?.columns.map((column) => ({ ...column, originalName: column.name })) ?? [];

export function SchemaDesigner(props: SchemaDesignerProps) {
  const dialog = useDialogFocus<HTMLDivElement>(true);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [snapshot, setSnapshot] = useState<SchemaSnapshot | null>(null);
  const [selected, setSelected] = useState(props.table ?? '');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [columns, setColumns] = useState<ColumnEdit[]>([]);
  const [indexes, setIndexes] = useState<SchemaIndex[]>([]);
  const [foreignKeys, setForeignKeys] = useState<SchemaConstraint[]>([]);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<'columns' | 'indexes' | 'references' | 'sql'>('columns');
  const [indexName, setIndexName] = useState(''),
    [indexColumns, setIndexColumns] = useState<string[]>([]),
    [unique, setUnique] = useState(false);
  const [foreignName, setForeignName] = useState(''),
    [foreignColumn, setForeignColumn] = useState(''),
    [referenceSchema, setReferenceSchema] = useState(props.schema),
    [referenceTable, setReferenceTable] = useState(''),
    [referenceColumn, setReferenceColumn] = useState(''),
    [deleteAction, setDeleteAction] = useState('a');
  const clearDraftInputs = useCallback(() => {
    setIndexName('');
    setIndexColumns([]);
    setUnique(false);
    setForeignName('');
    setForeignColumn('');
    setReferenceSchema(props.schema);
    setReferenceTable('');
    setReferenceColumn('');
    setDeleteAction('a');
  }, [props.schema]);
  useEffect(() => {
    let live = true;
    void callbacks.current
      .onLoad(props.schema)
      .then((response) => {
        if (!live) return;
        setBusy(false);
        if (!response.ok) {
          setError(response.error.message);
          return;
        }
        setSnapshot(response.value);
        const preferred = selectedRef.current || callbacks.current.table;
        const table =
          (preferred ? response.value.tables.find((item) => item.name === preferred) : undefined) ??
          response.value.tables[0];
        setSelected(table?.name ?? '');
        setColumns(editColumns(table));
        setIndexes([]);
        setForeignKeys([]);
        clearDraftInputs();
        setError('');
      })
      .catch(() => {
        if (live) {
          setBusy(false);
          setError('Could not load the table structure.');
        }
      });
    return () => {
      live = false;
    };
  }, [props.schema, revision, clearDraftInputs]);
  const table = snapshot?.tables.find((table) => table.name === selected);
  const review = table
    ? designTable(table, columns, indexes, foreignKeys)
    : { sql: '', errors: [], warnings: [] };
  const dirty =
    !!table &&
    (JSON.stringify(columns) !== JSON.stringify(editColumns(table)) ||
      !!indexes.length ||
      !!foreignKeys.length);
  const remaining = columns.filter((column) => !column.removed);
  function update(at: number, patch: Partial<ColumnEdit>) {
    setColumns((previous) =>
      previous.map((column, index) => (index === at ? { ...column, ...patch } : column)),
    );
  }
  function reset() {
    setColumns(editColumns(table));
    setIndexes([]);
    setForeignKeys([]);
    clearDraftInputs();
  }
  function addIndex() {
    if (!indexName || !indexColumns.length) return;
    setIndexes((previous) => [
      ...previous,
      {
        name: indexName,
        columns: indexColumns,
        method: 'btree',
        unique,
        definition: '',
        predicate: null,
        supported: true,
      },
    ]);
    setIndexName('');
    setIndexColumns([]);
    setUnique(false);
  }
  function addForeignKey() {
    if (
      ![foreignName, foreignColumn, referenceSchema, referenceTable, referenceColumn].every(Boolean)
    )
      return;
    setForeignKeys((previous) => [
      ...previous,
      {
        name: foreignName,
        kind: 'f',
        definition: '',
        columns: [foreignColumn],
        referencedSchema: referenceSchema,
        referencedTable: referenceTable,
        referencedColumns: [referenceColumn],
        onUpdate: 'a',
        onDelete: deleteAction,
        match: 's',
        deferrable: false,
        initiallyDeferred: false,
        validated: true,
      },
    ]);
    setForeignName('');
    setForeignColumn('');
    setReferenceTable('');
    setReferenceColumn('');
  }
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Table designer"
        tabIndex={-1}
        className="schema-design-dialog"
        aria-busy={busy}
      >
        <header>
          <div>
            <h2>Table designer</h2>
            <p>
              {props.sourceName} · {props.schema}
            </p>
          </div>
          <button className="icon-button" aria-label="Close table designer" onClick={props.onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="schema-design-controls">
          <label>
            Table
            <select
              aria-label="Design table"
              value={selected}
              disabled={busy || dirty}
              onChange={(event) => {
                setSelected(event.target.value);
                setColumns(
                  editColumns(snapshot?.tables.find((table) => table.name === event.target.value)),
                );
                setIndexes([]);
                setForeignKeys([]);
                clearDraftInputs();
              }}
            >
              <option value="">Select a table</option>
              {snapshot?.tables.map((table) => (
                <option key={table.name} value={table.name}>
                  {table.name}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={busy || dirty}
            onClick={() => {
              setBusy(true);
              setRevision((value) => value + 1);
            }}
          >
            <RefreshCw size={14} />
            Refresh structure
          </button>
          {dirty && <button onClick={reset}>Reset changes</button>}
        </div>
        {error && (
          <p className="schema-design-error" role="alert">
            {error}
          </p>
        )}
        {props.readOnly && (
          <p className="schema-design-note">
            This data source is read-only. You can inspect and preview SQL; opening changes for
            execution is disabled.
          </p>
        )}
        {busy ? (
          <p className="schema-design-empty" role="status">
            Reading current catalog structure…
          </p>
        ) : !table ? (
          <p className="schema-design-empty">No tables are available in this schema.</p>
        ) : (
          <>
            <div className="schema-design-tabs" role="tablist" aria-label="Table properties">
              {(['columns', 'indexes', 'references', 'sql'] as const).map((name, index, list) => (
                <button
                  key={name}
                  role="tab"
                  aria-selected={tab === name}
                  tabIndex={tab === name ? 0 : -1}
                  onClick={() => setTab(name)}
                  onKeyDown={(event) => {
                    const move =
                      event.key === 'ArrowRight'
                        ? 1
                        : event.key === 'ArrowLeft'
                          ? -1
                          : event.key === 'Home'
                            ? -index
                            : event.key === 'End'
                              ? list.length - 1 - index
                              : null;
                    if (move === null) return;
                    event.preventDefault();
                    const nextIndex = (index + move + list.length) % list.length;
                    setTab(list[nextIndex]);
                    const buttons =
                      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                        '[role="tab"]',
                      );
                    buttons?.[nextIndex]?.focus();
                  }}
                >
                  {name === 'sql'
                    ? 'SQL preview'
                    : name === 'references'
                      ? 'Keys & constraints'
                      : name[0].toUpperCase() + name.slice(1)}
                </button>
              ))}
            </div>
            <div className="schema-design-content">
              {tab === 'columns' && (
                <section role="tabpanel" aria-label="Columns">
                  <table className="schema-column-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Type</th>
                        <th>Nullable</th>
                        <th>Default / generated expression</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {columns.map((column, at) => (
                        <tr key={at} className={column.removed ? 'removed' : ''}>
                          <td>
                            <input
                              aria-label={`Column ${at + 1} name`}
                              value={column.name}
                              disabled={column.removed || !!column.generated || !!column.identity}
                              onChange={(event) => update(at, { name: event.target.value })}
                            />
                          </td>
                          <td>
                            <input
                              aria-label={`Column ${at + 1} type`}
                              value={column.dataType}
                              disabled={column.removed || !!column.generated || !!column.identity}
                              onChange={(event) => update(at, { dataType: event.target.value })}
                            />
                            {(column.identity || column.generated) && (
                              <small>
                                {column.identity ? 'Identity · preserved' : 'Generated · preserved'}
                              </small>
                            )}
                          </td>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Column ${at + 1} nullable`}
                              checked={column.nullable}
                              disabled={column.removed || !!column.identity}
                              onChange={(event) => update(at, { nullable: event.target.checked })}
                            />
                          </td>
                          <td>
                            <input
                              aria-label={`Column ${at + 1} default`}
                              value={column.defaultExpression ?? ''}
                              placeholder="No default"
                              disabled={column.removed || !!column.generated || !!column.identity}
                              onChange={(event) =>
                                update(at, {
                                  defaultExpression:
                                    event.target.value === '' ? null : event.target.value,
                                })
                              }
                            />
                          </td>
                          <td>
                            <button
                              aria-label={`${column.removed ? 'Restore' : 'Remove'} column ${at + 1}`}
                              onClick={() =>
                                column.originalName
                                  ? update(at, { removed: !column.removed })
                                  : setColumns((previous) =>
                                      previous.filter((_, index) => index !== at),
                                    )
                              }
                            >
                              {column.removed ? 'Restore' : <Trash2 size={14} />}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <button
                    className="schema-add-button"
                    onClick={() =>
                      setColumns((previous) => [
                        ...previous,
                        {
                          name: '',
                          dataType: 'text',
                          nullable: true,
                          defaultExpression: null,
                          identity: '',
                          identityOptions: null,
                          generated: '',
                          collation: null,
                          originalName: null,
                        },
                      ])
                    }
                  >
                    <Plus size={14} />
                    Add column
                  </button>
                </section>
              )}
              {tab === 'indexes' && (
                <section role="tabpanel" aria-label="Indexes">
                  <div className="schema-existing-list">
                    {table.indexes.map((index) => (
                      <div key={index.name}>
                        <strong>{index.name}</strong>
                        <code>{index.definition}</code>
                        {!index.supported && (
                          <small>Advanced index options are preserved; edit them using SQL.</small>
                        )}
                      </div>
                    ))}
                    {indexes.map((index, at) => (
                      <div key={`new-${at}`}>
                        <strong>New · {index.name}</strong>
                        <span>
                          {index.columns.join(', ')}
                          {index.unique ? ' · unique' : ''}
                        </span>
                        <button
                          onClick={() =>
                            setIndexes((previous) => previous.filter((_, index) => index !== at))
                          }
                        >
                          Remove pending index
                        </button>
                      </div>
                    ))}
                  </div>
                  <h3>Add an index</h3>
                  <div className="schema-design-fields">
                    <label>
                      Index name
                      <input
                        aria-label="New index name"
                        value={indexName}
                        onChange={(event) => setIndexName(event.target.value)}
                      />
                    </label>
                    <label>
                      Columns
                      <select
                        aria-label="New index columns"
                        multiple
                        value={indexColumns}
                        onChange={(event) =>
                          setIndexColumns(
                            [...event.target.selectedOptions].map((option) => option.value),
                          )
                        }
                      >
                        {remaining.map((column, at) => (
                          <option key={at} value={column.name}>
                            {column.name || '(unnamed)'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="schema-check">
                      <input
                        type="checkbox"
                        checked={unique}
                        onChange={(event) => setUnique(event.target.checked)}
                      />
                      Unique index
                    </label>
                  </div>
                  <button disabled={!indexName || !indexColumns.length} onClick={addIndex}>
                    <Plus size={14} />
                    Add pending index
                  </button>
                </section>
              )}
              {tab === 'references' && (
                <section role="tabpanel" aria-label="Keys and constraints">
                  <div className="schema-existing-list">
                    {table.constraints.map((constraint) => (
                      <div key={constraint.name}>
                        <strong>{constraint.name}</strong>
                        <code>{constraint.definition}</code>
                      </div>
                    ))}
                    {foreignKeys.map((key, at) => (
                      <div key={`new-${at}`}>
                        <strong>New · {key.name}</strong>
                        <span>
                          {key.columns.join(', ')} → {key.referencedSchema}.{key.referencedTable} (
                          {key.referencedColumns.join(', ')})
                        </span>
                        <button
                          onClick={() =>
                            setForeignKeys((previous) =>
                              previous.filter((_, index) => index !== at),
                            )
                          }
                        >
                          Remove pending foreign key
                        </button>
                      </div>
                    ))}
                  </div>
                  <h3>Add a single-column foreign key</h3>
                  <div className="schema-design-fields">
                    <label>
                      Constraint name
                      <input
                        aria-label="Foreign key name"
                        value={foreignName}
                        onChange={(event) => setForeignName(event.target.value)}
                      />
                    </label>
                    <label>
                      Column
                      <select
                        aria-label="Foreign key column"
                        value={foreignColumn}
                        onChange={(event) => setForeignColumn(event.target.value)}
                      >
                        <option value="">Select column</option>
                        {remaining.map((column, at) => (
                          <option key={at} value={column.name}>
                            {column.name || '(unnamed)'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Referenced schema
                      <input
                        aria-label="Referenced schema"
                        value={referenceSchema}
                        onChange={(event) => setReferenceSchema(event.target.value)}
                      />
                    </label>
                    <label>
                      Referenced table
                      <input
                        aria-label="Referenced table"
                        value={referenceTable}
                        onChange={(event) => setReferenceTable(event.target.value)}
                      />
                    </label>
                    <label>
                      Referenced column
                      <input
                        aria-label="Referenced column"
                        value={referenceColumn}
                        onChange={(event) => setReferenceColumn(event.target.value)}
                      />
                    </label>
                    <label>
                      On delete
                      <select
                        aria-label="Foreign key on delete"
                        value={deleteAction}
                        onChange={(event) => setDeleteAction(event.target.value)}
                      >
                        <option value="a">No action</option>
                        <option value="r">Restrict</option>
                        <option value="c">Cascade</option>
                        <option value="n">Set null</option>
                        <option value="d">Set default</option>
                      </select>
                    </label>
                  </div>
                  <button
                    disabled={
                      ![
                        foreignName,
                        foreignColumn,
                        referenceSchema,
                        referenceTable,
                        referenceColumn,
                      ].every(Boolean)
                    }
                    onClick={addForeignKey}
                  >
                    <Plus size={14} />
                    Add pending foreign key
                  </button>
                </section>
              )}
              {tab === 'sql' && (
                <section role="tabpanel" aria-label="SQL preview">
                  <p>
                    Review the statements, then open a console bound to {props.sourceName}. Nothing
                    runs until you execute it.
                  </p>
                  {review.errors.map((error) => (
                    <p role="alert" className="schema-design-error" key={error}>
                      {error}
                    </p>
                  ))}
                  {review.warnings.map((warning) => (
                    <p className="schema-design-warning" key={warning}>
                      {warning}
                    </p>
                  ))}
                  <textarea
                    aria-label="Table change SQL"
                    readOnly
                    value={review.sql}
                    placeholder="Change a column, add an index or add a foreign key to generate SQL."
                    spellCheck={false}
                  />
                </section>
              )}
            </div>
            <footer>
              <p>
                {review.errors.length
                  ? `${review.errors.length} ${review.errors.length === 1 ? 'issue' : 'issues'} to resolve in SQL preview`
                  : dirty
                    ? 'Pending structure changes · SQL review required'
                    : 'Fresh catalog snapshot · no pending changes'}
              </p>
              <button onClick={props.onClose}>Cancel</button>
              {tab !== 'sql' ? (
                <button className="primary-button" disabled={!dirty} onClick={() => setTab('sql')}>
                  Review SQL
                </button>
              ) : (
                <button
                  className="primary-button"
                  disabled={!review.sql || !!review.errors.length || props.readOnly}
                  onClick={() => props.onOpenSql(review.sql)}
                >
                  Open changes in console
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
