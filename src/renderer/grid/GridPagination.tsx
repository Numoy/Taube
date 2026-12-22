import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  Copy,
  Sigma,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { GridPageRequest, StatementResult } from '../../shared/types';
import type { EditableStatement } from './gridTypes';
import { RefreshIcon } from '../components/DatabaseIcons';
import { gridValueText, type GridDisplayRow, type GridValue } from './gridDrafts';
import { formatStatNumber, type SelectionQuickStats } from './gridStats';
import type { CellAddress, CellEditor } from './gridTypes';

interface GridPaginationProps {
  statement: StatementResult;
  editable: EditableStatement | undefined;
  anyWritable: boolean | undefined;
  cell: CellAddress | null;
  selectedRow: GridDisplayRow | null | undefined;
  selectedColumn: EditableStatement['columns'][number] | null | undefined | 0;
  selectedValue: GridValue | null;
  selectionMode?: 'cells' | 'rows' | 'column';
  selectedCount?: number;
  selectedRowsCount?: number;
  anySelectedDeleted?: boolean;
  inspectorOpen?: boolean;
  locked: boolean;
  busy: boolean;
  editor: CellEditor | null;
  page: number;
  pageCount: number;
  pageSize: number | 'all';
  loadedPageSize: number;
  filteredLength: number;
  sortLength: number;
  search: string;
  serverBlocked: boolean;
  selectionStats?: SelectionQuickStats | null;
  onToggleStats?(): void;
  onDeleteRows?(): void;
  onRevertSelected?(): void;
  onCloneRows?(): void;
  onToggleInspector?(): void;
  onChangeCell(value: GridValue): void;
  onFinishEditor(cancel?: boolean): void;
  onGoToPage(pageIndex: number): void;
  onChangePageSize(value: string): void;
  onLoadServerPage(request: GridPageRequest): void;
}

export function GridPagination({
  statement,
  editable,
  anyWritable,
  cell,
  selectedRow,
  selectedColumn,
  selectedValue,
  selectionMode,
  selectedCount = 0,
  selectedRowsCount = 0,
  anySelectedDeleted = false,
  inspectorOpen = false,
  locked,
  busy,
  editor,
  page,
  pageCount,
  pageSize,
  loadedPageSize,
  filteredLength,
  sortLength,
  search,
  serverBlocked,
  selectionStats,
  onToggleStats,
  onDeleteRows,
  onRevertSelected,
  onCloneRows,
  onToggleInspector,
  onChangeCell,
  onFinishEditor,
  onGoToPage,
  onChangePageSize,
  onLoadServerPage,
}: GridPaginationProps) {
  const serverPage = statement.page;
  const showRowBadge = selectedRowsCount > 1 || (selectionMode === 'rows' && selectedRowsCount > 0);
  return (
    <>
      {editable && anyWritable && cell && (
        <div className="grid-cell-actions">
          {showRowBadge && (
            <strong className="grid-selection-badge">
              {selectedRowsCount} {selectedRowsCount === 1 ? 'row' : 'rows'} selected
            </strong>
          )}
          <span>
            {cell ? statement.columns[cell.column]?.name : 'Select a cell'}
            {selectedValue && (
              <small>
                {selectedValue.kind === 'value' ? ' · Value' : ` · ${gridValueText(selectedValue)}`}
              </small>
            )}
          </span>
          <button
            disabled={
              !selectedRow ||
              selectedRow.deleted ||
              locked ||
              !selectedColumn ||
              selectedColumn.generated ||
              !selectedColumn.nullable
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChangeCell({ kind: 'null' })}
          >
            Set NULL
          </button>
          <button
            disabled={
              !selectedRow ||
              selectedRow.deleted ||
              locked ||
              !selectedColumn ||
              selectedColumn.generated
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChangeCell({ kind: 'default' })}
          >
            Set DEFAULT
          </button>
          {editor && (
            <>
              <button
                aria-label="Accept cell edit"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onFinishEditor()}
              >
                <Check size={12} />
              </button>
              <button
                aria-label="Cancel cell edit"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onFinishEditor(true)}
              >
                <X size={12} />
              </button>
            </>
          )}
          {selectedRow?.inserted && selectedRowsCount === 1 ? (
            <>
              {onToggleInspector && (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onToggleInspector}
                >
                  <Columns3 size={11} />
                  {inspectorOpen ? 'Hide form' : 'Fill in form'}
                </button>
              )}
              {onDeleteRows && (
                <button
                  type="button"
                  className="grid-cell-danger-action"
                  disabled={locked}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onDeleteRows}
                >
                  <Trash2 size={11} />
                  Discard row
                </button>
              )}
            </>
          ) : (
            <>
              {onDeleteRows && selectedCount > 0 && (
                <button
                  type="button"
                  className="grid-cell-danger-action"
                  disabled={locked}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onDeleteRows}
                >
                  <Trash2 size={11} />
                  {selectedCount > 1 ? `Delete ${selectedCount} rows` : 'Delete row'}
                </button>
              )}
              {onCloneRows && selectedCount > 0 && (
                <button
                  type="button"
                  disabled={locked}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onCloneRows}
                >
                  <Copy size={11} />
                  Duplicate
                </button>
              )}
              {onRevertSelected && anySelectedDeleted && (
                <button
                  type="button"
                  className="grid-cell-accent-action"
                  disabled={busy}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onRevertSelected}
                >
                  <Undo2 size={11} />
                  Undo delete
                </button>
              )}
            </>
          )}
          <small className="grid-key-hint">
            {editor && selectedColumn && selectedColumn.enumValues?.length
              ? 'Enter to choose · Tab or ✓ to accept · Esc to cancel'
              : selectionMode === 'rows'
                ? 'Delete / ⌘⌫ to remove · ⌘D to duplicate · Esc to clear'
                : 'Double-click or F2 to edit · Enter to accept · Esc to cancel'}
          </small>
        </div>
      )}
      <div
        className="pagination grid-server-pagination"
        role="toolbar"
        aria-label="Result pagination"
      >
        <div className="grid-page-controls">
          <button
            className="icon-button"
            aria-label="First page"
            disabled={page === 0 || (!!serverPage && serverBlocked)}
            onClick={() => onGoToPage(0)}
          >
            <ChevronsLeft size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="Previous page"
            disabled={page === 0 || (!!serverPage && serverBlocked)}
            onClick={() => onGoToPage(Math.max(0, page - 1))}
          >
            <ChevronLeft size={15} />
          </button>
          <label className="grid-page-size">
            Page size{' '}
            <select
              aria-label={serverPage ? 'Result page size' : 'Loaded result page size'}
              title={
                serverPage
                  ? 'Fetch this many rows per page from PostgreSQL (maximum 5000).'
                  : 'Display loaded rows per page without fetching more rows.'
              }
              disabled={!!serverPage && serverBlocked}
              value={serverPage?.limit ?? pageSize}
              onChange={(event) => onChangePageSize(event.target.value)}
            >
              {[10, 100, 500, 1000].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
              {(serverPage?.limit ?? pageSize) !== 'all' &&
                ![10, 100, 500, 1000].includes(Number(serverPage?.limit ?? pageSize)) && (
                  <option value={serverPage?.limit ?? pageSize}>
                    {serverPage?.limit ?? pageSize}
                  </option>
                )}
              {!serverPage && <option value="all">All loaded</option>}
              <option value="custom">Custom…</option>
            </select>
          </label>
          <button
            className="icon-button"
            aria-label="Count rows"
            title={
              serverPage
                ? 'Recount all matching rows on PostgreSQL and refresh this page'
                : 'Counting all database rows requires a supported server result'
            }
            disabled={!serverPage || serverBlocked}
            onClick={() => {
              if (serverPage)
                onLoadServerPage({
                  offset: serverPage.offset,
                  limit: serverPage.limit,
                  sort: serverPage.sort,
                });
            }}
          >
            <Sigma size={14} />
          </button>
          <button
            className="icon-button"
            aria-label="Next page"
            disabled={
              (serverPage ? !serverPage.hasNext : page >= pageCount - 1) ||
              (!!serverPage && serverBlocked)
            }
            onClick={() => onGoToPage(page + 1)}
          >
            <ChevronRight size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="Last page"
            disabled={page >= pageCount - 1 || (!!serverPage && serverBlocked)}
            onClick={() => onGoToPage(pageCount - 1)}
          >
            <ChevronsRight size={15} />
          </button>
          <span className="grid-toolbar-divider" />
          <button
            className="icon-button"
            aria-label="Reload result"
            title={
              serverPage
                ? 'Reload this result page from PostgreSQL'
                : 'This result cannot be reloaded safely; execute its console again'
            }
            disabled={!serverPage || serverBlocked}
            onClick={() => {
              if (serverPage)
                onLoadServerPage({
                  offset: serverPage.offset,
                  limit: serverPage.limit,
                  sort: serverPage.sort,
                });
            }}
          >
            <RefreshIcon size={16} className={busy && serverPage ? 'spin' : ''} />
          </button>
        </div>
        <div className="grid-result-status">
          <span className="grid-result-source">
            {editable ? `${editable.schema}.${editable.table}` : 'Read-only'}
          </span>
          <span
            title={
              serverPage
                ? 'Sorting, paging and counting run on PostgreSQL. Text filtering only searches this loaded page.'
                : 'Filtering and sorting apply only to rows already loaded. Local edits retain their original sort positions until refreshed.'
            }
          >
            {serverPage ? (
              `${serverPage.totalRows.toLocaleString()} rows · Server sorting/paging`
            ) : (
              <>
                {sortLength > 0 && <span className="grid-local-sort">Sorted locally · </span>}
                {statement.truncated
                  ? `Showing first ${statement.rows.length.toLocaleString()} of ${statement.rowCount.toLocaleString()} rows · Filter/sort loaded rows only`
                  : `${statement.rowCount.toLocaleString()} row${statement.rowCount === 1 ? '' : 's'}`}
              </>
            )}
          </span>
        </div>
        <span className="grid-page-range">
          {serverPage
            ? statement.rows.length
              ? `${serverPage.offset + 1}–${serverPage.offset + statement.rows.length} of ${serverPage.totalRows.toLocaleString()}`
              : `0 of ${serverPage.totalRows.toLocaleString()} rows`
            : filteredLength
              ? `${page * loadedPageSize + 1}–${Math.min((page + 1) * loadedPageSize, filteredLength)} of ${filteredLength.toLocaleString()}`
              : '0 rows'}
          {search
            ? serverPage
              ? ` · ${filteredLength} shown on this page`
              : ' matching rows'
            : ''}
        </span>
        {selectionStats && selectionStats.cellCount > 1 && (
          <button
            type="button"
            className="grid-selection-stats"
            aria-label="Selection quick statistics"
            title="Click to toggle column statistics"
            onClick={onToggleStats}
          >
            <span>{selectionStats.cellCount.toLocaleString()} cells</span>
            {selectionStats.numericCount > 0 && selectionStats.sum !== null && (
              <>
                <span>Sum {formatStatNumber(selectionStats.sum)}</span>
                <span>Avg {formatStatNumber(selectionStats.mean!)}</span>
              </>
            )}
            {selectionStats.nullCount > 0 && (
              <span>{selectionStats.nullCount.toLocaleString()} NULL</span>
            )}
          </button>
        )}
        <span>
          {page + 1} / {pageCount}
        </span>
      </div>
    </>
  );
}
