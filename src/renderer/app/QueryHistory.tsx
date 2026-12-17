import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { QueryConsoleIcon } from '../components/DatabaseIcons';

interface QueryHistoryProps {
  projectName: string;
  sourceName?: string;
  history: { sql: string; time: string; duration: number }[];
  onOpen(sql: string): void;
}

export function QueryHistory({ projectName, sourceName, history, onOpen }: QueryHistoryProps) {
  const [search, setSearch] = useState('');
  const matches = useMemo(() => {
    const term = search.trim().toLowerCase();
    return history.flatMap((entry, index) => {
      const position = term ? entry.sql.toLowerCase().indexOf(term) : 0;
      if (position < 0) return [];
      const start = position > 100 ? position - 40 : 0;
      const end = start + 150;
      const preview =
        (start ? '…' : '') + entry.sql.slice(start, end) + (end < entry.sql.length ? '…' : '');
      return [{ entry, index, preview }];
    });
  }, [history, search]);

  return (
    <>
      <div className="project-history-note">
        <span title={projectName}>{projectName}</span>
        <span aria-live="polite">
          {matches.length} {matches.length === 1 ? 'query' : 'queries'}
        </span>
      </div>
      {history.length > 0 && (
        <div className="history-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search query history"
            placeholder="Search past SQL"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearch('');
            }}
          />
        </div>
      )}
      <div className="query-history">
        {matches.map(({ entry, index, preview }) => (
          <button
            key={index}
            className="history-item"
            title={
              sourceName
                ? `Open in a new tab on ${sourceName} without running`
                : 'Open in a new tab without running'
            }
            onClick={() => onOpen(entry.sql)}
          >
            <span>
              <QueryConsoleIcon size={14} />
              {entry.time}
              <small>{Math.round(entry.duration)} ms</small>
            </span>
            <code>{preview}</code>
          </button>
        ))}
        {!matches.length && (
          <div className="tree-empty">
            {history.length ? (
              <>
                No matching queries.
                <button className="subtle-button" onClick={() => setSearch('')}>
                  Clear search
                </button>
              </>
            ) : (
              <>
                No query history.
                <small>Executed SQL appears here for this project.</small>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
