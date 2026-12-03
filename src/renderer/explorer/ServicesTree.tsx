import { useEffect, useRef, useState } from 'react';
import { BackgroundActivity } from '../app/BackgroundActivity';
import { BackgroundJobsStore, jobActive } from '../app/backgroundJobs';
import { ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, Plus, Search } from 'lucide-react';
import { DatabaseIcon, FolderIcon, QueryConsoleIcon, StopIcon } from '../components/DatabaseIcons';

export interface ServiceConsole {
  id: string;
  name: string;
  sourceId: string | null;
  sourceName: string;
  duration: number | null;
  running: boolean;
  error: boolean;
}

export function ServicesTree({
  sessions,
  activeId,
  running,
  onSelect,
  onNew,
  onStop,
  activity,
  activityViewRequest = 0,
}: {
  activity?: BackgroundJobsStore;
  activityViewRequest?: number;
  sessions: ServiceConsole[];
  activeId: string | null;
  running: boolean;
  onSelect(id: string): void;
  onNew(): void;
  onStop(): void;
}) {
  const [view, setView] = useState<'queries' | 'activity'>('queries');
  useEffect(() => {
    if (activityViewRequest > 0) setView('activity');
  }, [activityViewRequest]);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState('');
  const [focusKey, setFocusKey] = useState('database');
  const tree = useRef<HTMLDivElement>(null);
  const groups = [...new Set(sessions.map((session) => session.sourceId ?? 'unattached'))];
  const filtered = sessions.filter((session) =>
    `${session.sourceName} ${session.name}`
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase()),
  );
  const visibleKeys = new Set([
    'database',
    ...(!collapsed.has('database') || search
      ? groups.flatMap((id) => {
          const consoles = filtered.filter((session) => (session.sourceId ?? 'unattached') === id);
          return consoles.length
            ? [
                `source:${id}`,
                ...(!collapsed.has(id) || search
                  ? consoles.map((session) => `console:${session.id}`)
                  : []),
              ]
            : [];
        })
      : []),
  ]);
  const tabStop = visibleKeys.has(focusKey) ? focusKey : 'database';
  function toggle(id: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  return (
    <aside className="services-tree-panel" aria-label="Database services">
      {activity && (
        <div className="services-view-tabs" aria-label="Services view">
          <button aria-pressed={view === 'queries'} onClick={() => setView('queries')}>
            Queries
          </button>
          <button aria-pressed={view === 'activity'} onClick={() => setView('activity')}>
            Activity
            {activity.jobs.some(jobActive) && (
              <small>{activity.jobs.filter(jobActive).length}</small>
            )}
          </button>
        </div>
      )}
      {view === 'activity' && activity ? (
        <BackgroundActivity store={activity} />
      ) : (
        <>
          <div className="services-tree-toolbar" role="toolbar" aria-label="Services actions">
            <button
              className="icon-button"
              aria-label="Stop query"
              title="Stop query"
              disabled={!running}
              onClick={onStop}
            >
              <StopIcon />
            </button>
            <span className="services-tool-separator" />
            <button
              className="icon-button"
              aria-label="New service console"
              title="New Query Console"
              onClick={onNew}
            >
              <Plus size={16} />
            </button>
            <button
              className="icon-button"
              aria-label="Find service"
              title="Find service"
              aria-pressed={searching}
              onClick={() => {
                setSearching(!searching);
                setSearch('');
              }}
            >
              <Search size={15} />
            </button>
            <button
              className="icon-button"
              aria-label="Expand all services"
              title="Expand All"
              onClick={() => setCollapsed(new Set())}
            >
              <ChevronsDown size={15} />
            </button>
            <button
              className="icon-button"
              aria-label="Collapse all services"
              title="Collapse All"
              onClick={() => setCollapsed(new Set(['database', ...groups]))}
            >
              <ChevronsUp size={15} />
            </button>
          </div>
          {searching && (
            <input
              className="services-search"
              aria-label="Search services"
              placeholder="Search services"
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setSearching(false);
                  setSearch('');
                  tree.current?.querySelector<HTMLButtonElement>('[role=treeitem]')?.focus();
                }
              }}
            />
          )}
          <div
            className="services-tree"
            role="tree"
            aria-label="Query sessions"
            ref={tree}
            onFocus={(event) => {
              const target = (event.target as HTMLElement).closest<HTMLElement>('[role=treeitem]');
              if (target) setFocusKey(target.dataset.serviceKey ?? 'database');
            }}
            onKeyDown={(event) => {
              const items = Array.from(
                tree.current?.querySelectorAll<HTMLButtonElement>('[role=treeitem]') ?? [],
              );
              const current = items.indexOf(document.activeElement as HTMLButtonElement);
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const index =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : Math.max(
                          0,
                          Math.min(
                            items.length - 1,
                            current + (event.key === 'ArrowDown' ? 1 : -1),
                          ),
                        );
                items[index]?.focus();
              }
            }}
          >
            <button
              className="service-tree-row service-database"
              role="treeitem"
              data-service-key="database"
              tabIndex={tabStop === 'database' ? 0 : -1}
              aria-level={1}
              aria-expanded={!collapsed.has('database') || !!search}
              onClick={() => toggle('database')}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (event.key === 'ArrowLeft') next.add('database');
                    else next.delete('database');
                    return next;
                  });
                }
              }}
            >
              {collapsed.has('database') && !search ? (
                <ChevronRight size={14} />
              ) : (
                <ChevronDown size={14} />
              )}
              <FolderIcon />
              <span>Database</span>
            </button>
            {(!collapsed.has('database') || search) &&
              groups.map((id) => {
                const consoles = filtered.filter(
                  (session) => (session.sourceId ?? 'unattached') === id,
                );
                if (!consoles.length) return null;
                const open = !collapsed.has(id) || !!search;
                return (
                  <div role="group" key={id}>
                    <button
                      className="service-tree-row service-source"
                      role="treeitem"
                      data-service-key={`source:${id}`}
                      tabIndex={tabStop === `source:${id}` ? 0 : -1}
                      aria-level={2}
                      aria-expanded={open}
                      onClick={() => toggle(id)}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                          event.preventDefault();
                          setCollapsed((previous) => {
                            const next = new Set(previous);
                            if (event.key === 'ArrowLeft') next.add(id);
                            else next.delete(id);
                            return next;
                          });
                        }
                      }}
                    >
                      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <DatabaseIcon />
                      <span>{consoles[0].sourceName}</span>
                      <small className="service-source-count" aria-hidden="true">
                        {consoles.length}
                      </small>
                    </button>
                    {open && (
                      <div role="group">
                        {consoles.map((session) => (
                          <button
                            className={`service-tree-row service-console${session.id === activeId ? ' selected' : ''}${session.error ? ' service-error' : ''}`}
                            key={session.id}
                            role="treeitem"
                            data-service-key={`console:${session.id}`}
                            data-state={
                              session.running ? 'running' : session.error ? 'error' : 'complete'
                            }
                            tabIndex={tabStop === `console:${session.id}` ? 0 : -1}
                            aria-level={3}
                            aria-selected={session.id === activeId}
                            aria-label={`Session ${session.name}`}
                            title={`${session.name} — ${session.sourceName}`}
                            onClick={() => onSelect(session.id)}
                            onKeyDown={(event) => {
                              if (event.key === 'ArrowLeft') {
                                event.preventDefault();
                                const source = event.currentTarget.closest('[role=group]')
                                  ?.previousElementSibling as HTMLButtonElement | null;
                                setCollapsed((previous) => new Set([...previous, id]));
                                requestAnimationFrame(() => source?.focus());
                              }
                            }}
                          >
                            <QueryConsoleIcon
                              className={session.running ? 'service-running' : ''}
                            />
                            <span>{session.name}</span>
                            {session.running ? (
                              <small>Running</small>
                            ) : session.error ? (
                              <small>Error</small>
                            ) : session.duration !== null ? (
                              <small>{Math.round(session.duration)} ms</small>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            {!sessions.length && !collapsed.has('database') && (
              <p className="services-empty">Executed query consoles appear here.</p>
            )}
            {!!search && !filtered.length && (
              <p className="services-empty">No matching sessions.</p>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
