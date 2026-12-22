import type { KeyboardEvent } from 'react';
import {
  Braces,
  ChevronRight,
  Hash,
  ListTree,
  LoaderCircle,
  Play,
  Puzzle,
  Radio,
  Server,
  Shield,
  Type,
  Users,
  Zap,
} from 'lucide-react';
import type { ImportedSource } from '../../shared/types';
import {
  ColumnIcon as Columns3,
  DatabaseIcon as Database,
  FolderIcon as Folder,
  PrimaryKeyIcon as KeyRound,
  SchemaIcon as Layers3,
  SettingsIcon as Settings2,
  TableIcon as Table2,
} from '../components/DatabaseIcons';
import type { TreeRow } from './explorerPersistence';

interface ExplorerTreeRowProps {
  row: TreeRow;
  index: number;
  virtualized: boolean;
  offsetTop: number;
  position: number;
  size: number;
  visibleSelected: string;
  hasSelectedRow: boolean;
  showColumnTypes: boolean;
  busy: boolean;
  sourceError?: string;
  onSelect(key: string): void;
  onNavigate(event: KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number): void;
  onContextMenu(row: TreeRow, x: number, y: number): void;
  onManage(profile?: ImportedSource): void;
}

export function ExplorerTreeRow({
  row,
  index,
  virtualized,
  offsetTop,
  position,
  size,
  visibleSelected,
  hasSelectedRow,
  showColumnTypes,
  busy,
  sourceError,
  onSelect,
  onNavigate,
  onContextMenu,
  onManage,
}: ExplorerTreeRowProps) {
  return (
    <div
      role="presentation"
      style={virtualized ? { position: 'absolute', top: offsetTop, left: 0, right: 0 } : undefined}
    >
      <div
        className={`explorer-row explorer-${row.kind}${visibleSelected === row.key ? ' selected' : ''}${row.active ? ' active-source' : ''}`}
        data-key={row.key}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-posinset={position}
        aria-setsize={size}
        aria-selected={visibleSelected === row.key}
        aria-busy={row.loading || undefined}
        aria-expanded={row.expanded}
        aria-label={row.kind === 'routine' ? `${row.label}(${row.detail ?? ''})` : row.label}
        tabIndex={visibleSelected === row.key || (!hasSelectedRow && index === 0) ? 0 : -1}
        style={{ paddingLeft: 2 + row.depth * 20 }}
        onFocus={(event) => {
          if (event.target === event.currentTarget) onSelect(row.key);
        }}
        onKeyDown={(event) => onNavigate(event, row, index)}
        onClick={(event) => {
          event.currentTarget.focus();
          onSelect(row.key);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(row, event.clientX, event.clientY);
        }}
      >
        {row.toggle ? (
          <button
            className="explorer-chevron"
            tabIndex={-1}
            aria-label={
              row.table
                ? `${row.expanded ? 'Collapse' : 'Expand'} ${row.table.schema}.${row.table.name}`
                : `${row.expanded ? 'Collapse' : 'Expand'} ${row.label}`
            }
            onClick={(event) => {
              event.stopPropagation();
              event.currentTarget.parentElement?.focus();
              onSelect(row.key);
              row.toggle?.();
            }}
          >
            <ChevronRight size={13} className={row.expanded ? 'rotate' : ''} />
          </button>
        ) : (
          <span className="explorer-chevron-space" />
        )}
        <button
          className="explorer-node"
          tabIndex={-1}
          aria-label={row.kind === 'column' ? `${row.label}: ${row.detail ?? ''}` : row.label}
          title={
            row.tooltip ??
            (row.kind === 'table'
              ? `Double-click to open ${row.table?.schema}.${row.label}`
              : row.kind === 'column' ||
                  row.kind === 'routine' ||
                  row.kind === 'type' ||
                  row.kind === 'extension'
                ? `Double-click or press Enter to insert ${row.label}`
                : (row.detail ?? row.label))
          }
          onClick={() => onSelect(row.key)}
          onDoubleClick={() => {
            if (row.activate) row.activate();
            else row.toggle?.();
          }}
        >
          {row.loading ? (
            <LoaderCircle size={15} className="spin" />
          ) : row.kind === 'server' ? (
            <Server size={15} />
          ) : row.kind === 'database' || row.kind === 'source' ? (
            <Database size={16} />
          ) : row.kind === 'schema' ? (
            <Layers3 size={15} />
          ) : row.kind === 'folder' ? (
            <Folder size={15} />
          ) : row.kind === 'table' ? (
            <Table2 size={15} />
          ) : row.kind === 'routine' ? (
            <Braces size={15} />
          ) : row.kind === 'type' ? (
            <Type size={15} />
          ) : row.kind === 'extension' ? (
            <Puzzle size={14} />
          ) : row.kind === 'index' ? (
            <ListTree size={13} />
          ) : row.kind === 'constraint' || row.kind === 'policy' ? (
            <Shield size={13} />
          ) : row.kind === 'trigger' ? (
            <Zap size={13} />
          ) : row.kind === 'sequence' ? (
            <Hash size={13} />
          ) : row.kind === 'role' ? (
            <Users size={13} />
          ) : row.kind === 'publication' ? (
            <Radio size={13} />
          ) : row.kind === 'partition' ? (
            <Table2 size={13} />
          ) : row.primaryKey ? (
            <KeyRound size={13} className="key-icon" />
          ) : (
            <Columns3 size={13} />
          )}
          <span>{row.label}</span>
          {row.active && <i className="connected-dot" aria-hidden="true" />}
          {row.count !== undefined && <small className="explorer-count">{row.count}</small>}
          {((showColumnTypes && row.kind === 'column') ||
            row.kind === 'routine' ||
            row.kind === 'server' ||
            row.kind === 'extension' ||
            row.kind === 'index' ||
            row.kind === 'constraint' ||
            row.kind === 'trigger' ||
            row.kind === 'policy' ||
            row.kind === 'sequence' ||
            row.kind === 'role' ||
            row.kind === 'publication') &&
            row.detail && (
              <small className="explorer-column-type" title={row.detail}>
                {row.detail}
              </small>
            )}
          {row.nativeBadge && (
            <small className="explorer-native-badge" title={row.tooltip}>
              {row.nativeBadge}
            </small>
          )}
        </button>
        {row.kind === 'table' && (
          <button
            className="explorer-row-action"
            tabIndex={-1}
            aria-label={`Open data for ${row.table?.schema}.${row.label}`}
            disabled={busy}
            onClick={() => row.activate?.()}
          >
            <Play size={11} />
          </button>
        )}
        {row.kind === 'source' && (
          <button
            className="explorer-row-action"
            tabIndex={-1}
            aria-label={`Properties for ${row.label}`}
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              onManage(row.profile);
            }}
          >
            <Settings2 size={13} />
          </button>
        )}
      </div>
      {row.kind === 'source' && row.sourceId && sourceError && (
        <div className="explorer-source-error" role="alert">
          {sourceError}
        </div>
      )}
    </div>
  );
}
