import { useEffect, useMemo, useRef, useState } from 'react';
import { Database, Search, X } from 'lucide-react';
import type { TableInfo } from '../../shared/types';

export const tableKey = (table: Pick<TableInfo, 'schema' | 'name'>) =>
  JSON.stringify([table.schema, table.name]);

export function parseTableKeys(keys: readonly string[]): Pick<TableInfo, 'schema' | 'name'>[] {
  return keys.flatMap((raw) => {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) &&
        parsed.length === 2 &&
        typeof parsed[0] === 'string' &&
        typeof parsed[1] === 'string'
        ? [{ schema: parsed[0], name: parsed[1] }]
        : [];
    } catch {
      return [];
    }
  });
}

function columnPreview(table: TableInfo): string {
  if (!table.columns.length) return 'Columns load on connect';
  const shown = table.columns.slice(0, 4).map((column) => {
    const type = column.dataType.split('(')[0].trim();
    return `${column.name} ${type}${column.primaryKey ? ' PK' : ''}`;
  });
  const extra = table.columns.length - shown.length;
  return extra > 0 ? `${shown.join(' · ')} · +${extra}` : shown.join(' · ');
}

export function AssistantContextPicker({
  tables,
  selectedKeys,
  sourceName,
  onChange,
  onClose,
}: {
  tables: TableInfo[];
  selectedKeys: string[];
  sourceName: string;
  onChange(keys: string[]): void;
  onClose(): void;
}) {
  const [filter, setFilter] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  useEffect(() => {
    searchInput.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        const trigger = (event.target as Element).closest?.('.assistant-context-tables-chip');
        if (!trigger) onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const query = filter.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return tables;
    return tables.filter((table) => {
      const full = `${table.schema}.${table.name}`.toLowerCase();
      return (
        full.includes(query) ||
        table.columns.some((column) => column.name.toLowerCase().includes(query))
      );
    });
  }, [tables, query]);

  function toggle(key: string, checked: boolean) {
    const next = new Set(selectedKeys);
    if (checked) {
      if (next.size >= 120) return;
      next.add(key);
    } else {
      next.delete(key);
    }
    onChange([...next]);
  }

  function selectShown() {
    const next = new Set(selectedKeys);
    for (const table of filtered) {
      if (next.size >= 120) break;
      next.add(tableKey(table));
    }
    onChange([...next]);
  }

  return (
    <div
      ref={root}
      className="assistant-context-picker"
      role="dialog"
      aria-label="Table structure context"
    >
      <div className="assistant-context-picker-head">
        <div className="assistant-context-picker-title">
          <Database size={13} aria-hidden="true" />
          <strong>
            {selectedKeys.length
              ? `${selectedKeys.length} ${selectedKeys.length === 1 ? 'table' : 'tables'} pinned`
              : `Auto · ${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`}
          </strong>
        </div>
        <div className="assistant-context-picker-actions">
          {selectedKeys.length > 0 && (
            <button type="button" className="assistant-picker-link" onClick={() => onChange([])}>
              Auto (reset)
            </button>
          )}
          {filtered.length > 0 && (
            <button type="button" className="assistant-picker-link" onClick={selectShown}>
              Select shown
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label="Close table context picker"
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
      </div>
      {tables.length > 0 ? (
        <>
          <label className="assistant-context-picker-search">
            <Search size={13} aria-hidden="true" />
            <input
              ref={searchInput}
              aria-label="Filter tables or columns"
              placeholder="Filter tables or columns…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
          <div className="assistant-context-picker-list">
            {!filtered.length && (
              <p className="assistant-context-picker-empty" role="status">
                No tables or columns match “{filter}”.
              </p>
            )}
            {filtered.map((table) => {
              const key = tableKey(table);
              const checked = selectedSet.has(key);
              const fullColumns = table.columns
                .map(
                  (column) =>
                    `${column.name}: ${column.dataType}${column.primaryKey ? ' (PK)' : ''}${column.nullable ? '' : ' NOT NULL'}`,
                )
                .join('\n');
              return (
                <label
                  key={key}
                  className={`assistant-context-picker-row ${checked ? 'selected' : ''}`}
                  title={fullColumns || `${table.schema}.${table.name}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selectedKeys.length >= 120}
                    onChange={(event) => toggle(key, event.currentTarget.checked)}
                  />
                  <span className="assistant-context-picker-row-info">
                    <span className="assistant-context-picker-row-top">
                      <code>
                        {table.schema}.{table.name}
                      </code>
                      <small>{table.columns.length} cols</small>
                    </span>
                    <span className="assistant-context-picker-cols">{columnPreview(table)}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <p className="assistant-context-picker-note">
            {selectedKeys.length
              ? 'Only pinned table structures (DDL, keys, FKs) are sent. Clear to return to automatic selection.'
              : `Auto includes all table structures from ${sourceName} that fit the context budget.`}
          </p>
        </>
      ) : (
        <p className="assistant-context-picker-empty">
          No cached tables loaded for {sourceName} yet. Schema structures are still read
          automatically when you send a message, or connect to browse and pin tables.
        </p>
      )}
    </div>
  );
}
