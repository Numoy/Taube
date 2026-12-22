import { useMemo, useState } from 'react';
import { Search, Star } from 'lucide-react';
import type { ProjectHistoryEntry, ProjectSnippet } from '../../shared/types';
import { QueryConsoleIcon } from '../components/DatabaseIcons';
import { SqlSnippets } from './SqlSnippets';

interface QueryHistoryProps {
  projectName: string;
  sourceName?: string;
  history: ProjectHistoryEntry[];
  snippets?: ProjectSnippet[];
  onSaveSnippets?(snippets: ProjectSnippet[]): void;
  onToggleStar?(index: number): void;
  onInsertSnippet?(sql: string): void;
  onOpen(sql: string): void;
}

export function QueryHistory({
  projectName,
  sourceName,
  history,
  snippets = [],
  onSaveSnippets,
  onToggleStar,
  onInsertSnippet,
  onOpen,
}: QueryHistoryProps) {
  const [section, setSection] = useState<'history' | 'snippets'>('history');
  const [search, setSearch] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);

  const hasStarred = useMemo(() => history.some((entry) => entry.starred), [history]);
  const matches = useMemo(() => {
    const term = search.trim().toLowerCase();
    return history.flatMap((entry, index) => {
      if (starredOnly && !entry.starred) return [];
      const searchable =
        `${entry.sql}\n${entry.sourceName ?? ''}\n${entry.database ?? ''}`.toLowerCase();
      const position = term ? entry.sql.toLowerCase().indexOf(term) : 0;
      if (term && !searchable.includes(term)) return [];
      const start = position > 100 ? position - 40 : 0;
      const end = start + 150;
      const preview =
        (start ? '…' : '') + entry.sql.slice(start, end) + (end < entry.sql.length ? '…' : '');
      return [{ entry, index, preview }];
    });
  }, [history, search, starredOnly]);

  return (
    <>
      <div className="project-history-note">
        <span title={projectName}>{projectName}</span>
        <span aria-live="polite">
          {section === 'history'
            ? `${matches.length} ${matches.length === 1 ? 'query' : 'queries'}`
            : `${snippets.length} ${snippets.length === 1 ? 'snippet' : 'snippets'}`}
        </span>
      </div>
      {onSaveSnippets && (
        <div className="history-section-switch" role="tablist" aria-label="History and snippets">
          <button
            type="button"
            role="tab"
            aria-selected={section === 'history'}
            className={section === 'history' ? 'active' : undefined}
            onClick={() => setSection('history')}
          >
            History
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'snippets'}
            className={section === 'snippets' ? 'active' : undefined}
            onClick={() => setSection('snippets')}
          >
            Snippets{snippets.length ? ` (${snippets.length})` : ''}
          </button>
        </div>
      )}
      {section === 'snippets' && onSaveSnippets ? (
        <SqlSnippets
          snippets={snippets}
          onSave={onSaveSnippets}
          onInsert={(sql) => (onInsertSnippet ? onInsertSnippet(sql) : onOpen(sql))}
          onOpenTab={(sql) => onOpen(sql)}
        />
      ) : (
        <>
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
              {hasStarred && (
                <button
                  type="button"
                  className={starredOnly ? 'history-star-filter active' : 'history-star-filter'}
                  aria-pressed={starredOnly}
                  title="Show starred queries only"
                  aria-label="Starred queries only"
                  onClick={() => setStarredOnly((value) => !value)}
                >
                  <Star size={12} />
                </button>
              )}
            </div>
          )}
          <div className="query-history">
            {matches.map(({ entry, index, preview }) => (
              <div key={index} className="history-row">
                <button
                  className="history-item"
                  title={
                    entry.sourceName || sourceName
                      ? `Open in a new tab on ${entry.sourceName ?? sourceName} without running`
                      : 'Open in a new tab without running'
                  }
                  onClick={() => onOpen(entry.sql)}
                >
                  <span>
                    <QueryConsoleIcon size={14} />
                    {entry.time}
                    <small>{Math.round(entry.duration)} ms</small>
                    {entry.rowCount !== undefined && (
                      <small>{entry.rowCount.toLocaleString()} rows</small>
                    )}
                    {entry.failed && <small className="history-badge-error">failed</small>}
                  </span>
                  {(entry.sourceName || entry.database) && (
                    <span className="history-meta-sub">
                      {[entry.sourceName, entry.database].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  <code>{preview}</code>
                </button>
                {onToggleStar && (
                  <button
                    type="button"
                    className={entry.starred ? 'history-star-btn active' : 'history-star-btn'}
                    aria-label={entry.starred ? 'Unstar history entry' : 'Star history entry'}
                    aria-pressed={!!entry.starred}
                    onClick={() => onToggleStar(index)}
                  >
                    <Star size={12} />
                  </button>
                )}
              </div>
            ))}
            {!matches.length && (
              <div className="tree-empty">
                {history.length ? (
                  <>
                    No matching queries.
                    <button
                      className="subtle-button"
                      onClick={() => {
                        setSearch('');
                        setStarredOnly(false);
                      }}
                    >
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
      )}
    </>
  );
}
