import { useEffect, useRef, useState } from 'react';
import { Braces, ExternalLink, Type, X } from 'lucide-react';
import type { SchemaInfo } from '../../shared/types';
import type { SqlSymbol } from './sqlNavigation';
import { ColumnIcon, PrimaryKeyIcon, TableIcon } from '../components/DatabaseIcons';
import './sql-symbol-popup.css';

interface Props {
  symbols: SqlSymbol[];
  mode: 'documentation' | 'declaration' | 'usages';
  metadata?: SchemaInfo | null;
  onNavigate(symbol: SqlSymbol): void;
  onClose(): void;
}
function symbolLabel(symbol: SqlSymbol) {
  if (symbol.routineInfo)
    return `${symbol.routineInfo.schema}.${symbol.routineInfo.name}(${symbol.routineInfo.arguments})`;
  if (symbol.kind === 'alias' || symbol.kind === 'cte') return symbol.name;
  return [
    symbol.schema,
    symbol.kind === 'column' ? symbol.table : null,
    symbol.columnInfo?.name ?? symbol.name,
  ]
    .filter(Boolean)
    .join('.');
}
function SymbolIcon({ symbol }: { symbol: SqlSymbol }) {
  if (symbol.kind === 'column')
    return symbol.columnInfo?.primaryKey ? <PrimaryKeyIcon size={16} /> : <ColumnIcon size={16} />;
  if (symbol.kind === 'routine') return <Braces size={16} />;
  if (symbol.kind === 'type') return <Type size={16} />;
  return <TableIcon size={16} />;
}
export function SqlSymbolPopup({ symbols, mode, metadata, onNavigate, onClose }: Props) {
  const root = useRef<HTMLElement>(null);
  const [index, setIndex] = useState(0);
  const identity = symbols.map((symbol) => symbol.id).join('\0');
  const selected = symbols[Math.min(index, Math.max(0, symbols.length - 1))];
  const callbacks = useRef({ onClose, onNavigate });
  callbacks.current = { onClose, onNavigate };
  useEffect(() => {
    setIndex(0);
    const initial = document.activeElement;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== initial && root.current?.contains(document.activeElement))
        return;
      root.current
        ?.querySelector<HTMLElement>(
          symbols.length > 1
            ? '[role="option"][aria-selected="true"]'
            : '.sql-symbol-documentation',
        )
        ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [identity, mode, symbols.length]);
  if (!selected) return null;
  const table = selected.tableInfo;
  const column = selected.columnInfo;
  const routine = selected.routineInfo;
  const type = selected.typeInfo;
  const foreignKeys =
    metadata?.foreignKeys?.filter((key) => {
      const schema = table?.schema ?? selected.schema,
        name = table?.name ?? selected.table;
      return (
        (key.schema === schema &&
          key.table === name &&
          (!column || key.columns.includes(column.name))) ||
        (key.referencedSchema === schema &&
          key.referencedTable === name &&
          (!column || key.referencedColumns.includes(column.name)))
      );
    }) ?? [];
  return (
    <div
      className="sql-symbol-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) callbacks.current.onClose();
      }}
    >
      <section
        ref={root}
        tabIndex={-1}
        className={`sql-symbol-popup${symbols.length > 1 ? ' sql-symbol-multiple' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={
          mode === 'documentation'
            ? 'Quick Documentation'
            : mode === 'usages'
              ? 'Choose Symbol for Find Usages'
              : 'Choose Declaration'
        }
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            callbacks.current.onClose();
            return;
          }
          if (event.key !== 'Tab') return;
          const elements = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), [tabindex="0"]',
            ),
          ].filter((element) => element.tabIndex >= 0);
          if (!elements.length) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const at = elements.indexOf(document.activeElement as HTMLElement);
          elements[(at + (event.shiftKey ? -1 : 1) + elements.length) % elements.length].focus();
        }}
      >
        <header className="sql-symbol-heading">
          <h2>
            {mode === 'documentation'
              ? 'Quick Documentation'
              : mode === 'usages'
                ? 'Choose Symbol for Find Usages'
                : 'Choose Declaration'}
          </h2>
          <button
            className="icon-button"
            type="button"
            aria-label="Close SQL symbol popup"
            onClick={() => callbacks.current.onClose()}
          >
            <X size={15} />
          </button>
        </header>
        <div className="sql-symbol-body">
          {symbols.length > 1 && (
            <div
              className="sql-symbol-choices"
              role="listbox"
              aria-label="SQL symbols"
              onKeyDown={(event) => {
                const next =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? symbols.length - 1
                      : event.key === 'ArrowDown'
                        ? Math.min(index + 1, symbols.length - 1)
                        : event.key === 'ArrowUp'
                          ? Math.max(index - 1, 0)
                          : null;
                if (next !== null) {
                  event.preventDefault();
                  event.stopPropagation();
                  setIndex(next);
                  event.currentTarget
                    .querySelectorAll<HTMLElement>('[role="option"]')
                    .item(next)
                    ?.focus();
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  event.stopPropagation();
                  if (mode !== 'documentation') callbacks.current.onNavigate(selected);
                  else
                    root.current?.querySelector<HTMLElement>('.sql-symbol-documentation')?.focus();
                }
              }}
            >
              {symbols.map((symbol, at) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={at === index}
                  tabIndex={at === index ? 0 : -1}
                  key={symbol.id}
                  title={symbolLabel(symbol)}
                  onFocus={() => setIndex(at)}
                  onClick={() => {
                    setIndex(at);
                    if (mode !== 'documentation') callbacks.current.onNavigate(symbol);
                  }}
                >
                  <SymbolIcon symbol={symbol} />
                  <span>
                    <strong>{symbolLabel(symbol)}</strong>
                    <small>
                      {[symbol.dataType ?? symbol.routineInfo?.returnType, symbol.detail]
                        .filter(Boolean)
                        .join(' · ') || symbol.kind}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="sql-symbol-documentation" tabIndex={0} aria-label="Symbol documentation">
            <h3>
              <SymbolIcon symbol={selected} />
              <code>{symbolLabel(selected)}</code>
            </h3>
            {selected.detail && <p className="sql-symbol-detail">{selected.detail}</p>}
            <dl className="sql-symbol-properties">
              <div>
                <dt>Kind</dt>
                <dd>
                  {routine?.kind ??
                    (selected.kind === 'table' ? table?.kind : null) ??
                    selected.kind}
                </dd>
              </div>
              {selected.schema && (
                <div>
                  <dt>Schema</dt>
                  <dd>
                    <code>{selected.schema}</code>
                  </dd>
                </div>
              )}
              {selected.kind === 'column' && selected.table && (
                <div>
                  <dt>Table</dt>
                  <dd>
                    <code>{selected.table}</code>
                  </dd>
                </div>
              )}
              {selected.kind === 'alias' && table && (
                <div>
                  <dt>Source table</dt>
                  <dd>
                    <code>
                      {table.schema}.{table.name}
                    </code>
                  </dd>
                </div>
              )}
              {column && column.name !== selected.name && (
                <div>
                  <dt>Reference</dt>
                  <dd>
                    <code>{selected.name}</code>
                  </dd>
                </div>
              )}
              {selected.dataType && (
                <div>
                  <dt>Type</dt>
                  <dd>
                    <code>{selected.dataType}</code>
                  </dd>
                </div>
              )}
              {column && (
                <>
                  <div>
                    <dt>Nullable</dt>
                    <dd>{column.nullable ? 'Yes' : 'No'}</dd>
                  </div>
                  <div>
                    <dt>Primary key</dt>
                    <dd>{column.primaryKey ? 'Yes' : 'No'}</dd>
                  </div>
                </>
              )}
              {type && (
                <div>
                  <dt>Type kind</dt>
                  <dd>{type.kind}</dd>
                </div>
              )}
            </dl>
            {routine && (
              <pre className="sql-symbol-signature" aria-label="Routine signature">
                {routine.schema}.{routine.name}({routine.arguments}) → {routine.returnType}
              </pre>
            )}
            {table && !column && (
              <>
                <h4>Columns</h4>
                <table
                  className="sql-symbol-columns"
                  aria-label={`Columns of ${table.schema}.${table.name}`}
                >
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th>Nullable</th>
                      <th>Key</th>
                    </tr>
                  </thead>
                  <tbody>
                    {table.columns.map((item) => (
                      <tr key={item.name}>
                        <td>
                          <code>{item.name}</code>
                        </td>
                        <td>
                          <code>{item.dataType}</code>
                        </td>
                        <td>{item.nullable ? 'Yes' : 'No'}</td>
                        <td>{item.primaryKey ? 'Primary key' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {!!type?.values.length && (
              <>
                <h4>Enum values</h4>
                <ul className="sql-symbol-enum" aria-label="Enum values">
                  {type.values.map((value) => (
                    <li key={value}>
                      <code>{value}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {!!foreignKeys.length && (
              <>
                <h4>Foreign keys</h4>
                <ul className="sql-symbol-foreign-keys" aria-label="Foreign keys">
                  {foreignKeys.map((key, at) => (
                    <li key={at}>
                      <code>
                        {key.schema}.{key.table} ({key.columns.join(', ')}) → {key.referencedSchema}
                        .{key.referencedTable} ({key.referencedColumns.join(', ')})
                      </code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {selected.range && <p className="sql-symbol-local">Defined in this SQL console.</p>}
          </div>
        </div>
        <footer className="sql-symbol-footer">
          <span>{selected.range ? 'SQL declaration' : 'Database metadata'}</span>
          <button
            type="button"
            className="subtle-button"
            onClick={() => callbacks.current.onNavigate(selected)}
          >
            <ExternalLink size={13} />
            {mode === 'usages' ? 'Find Usages' : 'Go to Declaration'}
          </button>
          <button
            type="button"
            className="subtle-button"
            onClick={() => callbacks.current.onClose()}
          >
            Close
          </button>
        </footer>
      </section>
    </div>
  );
}
