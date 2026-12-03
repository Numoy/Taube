import type { MouseEvent, ReactNode, RefObject } from 'react';
import {
  ChevronsDown,
  ChevronsUp,
  ChevronDown,
  FilePlus2,
  ListFilter,
  Minus,
  MoreHorizontal,
  PlugZap,
  Plus,
  Search,
} from 'lucide-react';
import type { ImportedSource } from '../../shared/types';
import { RefreshIcon as RefreshCw, SettingsIcon as Settings2 } from '../components/DatabaseIcons';
import type { ExplorerMenu, ExplorerSourceItem } from './explorerPersistence';

interface ExplorerHeaderProps {
  viewMenu: ReactNode;
  showSearch: boolean;
  showToolbar: boolean;
  search: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  busy: boolean;
  refreshing: boolean;
  selectedSource: ExplorerSourceItem | undefined;
  selectedProfile: ImportedSource | undefined;
  hasHide: boolean;
  hasRows: boolean;
  onOpenHeaderContextMenu(x: number, y: number): void;
  onPopup(event: MouseEvent<HTMLButtonElement>, kind: ExplorerMenu['kind']): void;
  onBeginSearch(value?: string): void;
  onSearchChange(value: string): void;
  onDismissSearch(): void;
  onFocusBoundaryRow(last: boolean): void;
  onExpandAll(): void;
  onCollapseAll(): void;
  onHide?(): void;
  onAction(id: string): void;
  onManage(profile?: ImportedSource): void;
  onRefreshSource(sourceId?: string): void;
  onDisconnectSource(sourceId?: string): void;
  onQuery(text: string, sourceId?: string): void;
}

export function ExplorerHeader({
  viewMenu,
  showSearch,
  showToolbar,
  search,
  searchInputRef,
  busy,
  refreshing,
  selectedSource,
  selectedProfile,
  hasHide,
  hasRows,
  onOpenHeaderContextMenu,
  onPopup,
  onBeginSearch,
  onSearchChange,
  onDismissSearch,
  onFocusBoundaryRow,
  onExpandAll,
  onCollapseAll,
  onHide,
  onAction,
  onManage,
  onRefreshSource,
  onDisconnectSource,
  onQuery,
}: ExplorerHeaderProps) {
  return (
    <>
      <div
        className="explorer-heading"
        onContextMenu={(event) => {
          event.preventDefault();
          onOpenHeaderContextMenu(event.clientX, event.clientY);
        }}
      >
        {viewMenu}
        <div>
          <button
            className="icon-button explorer-search-trigger"
            aria-label="Search database objects"
            title="Search database objects"
            onClick={() => onBeginSearch(showSearch ? search : '')}
          >
            <Search size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="Expand all database objects"
            title="Expand All"
            onClick={onExpandAll}
          >
            <ChevronsDown size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="Collapse all database objects"
            title="Collapse All"
            onClick={onCollapseAll}
          >
            <ChevronsUp size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="Database Explorer options"
            title="Options"
            aria-haspopup="menu"
            onClick={(event) => onPopup(event, 'header')}
          >
            <MoreHorizontal size={16} />
          </button>
          {hasHide && (
            <button
              className="icon-button"
              aria-label="Hide Database Explorer"
              title="Hide Tool Window"
              onClick={onHide}
            >
              <Minus size={16} />
            </button>
          )}
        </div>
      </div>
      {showToolbar && (
        <div className="explorer-toolbar" role="toolbar" aria-label="Database Explorer toolbar">
          <button
            className="icon-button"
            aria-label="New connection"
            title="New Data Source"
            onClick={() => onAction('file.newConnection')}
          >
            <Plus size={15} />
            <span>Add</span>
          </button>
          <button
            className="icon-button explorer-new-options"
            aria-label="New database object"
            title="New"
            aria-haspopup="menu"
            onClick={(event) => onPopup(event, 'new')}
          >
            <ChevronDown size={11} />
          </button>
          <button
            className="icon-button"
            aria-label="Data source properties"
            title="Data Source Properties"
            disabled={busy}
            onClick={() => onManage(selectedProfile)}
          >
            <Settings2 size={16} />
          </button>
          <span className="explorer-toolbar-divider" />
          <button
            className="icon-button"
            aria-label="Refresh schema"
            title="Refresh"
            disabled={!selectedSource || busy || refreshing}
            onClick={() => onRefreshSource(selectedSource?.id)}
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
          </button>
          <button
            className="icon-button"
            aria-label="New query console"
            title="New Query Console"
            onClick={() => onQuery('', selectedSource?.profile?.id)}
          >
            <FilePlus2 size={16} />
          </button>
          <button
            className="icon-button"
            aria-label="Disconnect"
            title="Deactivate Data Source"
            disabled={!selectedSource?.active || busy}
            onClick={() => onDisconnectSource(selectedSource?.id)}
          >
            <PlugZap size={15} />
          </button>
          <span className="explorer-toolbar-divider" />
          <button
            className="icon-button"
            aria-label="Database view options"
            title="View Options"
            aria-haspopup="menu"
            onClick={(event) => onPopup(event, 'view')}
          >
            <ListFilter size={16} />
          </button>
        </div>
      )}
      {showSearch && (
        <label className="explorer-speed-search">
          <Search size={14} />
          <input
            ref={searchInputRef}
            aria-label="Filter database objects"
            placeholder="Search database objects"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onDismissSearch();
              } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && hasRows) {
                event.preventDefault();
                onFocusBoundaryRow(event.key === 'ArrowUp');
              }
            }}
          />
        </label>
      )}
    </>
  );
}
