import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { Reply } from '../../shared/types';
import type {
  SchemaConstraint,
  SchemaIndex,
  SchemaSnapshot,
  SchemaTable,
} from '../../shared/schemaDesign';
import { designNewTable, designTable, type ColumnEdit } from './schemaDesign';
import { useDialogFocus } from '../components/useDialogFocus';
import './schema-design.css';

export interface SchemaDesignerProps {
  sourceName: string;
  schema: string;
  table?: string;
  createNew?: boolean;
  readOnly?: boolean;
  onLoad(schema: string): Promise<Reply<SchemaSnapshot>>;
  onOpenSql(sql: string): void;
  onClose(): void;
}
const editColumns = (table: SchemaTable | undefined): ColumnEdit[] =>
  table?.columns.map((column) => ({ ...column, originalName: column.name })) ?? [];

const defaultNewTableColumns = (): ColumnEdit[] => [
  {
    name: 'id',
    dataType: 'bigint',
    nullable: false,
    defaultExpression: null,
    identity: 'a',
    identityOptions: null,
    generated: '',
    collation: null,
    originalName: null,
  },
];

export function SchemaDesigner(props: SchemaDesignerProps) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: props.onClose });
  const callbacks = useRef(props);
  callbacks.current = props;
  const [snapshot, setSnapshot] = useState<SchemaSnapshot | null>(null);
  const [selected, setSelected] = useState(props.table ?? '');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [creating, setCreating] = useState(!!props.createNew);
  const [newTableName, setNewTableName] = useState('new_table');
  const [primaryKeyColumns, setPrimaryKeyColumns] = useState<string[]>(['id']);
  const [tableComment, setTableComment] = useState('');
  const [commentTouched, setCommentTouched] = useState(false);
  const [columns, setColumns] = useState<ColumnEdit[]>(() =>
    props.createNew ? defaultNewTableColumns() : [],
  );
  const [indexes, setIndexes] = useState<SchemaIndex[]>([]);
  const [foreignKeys, setForeignKeys] = useState<SchemaConstraint[]>([]);
  const [extraConstraints, setExtraConstraints] = useState<SchemaConstraint[]>([]);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<'columns' | 'indexes' | 'references' | 'sql'>('columns');
  const [indexName, setIndexName] = useState(''),
    [indexColumns, setIndexColumns] = useState<string[]>([]),
    [indexMethod, setIndexMethod] = useState('btree'),
    [indexPredicate, setIndexPredicate] = useState(''),
    [unique, setUnique] = useState(false);
  const [foreignName, setForeignName] = useState(''),
    [foreignColumn, setForeignColumn] = useState(''),
    [referenceSchema, setReferenceSchema] = useState(props.schema),
    [referenceTable, setReferenceTable] = useState(''),
    [referenceColumn, setReferenceColumn] = useState(''),
    [deleteAction, setDeleteAction] = useState('a');
  const [constraintName, setConstraintName] = useState(''),
    [constraintKind, setConstraintKind] = useState<'c' | 'u'>('c'),
    [constraintExpr, setConstraintExpr] = useState(''),
    [constraintColumns, setConstraintColumns] = useState<string[]>([]);
  const clearDraftInputs = useCallback(() => {
    setIndexName('');
    setIndexColumns([]);
    setIndexMethod('btree');
    setIndexPredicate('');
    setUnique(false);
    setForeignName('');
    setForeignColumn('');
    setReferenceSchema(props.schema);
    setReferenceTable('');
    setReferenceColumn('');
    setDeleteAction('a');
    setConstraintName('');
    setConstraintExpr('');
    setConstraintColumns([]);
    setTableComment('');
    setCommentTouched(false);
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
        if (!callbacks.current.createNew) {
          const preferred = selectedRef.current || callbacks.current.table;
          const table =
            (preferred
              ? response.value.tables.find((item) => item.name === preferred)
              : undefined) ?? response.value.tables[0];
          setSelected(table?.name ?? '');
          setColumns(editColumns(table));
          setIndexes([]);
          setForeignKeys([]);
          setExtraConstraints([]);
          clearDraftInputs();
        }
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
  const table = creating ? undefined : snapshot?.tables.find((table) => table.name === selected);
  const review = creating
    ? designNewTable({
        schema: props.schema,
        tableName: newTableName,
        columns,
        primaryKeyColumns,
        indexes,
        foreignKeys,
        extraConstraints,
        tableComment: tableComment.trim() || null,
        existingTableNames: snapshot?.tables.map((item) => item.name),
      })
    : table
      ? designTable(
          table,
          columns,
          indexes,
          foreignKeys,
          extraConstraints,
          commentTouched ? { tableComment: tableComment.trim() || null } : undefined,
        )
      : { sql: '', errors: [], warnings: [] };
  const dirty = creating
    ? true
    : !!table &&
      (JSON.stringify(columns) !== JSON.stringify(editColumns(table)) ||
        !!indexes.length ||
        !!foreignKeys.length ||
        !!extraConstraints.length ||
        commentTouched);
  const remaining = columns.filter((column) => !column.removed);
  function update(at: number, patch: Partial<ColumnEdit>) {
    setColumns((previous) =>
      previous.map((column, index) => (index === at ? { ...column, ...patch } : column)),
    );
  }
  function reset() {
    if (creating) {
      setNewTableName('new_table');
      setPrimaryKeyColumns(['id']);
      setColumns(defaultNewTableColumns());
    } else {
      setColumns(editColumns(table));
    }
    setIndexes([]);
    setForeignKeys([]);
    setExtraConstraints([]);
    clearDraftInputs();
  }
  function addIndex() {
    if (!indexName || !indexColumns.length) return;
    setIndexes((previous) => [
      ...previous,
      {
        name: indexName,
        columns: indexColumns,
        method: indexMethod,
        unique,
        definition: '',
        predicate: indexPredicate.trim() || null,
        supported: true,
      },
    ]);
    setIndexName('');
    setIndexColumns([]);
    setIndexMethod('btree');
    setIndexPredicate('');
    setUnique(false);
  }
  function addForeignKey() {
    const srcCols = foreignColumn
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const refCols = referenceColumn
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (
      !foreignName ||
      !srcCols.length ||
      !referenceSchema ||
      !referenceTable ||
      srcCols.length !== refCols.length
    )
      return;
    setForeignKeys((previous) => [
      ...previous,
      {
        name: foreignName,
        kind: 'f',
        definition: '',
        columns: srcCols,
        referencedSchema: referenceSchema,
        referencedTable: referenceTable,
        referencedColumns: refCols,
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
  function addExtraConstraint() {
    if (!constraintName) return;
    if (constraintKind === 'c' && !constraintExpr.trim()) return;
    if (constraintKind === 'u' && !constraintColumns.length) return;
    setExtraConstraints((previous) => [
      ...previous,
      {
        name: constraintName,
        kind: constraintKind,
        definition: constraintKind === 'c' ? constraintExpr.trim() : '',
        columns: constraintKind === 'u' ? constraintColumns : [],
        referencedSchema: null,
        referencedTable: null,
        referencedColumns: [],
        onUpdate: 'a',
        onDelete: 'a',
        match: 's',
        deferrable: false,
        initiallyDeferred: false,
        validated: true,
      },
    ]);
    setConstraintName('');
    setConstraintExpr('');
    setConstraintColumns([]);
  }
  return (
    <div className="modal-backdrop">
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
          {creating ? (
            <label>
              New table name
              <input
                aria-label="New table name"
                value={newTableName}
                onChange={(event) => setNewTableName(event.target.value)}
              />
            </label>
          ) : (
            <label>
              Table
              <select
                aria-label="Design table"
                value={selected}
                disabled={busy || dirty}
                onChange={(event) => {
                  setSelected(event.target.value);
                  setColumns(
                    editColumns(
                      snapshot?.tables.find((table) => table.name === event.target.value),
                    ),
                  );
                  setIndexes([]);
                  setForeignKeys([]);
                  setExtraConstraints([]);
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
          )}
          <button
            type="button"
            disabled={busy || (!creating && dirty)}
            onClick={() => {
              if (creating) {
                setCreating(false);
                const first = snapshot?.tables[0];
                setSelected(first?.name ?? '');
                setColumns(editColumns(first));
              } else {
                setCreating(true);
                setNewTableName('new_table');
                setPrimaryKeyColumns(['id']);
                setColumns(defaultNewTableColumns());
              }
              setIndexes([]);
              setForeignKeys([]);
              setExtraConstraints([]);
              clearDraftInputs();
            }}
          >
            {creating ? 'Edit existing table' : 'Create new table'}
          </button>
          <button
            disabled={busy || (!creating && dirty)}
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
        ) : !creating && !table ? (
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
                        {creating && <th>PK</th>}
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
                          {creating && (
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Column ${at + 1} primary key`}
                                checked={primaryKeyColumns.includes(column.name)}
                                disabled={column.removed || !column.name}
                                onChange={(event) =>
                                  setPrimaryKeyColumns((prev) =>
                                    event.target.checked
                                      ? [...new Set([...prev, column.name])]
                                      : prev.filter((name) => name !== column.name),
                                  )
                                }
                              />
                            </td>
                          )}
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
                  <label className="schema-comment-field">
                    Table comment
                    <input
                      aria-label="Table comment"
                      placeholder="Optional COMMENT ON TABLE description"
                      value={tableComment}
                      onChange={(event) => {
                        setTableComment(event.target.value);
                        setCommentTouched(true);
                      }}
                    />
                  </label>
                </section>
              )}
              {tab === 'indexes' && (
                <section role="tabpanel" aria-label="Indexes">
                  <div className="schema-existing-list">
                    {(table?.indexes ?? []).map((index) => (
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
                          {index.method} ({index.columns.join(', ')})
                          {index.unique ? ' · unique' : ''}
                          {index.predicate ? ` · WHERE ${index.predicate}` : ''}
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
                      Method
                      <select
                        aria-label="New index method"
                        value={indexMethod}
                        onChange={(event) => setIndexMethod(event.target.value)}
                      >
                        <option value="btree">btree</option>
                        <option value="hash">hash</option>
                        <option value="gin">gin</option>
                        <option value="gist">gist</option>
                        <option value="brin">brin</option>
                        <option value="hnsw">hnsw</option>
                      </select>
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
                    <label>
                      Partial WHERE predicate
                      <input
                        aria-label="New index predicate"
                        placeholder="Optional, e.g. deleted_at IS NULL"
                        value={indexPredicate}
                        onChange={(event) => setIndexPredicate(event.target.value)}
                      />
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
                    {(table?.constraints ?? []).map((constraint) => (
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
                    {extraConstraints.map((item, at) => (
                      <div key={`extra-${at}`}>
                        <strong>New · {item.name}</strong>
                        <span>
                          {item.kind === 'u'
                            ? `UNIQUE (${item.columns.join(', ')})`
                            : `CHECK (${item.definition})`}
                        </span>
                        <button
                          onClick={() =>
                            setExtraConstraints((previous) =>
                              previous.filter((_, index) => index !== at),
                            )
                          }
                        >
                          Remove pending constraint
                        </button>
                      </div>
                    ))}
                  </div>
                  <h3>Add a foreign key</h3>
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
                  <h3>Add a CHECK or UNIQUE constraint</h3>
                  <div className="schema-design-fields">
                    <label>
                      Constraint name
                      <input
                        aria-label="Constraint name"
                        value={constraintName}
                        onChange={(event) => setConstraintName(event.target.value)}
                      />
                    </label>
                    <label>
                      Kind
                      <select
                        aria-label="Constraint kind"
                        value={constraintKind}
                        onChange={(event) => setConstraintKind(event.target.value as 'c' | 'u')}
                      >
                        <option value="c">CHECK</option>
                        <option value="u">UNIQUE</option>
                      </select>
                    </label>
                    {constraintKind === 'c' ? (
                      <label>
                        CHECK expression
                        <input
                          aria-label="Check expression"
                          placeholder="e.g. amount >= 0"
                          value={constraintExpr}
                          onChange={(event) => setConstraintExpr(event.target.value)}
                        />
                      </label>
                    ) : (
                      <label>
                        UNIQUE columns
                        <select
                          aria-label="Unique constraint columns"
                          multiple
                          value={constraintColumns}
                          onChange={(event) =>
                            setConstraintColumns(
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
                    )}
                  </div>
                  <button
                    disabled={
                      !constraintName ||
                      (constraintKind === 'c' ? !constraintExpr.trim() : !constraintColumns.length)
                    }
                    onClick={addExtraConstraint}
                  >
                    <Plus size={14} />
                    Add pending constraint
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
