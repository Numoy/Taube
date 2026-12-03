import { Copy, Database, Download, Plus, Search, Trash2 } from 'lucide-react';
import type { ImportedSource } from '../../shared/types';
import { ConnectionContextBadge } from './ConnectionContextBadge';

interface ConnectionManagerSidebarProps {
  profiles: ImportedSource[];
  visibleProfiles: ImportedSource[];
  selectedId: string | null;
  filter: string;
  busy: boolean;
  connecting: boolean;
  operationBusy: boolean;
  onFilterChange(value: string): void;
  onAdd(): void;
  onOpenImport(): void;
  onDuplicate(): void;
  onRemove(): void;
  onSelect(profile: ImportedSource): void;
}

export function ConnectionManagerSidebar({
  profiles,
  visibleProfiles,
  selectedId,
  filter,
  busy,
  connecting,
  operationBusy,
  onFilterChange,
  onAdd,
  onOpenImport,
  onDuplicate,
  onRemove,
  onSelect,
}: ConnectionManagerSidebarProps) {
  return (
    <aside className="manager-sources">
      <div className="manager-source-tools">
        <button
          className="icon-button"
          aria-label="Add data source"
          title="Add data source"
          disabled={busy || connecting}
          onClick={onAdd}
        >
          <Plus size={16} />
        </button>
        <button
          className="icon-button"
          aria-label="Import DataGrip settings"
          title="Import DataGrip settings"
          disabled={busy || connecting}
          onClick={onOpenImport}
        >
          <Download size={16} />
        </button>
        <button
          className="icon-button"
          aria-label="Duplicate data source"
          title="Duplicate data source"
          disabled={operationBusy}
          onClick={onDuplicate}
        >
          <Copy size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="Remove saved data source"
          title="Remove saved data source"
          disabled={!selectedId || busy || connecting}
          onClick={onRemove}
        >
          <Trash2 size={15} />
        </button>
      </div>
      <label className="manager-source-filter">
        <Search size={14} />
        <input
          aria-label="Find data source"
          placeholder="Search"
          value={filter}
          disabled={operationBusy}
          onChange={(event) => onFilterChange(event.target.value)}
        />
      </label>
      <div
        className="manager-source-list"
        onKeyDown={(event) => {
          const buttons = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          ];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === 'ArrowDown'
              ? Math.min(index + 1, buttons.length - 1)
              : event.key === 'ArrowUp'
                ? Math.max(index - 1, 0)
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : null;
          if (next !== null) {
            event.preventDefault();
            buttons[next]?.focus();
          }
        }}
      >
        {visibleProfiles.map((profile) => (
          <button
            key={profile.id}
            disabled={busy || connecting}
            className={profile.id === selectedId ? 'selected' : ''}
            aria-pressed={profile.id === selectedId}
            aria-label={profile.config.name}
            onClick={() => {
              if (profile.id !== selectedId) onSelect(profile);
            }}
          >
            <Database size={16} />
            <span className="manager-source-identity">
              <strong>{profile.config.name}</strong>
              <ConnectionContextBadge config={profile.config} compact />
              <small
                aria-hidden="true"
                title={`${profile.config.host}:${profile.config.port}/${profile.config.database}`}
              >
                {[profile.config.database, profile.config.host].filter(Boolean).join(' · ')}
                {profile.config.ssh?.enabled ? ' · SSH' : ''}
              </small>
            </span>
          </button>
        ))}
        {!visibleProfiles.length && (
          <p>{profiles.length ? 'No matching data sources.' : 'No saved data sources.'}</p>
        )}
      </div>
    </aside>
  );
}
