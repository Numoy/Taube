import { useMemo } from 'react';
import type { StatementResult } from '../../shared/types';
import {
  emptyGridDraft,
  gridCellValue,
  gridDisplayRows,
  gridDraftCount,
  gridValueText,
  pendingGridRows,
  type GridDraft,
} from './gridDrafts';
import { sortGridRows, type GridSort } from './gridView';
import { gridCellRectangle } from './gridSelection';
import { relatedRecordChoices, type RelatedRecordRequest } from './relatedRecords';
import type { EditableGridProps } from './gridTypes';

export function useEditableGridView(params: {
  statement: StatementResult;
  editable: StatementResult['edit'] | undefined;
  drafts: Map<string, GridDraft>;
  disabled?: boolean;
  busy: boolean;
  transaction: EditableGridProps['transaction'];
  hasPendingDrafts?: boolean;
  onPageRequest?: EditableGridProps['onPageRequest'];
  onNavigateRelated?: (request: RelatedRecordRequest) => Promise<void>;
  schema: EditableGridProps['schema'];
  sessionId: string;
  search: string;
  pageSize: number | 'all';
  resultPage: number;
  sort: GridSort[];
  hiddenColumns: Set<number>;
  selectionMode: 'cells' | 'rows' | 'column';
  columnSelection: number | null;
  cellAnchor: { row: string; column: number } | null;
  cell: { row: string; column: number } | null;
  selected: Set<string>;
}) {
  const {
    statement,
    editable,
    drafts,
    disabled,
    busy,
    transaction,
    hasPendingDrafts,
    onPageRequest,
    onNavigateRelated,
    schema,
    sessionId,
    search,
    pageSize,
    resultPage,
    sort,
    hiddenColumns,
    selectionMode,
    columnSelection,
    cellAnchor,
    cell,
    selected,
  } = params;

  const emptyDraft = useMemo(emptyGridDraft, []);
  const draft = editable ? (drafts.get(editable.token) ?? emptyDraft) : emptyDraft;
  const pending = gridDraftCount(draft);
  const elsewhere = pendingGridRows(drafts, editable?.token);
  const transactionActive =
    pending + elsewhere > 0 || transaction.state !== 'idle' || transaction.gridPending;
  const locked = disabled || busy || transaction.state === 'failed';
  const allRows = useMemo(() => gridDisplayRows(statement.rows, draft), [statement.rows, draft]);
  const serverPage = onPageRequest ? statement.page : null;
  const activeSort: GridSort[] = serverPage
    ? serverPage.sort.map((item) => ({
        column: item.column,
        direction: item.direction === 'asc' ? 'ascending' : 'descending',
      }))
    : sort;
  const serverBlocked = !!(
    locked ||
    pending ||
    hasPendingDrafts ||
    transaction.state !== 'idle' ||
    transaction.gridPending
  );
  const visibleColumns = useMemo(
    () => statement.columns.map((_, index) => index).filter((index) => !hiddenColumns.has(index)),
    [statement.columns, hiddenColumns],
  );
  const filtered = useMemo(
    () =>
      sortGridRows(
        allRows.filter(
          (row) =>
            row.inserted ||
            row.deleted ||
            !!draft.updated[row.sourceIndex!] ||
            !search ||
            statement.columns.some((_, column) =>
              gridValueText(gridCellValue(draft, row, column, statement.rows))
                .toLocaleLowerCase()
                .includes(search.toLocaleLowerCase()),
            ),
        ),
        statement.rows,
        statement.columns,
        serverPage ? [] : sort,
      ),
    [allRows, draft, search, statement.rows, statement.columns, serverPage, sort],
  );
  const loadedPageSize =
    serverPage?.limit ?? (pageSize === 'all' ? Math.max(1, filtered.length) : pageSize);
  const totalRows = serverPage?.totalRows ?? filtered.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / loadedPageSize));
  const page = serverPage
    ? Math.floor(serverPage.offset / loadedPageSize)
    : Math.min(resultPage, pageCount - 1);
  const rows = useMemo(
    () =>
      serverPage ? filtered : filtered.slice(page * loadedPageSize, (page + 1) * loadedPageSize),
    [serverPage, filtered, page, loadedPageSize],
  );
  const viewportKey = JSON.stringify([
    serverPage?.token ?? null,
    serverPage?.offset ?? page * loadedPageSize,
    loadedPageSize,
    activeSort,
    serverPage?.filters,
  ]);
  const rectangle = gridCellRectangle(
    rows.map((row) => row.id),
    visibleColumns,
    cellAnchor,
    cell,
  );
  const selectedColumns =
    selectionMode === 'column' && columnSelection !== null
      ? [columnSelection]
      : selectionMode === 'rows'
        ? visibleColumns
        : rectangle.columns;
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const selectedRow = cell && allRows.find((row) => row.id === cell.row);
  const related = useMemo(
    () =>
      selectedRow ? relatedRecordChoices(statement, selectedRow, draft, schema, sessionId) : [],
    [statement, selectedRow, draft, schema, sessionId],
  );
  const relationshipReason = !statement.edit
    ? 'Relationships require a live result mapped directly to one table with its complete primary key.'
    : !onNavigateRelated
      ? 'Reconnect this result to browse its relationships.'
      : locked
        ? 'Finish the current operation or roll back the failed transaction before browsing.'
        : transaction.state !== 'idle' || transaction.gridPending
          ? 'Commit or roll back this transaction before browsing related rows.'
          : null;
  const availableRelated = relationshipReason
    ? related.map((choice) => ({ ...choice, unavailable: relationshipReason }))
    : related;
  const inspectorRowIndex = selectedRow ? rows.findIndex((row) => row.id === selectedRow.id) : -1;
  const inspectorReadOnly =
    disabled || busy
      ? 'This result is busy or disconnected.'
      : transaction.state === 'failed'
        ? 'Roll back the failed transaction before editing.'
        : selectedRow?.deleted
          ? 'This row is marked for deletion. Revert it to edit its values.'
          : !editable
            ? statement.readOnlyReason || 'This result cannot be safely edited.'
            : null;
  const selectedColumn = cell && editable?.columns[cell.column];
  const selectedValue =
    cell && selectedRow ? gridCellValue(draft, selectedRow, cell.column, statement.rows) : null;
  const selectedCount = allRows.filter((row) => selected.has(row.id) && !row.deleted).length;
  const anyWritable = useMemo(
    () => editable?.columns.some((column) => !column.generated),
    [editable],
  );
  const selectedWritable =
    !locked &&
    !!editable &&
    selectedRows.some((row) => !row.deleted) &&
    selectedColumns.some(
      (column) => editable.columns[column] && !editable.columns[column].generated,
    );
  const selectedNullable =
    selectedWritable &&
    selectedColumns.some(
      (column) => editable?.columns[column]?.nullable && !editable.columns[column].generated,
    );
  const selectedPending = selectedRows.some(
    (row) =>
      row.inserted ||
      row.deleted ||
      selectedColumns.some((column) => !!draft.updated[row.sourceIndex!]?.[column]),
  );

  return {
    emptyDraft,
    draft,
    pending,
    elsewhere,
    transactionActive,
    locked,
    allRows,
    serverPage,
    activeSort,
    serverBlocked,
    visibleColumns,
    filtered,
    loadedPageSize,
    totalRows,
    pageCount,
    page,
    rows,
    viewportKey,
    rectangle,
    selectedColumns,
    selectedRows,
    selectedRow,
    related,
    relationshipReason,
    availableRelated,
    inspectorRowIndex,
    inspectorReadOnly,
    selectedColumn,
    selectedValue,
    selectedCount,
    anyWritable,
    selectedWritable,
    selectedNullable,
    selectedPending,
  };
}
