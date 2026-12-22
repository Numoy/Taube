import type { RefObject } from 'react';
import {
  ArrowUpToLine,
  BarChart3,
  Calculator,
  Check,
  Columns3,
  FileDown,
  FileUp,
  Filter,
  Link2,
  LockKeyhole,
  Plus,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { GridPageRequest, TransactionStatus } from '../../shared/types';
import type { EditableStatement, StatementResultPage } from './gridTypes';
import { ActionMenu, type MenuEntry } from '../components/Menus';
import { GridTransactionStatus } from './GridTransactionStatus';

interface GridToolbarProps {
  editable: EditableStatement | undefined;
  readOnlyReason?: string;
  pagingUnavailableReason?: string;
  transaction: TransactionStatus;
  transactionActive: boolean;
  pending: number;
  elsewhere: number;
  locked: boolean;
  busy: boolean;
  disabled?: boolean;
  selectedCount: number;
  selectedPending: boolean;
  rowsLength: number;
  inspectorOpen: boolean;
  statsOpen?: boolean;
  chartOpen?: boolean;
  serverPage: StatementResultPage | null | undefined;
  serverBlocked: boolean;
  canExport: boolean;
  search: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  relatedEntries: MenuEntry[];
  columnEntries: MenuEntry[];
  hiddenColumnsSize: number;
  extensionViews?: { id: string; label: string }[];
  activeExtensionView?: string | null;
  onSelectExtensionView?(id: string | null): void;
  error: string;
  onAddRow(): void;
  onDeleteRows(): void;
  onRevertLocal(): void;
  onRevertSelected(): void;
  onAction(kind: 'submit' | 'commit' | 'rollback'): void;
  onToggleInspector(): void;
  onToggleStats?(): void;
  onToggleChart?(): void;
  onContextAction(id: string): void;
  onOpenFilter(): void;
  onOpenImport(): void;
  onOpenExport(): void;
  onSearchChange(value: string): void;
  onColumnAction(id: string): void;
  onClearServerFilters(request: GridPageRequest): void;
}

export function GridToolbar({
  editable,
  readOnlyReason,
  pagingUnavailableReason,
  transaction,
  transactionActive,
  pending,
  elsewhere,
  locked,
  busy,
  disabled,
  selectedCount,
  selectedPending,
  rowsLength,
  inspectorOpen,
  statsOpen,
  chartOpen,
  serverPage,
  serverBlocked,
  canExport,
  search,
  searchInputRef,
  relatedEntries,
  columnEntries,
  hiddenColumnsSize,
  extensionViews,
  activeExtensionView,
  onSelectExtensionView,
  error,
  onAddRow,
  onDeleteRows,
  onRevertLocal,
  onRevertSelected,
  onAction,
  onToggleInspector,
  onToggleStats,
  onToggleChart,
  onContextAction,
  onOpenFilter,
  onOpenImport,
  onOpenExport,
  onSearchChange,
  onColumnAction,
  onClearServerFilters,
}: GridToolbarProps) {
  return (
    <>
      <div
        className="grid-edit-toolbar"
        role="toolbar"
        aria-label="Result editing"
        data-has-work={transactionActive}
      >
        <div className="grid-action-group grid-row-actions" role="group" aria-label="Row changes">
          <button
            className="icon-button grid-add-action"
            aria-label="Add row"
            title="Add Row (⌘N)"
            disabled={locked || !editable}
            onClick={onAddRow}
          >
            <Plus size={15} />
            <span className="grid-add-label">Add row</span>
          </button>
          <button
            className={`icon-button grid-delete-action${!locked && editable && selectedCount > 0 ? ' active' : ''}`}
            aria-label="Delete selected rows"
            title={
              selectedCount > 0
                ? `Delete ${selectedCount} selected ${selectedCount === 1 ? 'row' : 'rows'} (⌘⌫)`
                : 'Delete Selected Rows (⌘⌫)'
            }
            disabled={locked || !editable || !selectedCount}
            onClick={onDeleteRows}
          >
            <Trash2 size={14} />
            {!locked && editable && selectedCount > 0 && (
              <span className="grid-delete-label">
                {selectedCount > 1 ? `Delete ${selectedCount}` : 'Delete'}
              </span>
            )}
          </button>
          <button
            className="grid-action grid-revert-local"
            aria-label="Revert local changes"
            title="Revert changes that have not been submitted"
            disabled={busy || disabled || !pending}
            onClick={onRevertLocal}
          >
            <Undo2 size={16} />
          </button>
          <button
            className="icon-button grid-revert-selected"
            aria-label="Revert selected rows"
            title="Revert Selected Rows"
            disabled={busy || disabled || !selectedPending}
            onClick={onRevertSelected}
          >
            <Undo2 size={12} />
          </button>
        </div>
        <div
          className="grid-action-group grid-transaction-group"
          role="group"
          aria-label="Transaction"
        >
          <GridTransactionStatus
            transaction={transaction}
            pending={pending}
            elsewhere={elsewhere}
          />
          <button
            className="grid-action grid-labeled-action grid-submit-action"
            aria-label="Submit changes"
            title="Submit this result’s edits to PostgreSQL, leaving the transaction open (⌘Enter)"
            disabled={locked || !pending}
            onClick={() => onAction('submit')}
          >
            <ArrowUpToLine size={16} />
            <span className="grid-action-label">Submit</span>
          </button>
          <button
            className="grid-action grid-labeled-action grid-commit-action"
            aria-label="Commit transaction"
            title="Submit edits from every result in this session and commit"
            disabled={locked || !transactionActive}
            onClick={() => onAction('commit')}
          >
            <Check size={16} />
            <span className="grid-action-label">Commit</span>
          </button>
          <button
            className="grid-action grid-labeled-action grid-rollback-action"
            aria-label="Rollback transaction"
            title="Discard local edits and roll back this session’s transaction"
            disabled={busy || disabled || !transactionActive}
            onClick={() => onAction('rollback')}
          >
            <Undo2 size={16} />
            <span className="grid-action-label">Roll back</span>
          </button>
        </div>
        <div className="grid-action-group grid-data-tools" role="group" aria-label="Data tools">
          {!!extensionViews?.length && onSelectExtensionView && (
            <div className="grid-view-switch" role="group" aria-label="Result view">
              <button
                type="button"
                aria-pressed={!activeExtensionView}
                onClick={() => onSelectExtensionView(null)}
              >
                Table
              </button>
              {extensionViews.map((view) => (
                <button
                  key={view.id}
                  type="button"
                  aria-pressed={activeExtensionView === view.id}
                  onClick={() => onSelectExtensionView(view.id)}
                >
                  {view.label}
                </button>
              ))}
            </div>
          )}
          <button
            className="icon-button"
            aria-label="Record inspector"
            aria-pressed={inspectorOpen}
            title="Inspect the selected record (⌥⌘I)"
            disabled={!rowsLength}
            onClick={onToggleInspector}
          >
            <Columns3 size={14} />
          </button>
          {onToggleStats && (
            <button
              className="icon-button"
              aria-label="Column statistics"
              aria-pressed={!!statsOpen}
              title="Toggle column distribution and numeric statistics"
              disabled={!rowsLength}
              onClick={onToggleStats}
            >
              <Calculator size={14} />
            </button>
          )}
          {onToggleChart && (
            <button
              className="icon-button"
              aria-label="Chart view"
              aria-pressed={!!chartOpen}
              title="Visualize loaded rows as a chart"
              disabled={!rowsLength}
              onClick={onToggleChart}
            >
              <BarChart3 size={14} />
            </button>
          )}
          <ActionMenu
            label="Related records"
            icon={<Link2 size={14} />}
            entries={relatedEntries}
            onAction={onContextAction}
          />
          <button
            className="icon-button"
            aria-label="Database row filters"
            title={
              serverPage
                ? 'Filter all matching rows on PostgreSQL'
                : 'Database filters require a supported server result'
            }
            disabled={!serverPage || serverBlocked}
            onClick={onOpenFilter}
          >
            <Filter size={14} />
          </button>
          <button
            className="icon-button"
            aria-label="Import data"
            title="Import CSV / TSV into local row drafts"
            disabled={locked || !editable}
            onClick={onOpenImport}
          >
            <FileUp size={14} />
          </button>
          <button
            className="icon-button"
            aria-label="Export data"
            title="Export selected, loaded or all matching rows"
            disabled={!canExport}
            onClick={onOpenExport}
          >
            <FileDown size={14} />
          </button>
        </div>
        <div className="result-filter-row grid-toolbar-filter">
          <label className="result-search">
            <Search size={13} />
            <input
              ref={searchInputRef}
              aria-label="Filter result rows"
              placeholder={serverPage ? 'Filter loaded page…' : 'Filter results…'}
              title="Text filtering applies only to the rows currently loaded."
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </label>
          <ActionMenu
            label="Result columns"
            entries={[
              { id: 'column.showAll', label: 'Show All Columns', disabled: !hiddenColumnsSize },
              ...columnEntries,
            ]}
            onAction={onColumnAction}
          />
        </div>
      </div>
      {!!serverPage?.filters?.length && (
        <div className="grid-browse-status">
          {serverPage.filters.length} database condition
          {serverPage.filters.length === 1 ? '' : 's'} applied ·{' '}
          {serverPage.totalRows.toLocaleString()} matching rows{' '}
          <button disabled={serverBlocked} onClick={onOpenFilter}>
            Edit filters
          </button>
          <button
            disabled={serverBlocked}
            onClick={() =>
              onClearServerFilters({
                offset: 0,
                limit: serverPage.limit,
                sort: serverPage.sort,
                filters: [],
              })
            }
          >
            Clear filters
          </button>
        </div>
      )}
      {!editable && (
        <div className="grid-readonly">
          <LockKeyhole size={12} />
          <span>
            {readOnlyReason ||
              'This result cannot be edited safely. Select columns from one table with its complete primary key.'}
          </span>
        </div>
      )}
      {transaction.state === 'failed' && (
        <div className="grid-edit-error" role="alert">
          The transaction failed. Roll back before submitting further changes.
        </div>
      )}
      {error && (
        <div className="grid-edit-error" role="alert">
          {error}
        </div>
      )}
      {!serverPage && (
        <div className="grid-browse-status">
          Loaded results only ·{' '}
          {pagingUnavailableReason ||
            'This result cannot be safely reloaded or paged on the server. Execute the console again to retrieve current data.'}
        </div>
      )}
    </>
  );
}
