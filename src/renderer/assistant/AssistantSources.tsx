import { useState } from 'react';
import { ChevronDown, Database, KeyRound, Search } from 'lucide-react';
import type { TableInfo } from '../../shared/types';
import { quoteIdentifier } from '../editor/completion';
import './assistant-sources.css';

export function AssistantSources({
  tables,
  onMention,
}: {
  tables: TableInfo[];
  onMention(name: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [disclosures, setDisclosures] = useState<Record<string, boolean>>({});
  if (!tables.length) return null;
  const query = filter.trim().toLowerCase();
  const matches = open
    ? tables.flatMap((table) => {
        const label = `${table.schema}.${table.name}`;
        const columns = label.toLowerCase().includes(query)
          ? table.columns
          : table.columns.filter((column) => column.name.toLowerCase().includes(query));
        return columns.length || label.toLowerCase().includes(query)
          ? [{ table, label, columns }]
          : [];
      })
    : [];
  return (
    <section
      className="assistant-sources"
      aria-label="Table definitions supplied for the final answer"
    >
      <button
        type="button"
        className="assistant-sources-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Database size={13} aria-hidden="true" />
        Definitions for this answer
        <span>
          {tables.length} {tables.length === 1 ? 'table' : 'tables'}
        </span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div className="assistant-sources-browser">
          <label className="assistant-sources-search">
            <Search size={13} aria-hidden="true" />
            <input
              aria-label="Find a table or column in this answer"
              placeholder="Find table or column…"
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
                setDisclosures({});
              }}
            />
          </label>
          <div className="assistant-sources-list">
            {!matches.length && <p role="status">No matching tables or columns.</p>}
            {matches.map(({ table, label, columns }) => {
              const qualified = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
              const columnMatch = !!query && !label.toLowerCase().includes(query);
              const shown = disclosures[qualified] ?? columnMatch;
              return (
                <section key={qualified} className="assistant-source-table">
                  <button
                    type="button"
                    className="assistant-source-name"
                    aria-expanded={shown}
                    onClick={() =>
                      setDisclosures((current) => ({ ...current, [qualified]: !shown }))
                    }
                  >
                    <ChevronDown size={12} aria-hidden="true" />
                    <code>{label}</code>
                    <span>
                      {table.columns.length} {table.columns.length === 1 ? 'column' : 'columns'}
                    </span>
                  </button>
                  {shown && (
                    <div className="assistant-source-detail">
                      {columns.length > 0 && (
                        <dl>
                          {columns.map((column) => (
                            <div key={column.name}>
                              <dt>
                                <code>{column.name}</code>
                                {column.primaryKey && (
                                  <KeyRound size={11} aria-label="Primary key" />
                                )}
                              </dt>
                              <dd>{column.dataType}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      <button
                        type="button"
                        className="subtle-button"
                        aria-label={`Mention ${label} in your message`}
                        onClick={() => onMention(qualified)}
                      >
                        Mention in chat
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
