import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { GridPageRequest } from '../../shared/types';
import {
  emptyGridDraft,
  gridCellValue,
  gridDisplayRows,
  gridDraftCount,
  gridValueText,
  pendingGridRows,
  revertGridRows,
} from './gridDrafts';
import type { GridDraft } from './gridDrafts';
import { changeGridSort, sortGridRows, type GridSort } from './gridView';
import { gridCellRectangle } from './gridSelection';
import type { GridImportPreview } from './GridImportDialog';
import { relatedRecordChoices } from './relatedRecords';
import { RecordInspector } from './RecordInspector';
import {
  draftHistories,
  type CellAddress,
  type CellEditor,
  type EditableGridProps,
  type GridHistory,
  type GridSession,
} from './gridTypes';
import {
  buildColumnEntries,
  buildGridContextEntries,
  buildHeaderEntries,
  buildRelatedEntries,
} from './gridMenus';
import { handleGridKeyDown } from './gridKeyboard';
import { useGridNavigation } from './useGridNavigation';
import { useGridClipboard } from './useGridClipboard';
import { useGridViewport } from './useGridViewport';
import { GridToolbar } from './GridToolbar';
import { GridTable } from './GridTable';
import { GridPagination } from './GridPagination';
import { GridDialogs } from './GridDialogs';
import './editable-grid.css';
import './record-inspector.css';

export type { EditableGridProps, GridSession } from './gridTypes';

export default function EditableGrid(props: EditableGridProps) {
  const { statement, transaction } = props;
  const editable = statement.edit?.readOnly ? undefined : (statement.edit ?? undefined);
  const saved = useRef(props.sessions.get(props.sessionId)).current;
  const restored =
    saved && JSON.stringify(saved.statement.columns) === JSON.stringify(statement.columns)
      ? saved
      : null;
  const sameStatement = restored?.statement === statement;
  const [, refresh] = useState(0);
  const [copyFormat, setCopyFormat] = useState<'tsv' | 'csv'>(restored?.copyFormat ?? 'tsv');
  const [search, setSearch] = useState(restored?.search ?? '');
  const [resultPage, setResultPage] = useState(restored?.resultPage ?? 0);
  const [pageSize, setPageSize] = useState<number | 'all'>(
    restored?.pageSize ?? props.defaultPageSize ?? 100,
  );
  const rowHeight = props.rowHeight === 32 ? 32 : 27;
  const [customPageSize, setCustomPageSize] = useState<string | null>(null);
  const [sort, setSort] = useState<GridSort[]>(restored?.sort ?? []);
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(
    restored?.hiddenColumns ?? new Set(),
  );
  const [selectionMode, setSelectionMode] = useState<'cells' | 'rows' | 'column'>(
    sameStatement ? restored.selectionMode : 'cells',
  );
  const [cellAnchor, setCellAnchor] = useState<CellAddress | null>(
    sameStatement ? restored.cellAnchor : null,
  );
  const dragging = useRef(false);
  const dragMoved = useRef(false);
  const [columnSelection, setColumnSelection] = useState<number | null>(
    sameStatement ? restored.columnSelection : null,
  );
  const [headerContext, setHeaderContext] = useState<{
    x: number;
    y: number;
    column: number;
  } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(
    sameStatement ? restored.selected : new Set(),
  );
  const [cell, setCell] = useState<CellAddress | null>(sameStatement ? restored.cell : null);
  const [editor, setEditor] = useState<CellEditor | null>(null);
  const [dialogEditor, setDialogEditor] = useState<CellEditor | null>(null);
  const [filterDialog, setFilterDialog] = useState(false);
  const [exportDialog, setExportDialog] = useState(false);
  const [importPreview, setImportPreview] = useState<GridImportPreview | null>(null);
  const importFile = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setErrorState] = useState(sameStatement ? restored.error : '');
  const { sessionId, sessions } = props;
  const setError = useCallback(
    (value: string) => {
      setErrorState(value);
      const session = sessions.get(sessionId);
      if (session) session.error = value;
    },
    [sessionId, sessions],
  );
  const [context, setContext] = useState<{ x: number; y: number } | null>(null);
  const [viewedValue, setViewedValue] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(restored?.inspectorOpen ?? false);
  const inspectorEditor = useRef<HTMLElement | null>(null);
  const internalFocus = useRef(false);
  const focusFrame = useRef<number | null>(null);
  const cells = useRef(new Map<string, HTMLTableCellElement>());
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const selectionAnchor = useRef<string | null>(sameStatement ? restored.selectionAnchor : null);
  const emptyDraft = useMemo(emptyGridDraft, []);
  const draft = editable ? (props.drafts.get(editable.token) ?? emptyDraft) : emptyDraft;
  const pending = gridDraftCount(draft);
  const elsewhere = pendingGridRows(props.drafts, editable?.token);
  const transactionActive =
    pending + elsewhere > 0 || transaction.state !== 'idle' || transaction.gridPending;
  const locked = props.disabled || busy || transaction.state === 'failed';
  const allRows = useMemo(() => gridDisplayRows(statement.rows, draft), [statement.rows, draft]);
  const serverPage = props.onPageRequest ? statement.page : null;
  const activeSort: GridSort[] = serverPage
    ? serverPage.sort.map((item) => ({
        column: item.column,
        direction: item.direction === 'asc' ? 'ascending' : 'descending',
      }))
    : sort;
  const serverBlocked = !!(
    locked ||
    pending ||
    props.hasPendingDrafts ||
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
  const { scrollPosition, columnSizes, columnOffsets, rowSlots, columnSlots } = useGridViewport({
    viewportRef: viewport,
    restored,
    statement,
    rows,
    visibleColumns,
    cell,
    rowHeight,
    viewportKey,
  });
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
      selectedRow
        ? relatedRecordChoices(statement, selectedRow, draft, props.schema, props.sessionId)
        : [],
    [statement, selectedRow, draft, props.schema, props.sessionId],
  );
  const relationshipReason = !statement.edit
    ? 'Relationships require a live result mapped directly to one table with its complete primary key.'
    : !props.onNavigateRelated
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
    props.disabled || busy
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
  const pasteState = useRef({ draft, cell, cellAnchor, selectionMode, statement, hiddenColumns });
  pasteState.current = { draft, cell, cellAnchor, selectionMode, statement, hiddenColumns };

  const session = useRef<GridSession>(null!);
  session.current = {
    statement,
    copyFormat,
    search,
    resultPage,
    pageSize,
    sort,
    hiddenColumns,
    selectionMode,
    cellAnchor,
    columnSelection,
    selected,
    cell,
    selectionAnchor: selectionAnchor.current,
    viewportKey,
    scrollTop: 0,
    scrollLeft: 0,
    error,
    inspectorOpen,
  };
  useLayoutEffect(
    () => () => {
      sessions.set(sessionId, { ...session.current, ...scrollPosition.current });
    },
    [scrollPosition, sessionId, sessions],
  );

  const previousStatement = useRef(statement);
  useEffect(() => {
    if (previousStatement.current === statement) return;
    previousStatement.current = statement;
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    setContext(null);
    setHeaderContext(null);
    setCell(null);
    setEditor(null);
    setDialogEditor(null);
    setImportPreview(null);
    setFilterDialog(false);
    setExportDialog(false);
    setViewedValue(null);
    setCustomPageSize(null);
    setError('');
    setSelected(new Set());
    setColumnSelection(null);
    setCellAnchor(null);
    setSelectionMode('cells');
    selectionAnchor.current = null;
  }, [statement, setError]);

  useEffect(() => {
    const histories = draftHistories.get(props.drafts);
    if (!histories) return;
    for (const token of histories.keys())
      if (!props.drafts.has(token) && token !== editable?.token) histories.delete(token);
  }, [props.drafts, editable?.token, pending]);

  useEffect(() => {
    if (!cell || rows.some((row) => row.id === cell.row)) return;
    setCell(null);
    setCellAnchor(null);
    setEditor(null);
    setColumnSelection(null);
    setSelected(new Set());
  }, [cell, rows]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('blur', stop);
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    };
  }, []);

  function history(): GridHistory | null {
    if (!editable) return null;
    let histories = draftHistories.get(props.drafts);
    if (!histories) {
      histories = new Map();
      draftHistories.set(props.drafts, histories);
    }
    let value = histories.get(editable.token);
    if (!value) {
      value = { undo: [], redo: [] };
      histories.set(editable.token, value);
    }
    return value;
  }

  function recordEditUndo(previous: GridDraft) {
    if (!editable) return;
    const current = props.drafts.get(editable.token) ?? emptyGridDraft();
    if (JSON.stringify(previous) === JSON.stringify(current)) return;
    const edits = history()!;
    edits.undo.push(previous);
    if (edits.undo.length > 100) edits.undo.shift();
    edits.redo = [];
  }

  function changeDraft(next: GridDraft, record = true) {
    if (!editable) return;
    const previous = props.drafts.get(editable.token) ?? emptyGridDraft();
    if (record && JSON.stringify(previous) !== JSON.stringify(next)) {
      const edits = history()!;
      edits.undo.push(previous);
      if (edits.undo.length > 100) edits.undo.shift();
      edits.redo = [];
    }
    const value = gridDraftCount(next) ? next : null;
    if (value) props.drafts.set(editable.token, value);
    else props.drafts.delete(editable.token);
    props.onDraftChange(editable.token, value);
    refresh((value) => value + 1);
  }

  function undoRedo(redo: boolean) {
    if (locked || !editable) return;
    const edits = history()!;
    const next = (redo ? edits.redo : edits.undo).pop();
    if (!next) return;
    (redo ? edits.undo : edits.redo).push(props.drafts.get(editable.token) ?? emptyGridDraft());
    changeDraft(next, false);
  }

  function resetSelection() {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    setCell(null);
    setCellAnchor(null);
    setSelected(new Set());
    setColumnSelection(null);
    setSelectionMode('cells');
    setEditor(null);
    selectionAnchor.current = null;
  }

  const nav = useGridNavigation({
    containerRef: container,
    viewportRef: viewport,
    cellsRef: cells,
    focusFrameRef: focusFrame,
    internalFocusRef: internalFocus,
    selectionAnchorRef: selectionAnchor,
    inspectorEditorRef: inspectorEditor,
    pasteStateRef: pasteState,
    statement,
    editable,
    draft,
    allRows,
    filtered,
    rows,
    visibleColumns,
    columnOffsets,
    rowHeight,
    loadedPageSize,
    cell,
    cellAnchor,
    selectionMode,
    selected,
    selectedColumns,
    selectedRows,
    selectedRow,
    selectedColumn,
    selectedCount,
    editor,
    busy,
    disabled: props.disabled,
    locked,
    inspectorRowIndex,
    inspectorReadOnly,
    relationshipReason,
    history,
    recordEditUndo,
    changeDraft,
    setError,
    setSelectionMode,
    setColumnSelection,
    setCellAnchor,
    setCell,
    setSelected,
    setEditor,
    setDialogEditor,
    setViewedValue,
    setContext,
    setHeaderContext,
    setBusy,
    setResultPage,
    setInspectorOpen,
    onSubmit: props.onSubmit,
    onCommit: props.onCommit,
    onRollback: props.onRollback,
    onNavigateRelated: props.onNavigateRelated,
  });

  const clipboard = useGridClipboard({
    containerRef: container,
    searchInputRef: searchInput,
    pasteStateRef: pasteState,
    statement,
    editable,
    draft,
    allRows,
    filtered,
    rows,
    selectedRows,
    selectedColumns,
    visibleColumns,
    selected,
    selectedRow,
    cell,
    cellAnchor,
    selectionMode,
    hiddenColumns,
    rectangleRows: rectangle.rows,
    rectangleColumns: rectangle.columns,
    copyFormat,
    locked,
    pending,
    loadedPageSize,
    importPreview,
    onCopyText: props.onCopyText,
    onReadText: props.onReadText,
    onExportCsv: props.onExportCsv,
    hasOnExport: !!props.onExport,
    changeDraft,
    changeCell: nav.changeCell,
    undoRedo,
    addRow: nav.addRow,
    action: nav.action,
    selectAllCells: nav.selectAllCells,
    focusAddress: nav.focusAddress,
    resetSelection,
    setError,
    setEditor,
    setImportPreview,
    setExportDialog,
    setSearch,
    setResultPage,
    setSelectionMode,
    setCellAnchor,
    setColumnSelection,
    setSelected,
    setCell,
  });

  const relatedEntries = buildRelatedEntries({
    availableRelated,
    selectedRow,
    relationshipReason,
  });
  const contextEntries = buildGridContextEntries({
    editable,
    selectedColumn,
    selectedRow,
    locked,
    disabled: props.disabled,
    busy,
    selectedWritable,
    selectedNullable,
    selectedPending,
    cell,
    copyFormat,
    selectedRowsCount: selectedRows.length,
    selectedColumnsCount: selectedColumns.length,
    selectedCount,
    canExport: !!(props.onExportCsv || props.onExport),
    relatedEntries,
  });

  function contextAction(id: string) {
    if (id === 'cell.edit' && selectedRow && cell) nav.startEdit(selectedRow, cell.column);
    else if (id === 'cell.expandedEdit' && selectedRow && cell)
      nav.startEdit(selectedRow, cell.column, true);
    else if (id === 'row.inspect') nav.openInspector();
    else if (id.startsWith('related.open.')) {
      const choice = availableRelated.find((choice) => `related.open.${choice.id}` === id);
      if (choice) void nav.navigateRelated(choice);
    } else if (id === 'cell.revert') nav.revertSelection();
    else if (id === 'cell.default') nav.changeSelectedCells({ kind: 'default' });
    else if (id === 'cell.clear') nav.changeSelectedCells({ kind: 'value', value: '' });
    else if (id === 'cell.null') nav.changeSelectedCells({ kind: 'null' });
    else if (id === 'cell.copy') clipboard.copySelection();
    else if (id === 'cell.paste') void clipboard.pasteSelection();
    else if (id === 'extractor.tsv' || id === 'extractor.csv')
      setCopyFormat(id === 'extractor.csv' ? 'csv' : 'tsv');
    else if (id === 'row.add') nav.addRow();
    else if (id === 'row.delete') nav.deleteRows();
    else if (id === 'row.clone') clipboard.cloneRows();
    else if (id === 'cell.import') importFile.current?.click();
    else if (id === 'cell.export') clipboard.openExport();
  }

  async function loadServerPage(request: GridPageRequest) {
    if (!props.onPageRequest || serverBlocked) return;
    setBusy(true);
    setError('');
    setEditor(null);
    try {
      await props.onPageRequest({
        ...request,
        filters: request.filters ?? serverPage?.filters ?? [],
      });
      setCell(null);
      setSelected(new Set());
      setColumnSelection(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  function applySort(column: number, direction: GridSort['direction'] | null, additive = false) {
    const next = changeGridSort(activeSort, column, direction, additive);
    if (serverPage) {
      void loadServerPage({
        offset: 0,
        limit: serverPage.limit,
        sort: next.map((item) => ({
          column: item.column,
          direction: item.direction === 'ascending' ? 'asc' : 'desc',
        })),
      });
    } else {
      resetSelection();
      setSort(next);
      setResultPage(0);
    }
  }

  function goToPage(pageIndex: number) {
    if (serverPage)
      void loadServerPage({
        offset: pageIndex * serverPage.limit,
        limit: serverPage.limit,
        sort: serverPage.sort,
      });
    else {
      resetSelection();
      setResultPage(pageIndex);
    }
  }

  function showColumns(next: Set<number>) {
    if (next.size >= statement.columns.length) return;
    setHiddenColumns(next);
    setEditor(null);
    if (cell) {
      const address = {
        ...cell,
        column: next.has(cell.column)
          ? statement.columns.findIndex((_, index) => !next.has(index))
          : cell.column,
      };
      setCell(address);
      setCellAnchor(address);
      setSelected(new Set([cell.row]));
      setColumnSelection(null);
      setSelectionMode('cells');
    }
  }

  const columnEntries = buildColumnEntries(statement.columns, hiddenColumns, visibleColumns.length);
  const headerEntries = buildHeaderEntries({
    columns: statement.columns,
    hiddenColumns,
    visibleColumnsCount: visibleColumns.length,
    filteredCount: filtered.length,
    serverPage,
    serverBlocked,
    activeSortCount: activeSort.length,
  });

  function columnAction(id: string) {
    const column = headerContext?.column;
    if (id.startsWith('column.toggle.')) {
      const index = Number(id.slice('column.toggle.'.length));
      const next = new Set(hiddenColumns);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      showColumns(next);
    } else if (id === 'column.filter') setFilterDialog(true);
    else if (id === 'column.showAll') showColumns(new Set());
    else if (id === 'column.clearSort') {
      if (serverPage) void loadServerPage({ offset: 0, limit: serverPage.limit, sort: [] });
      else {
        resetSelection();
        setSort([]);
        setResultPage(0);
      }
    } else if (column !== undefined) {
      if (id === 'column.copyName') clipboard.copyText(statement.columns[column].name);
      else if (id === 'column.select') {
        setSelectionMode('column');
        setCellAnchor(null);
        setColumnSelection(column);
        setSelected(new Set(rows.map((row) => row.id)));
        if (rows[0]) {
          const address = { row: rows[0].id, column };
          setCell(address);
          nav.focusAddress(address);
        }
      } else if (id === 'column.hide') showColumns(new Set([...hiddenColumns, column]));
      else if (id === 'column.hideOthers')
        showColumns(
          new Set(statement.columns.map((_, index) => index).filter((index) => index !== column)),
        );
      else if (id === 'column.ascending' || id === 'column.addAscending')
        applySort(column, 'ascending', id === 'column.addAscending');
      else if (id === 'column.descending' || id === 'column.addDescending')
        applySort(column, 'descending', id === 'column.addDescending');
    }
  }

  function changePageSize(value: string) {
    if (value === 'custom') {
      setCustomPageSize(String(serverPage?.limit ?? (pageSize === 'all' ? 100 : pageSize)));
      return;
    }
    if (serverPage) {
      void loadServerPage({ offset: 0, limit: Number(value), sort: serverPage.sort });
      return;
    }
    resetSelection();
    setPageSize(value === 'all' ? 'all' : Number(value));
    setResultPage(0);
    setEditor(null);
  }

  return (
    <div
      className="editable-results"
      data-pending-rows={pending > 0}
      data-transaction-state={transaction.state}
      style={{ '--grid-row-height': `${rowHeight}px` } as CSSProperties}
      ref={container}
      onKeyDown={(event) =>
        handleGridKeyDown(event, {
          modalOpen: !!(
            dialogEditor ||
            filterDialog ||
            exportDialog ||
            importPreview ||
            customPageSize !== null
          ),
          searchInput: searchInput.current,
          viewedValue,
          cell,
          inspectorOpen,
          locked,
          pending,
          hasPendingDrafts: props.hasPendingDrafts,
          transactionState: transaction.state,
          editor,
          selectedRow,
          visibleColumns,
          rows,
          viewportHeight: viewport.current?.clientHeight ?? rowHeight * 10,
          rowHeight,
          cells: cells.current,
          selectionAnchorRef: selectionAnchor,
          closeViewedValue: () => setViewedValue(null),
          focusAddress: (address) => nav.focusAddress(address),
          openInspector: nav.openInspector,
          closeInspector: nav.closeInspector,
          onAction: (kind) => void nav.action(kind),
          addRow: nav.addRow,
          revertSelection: nav.revertSelection,
          undoRedo,
          changeSelectedCells: nav.changeSelectedCells,
          cloneRows: clipboard.cloneRows,
          setContext,
          finishEditor: nav.finishEditor,
          moveCell: nav.moveCell,
          selectAllCells: nav.selectAllCells,
          selectCells: (address, extend) => nav.selectCells(address, extend),
          startEdit: (row, column) => nav.startEdit(row, column),
          setSelectionMode,
          setColumnSelection,
          setCellAnchor,
          setSelected,
          deleteRows: nav.deleteRows,
        })
      }
      onPaste={(event) => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        event.preventDefault();
        clipboard.pasteText(event.clipboardData.getData('text/plain'));
      }}
      onCopy={(event) => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', clipboard.selectedText());
      }}
    >
      <input
        ref={importFile}
        type="file"
        accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
        aria-label="Import data file"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void clipboard.importRows(file);
        }}
      />
      <GridToolbar
        editable={editable}
        readOnlyReason={statement.readOnlyReason ?? undefined}
        pagingUnavailableReason={statement.pagingUnavailableReason ?? undefined}
        transaction={transaction}
        transactionActive={transactionActive}
        pending={pending}
        elsewhere={elsewhere}
        locked={!!locked}
        busy={busy}
        disabled={props.disabled}
        selectedCount={selectedCount}
        selectedPending={selectedPending}
        rowsLength={rows.length}
        inspectorOpen={inspectorOpen}
        serverPage={serverPage}
        serverBlocked={serverBlocked}
        canExport={!!(props.onExport || props.onExportCsv)}
        search={search}
        searchInputRef={searchInput}
        relatedEntries={relatedEntries}
        columnEntries={columnEntries}
        hiddenColumnsSize={hiddenColumns.size}
        error={error}
        onAddRow={nav.addRow}
        onDeleteRows={nav.deleteRows}
        onRevertLocal={() => {
          setEditor(null);
          changeDraft(emptyGridDraft());
        }}
        onRevertSelected={() => {
          setEditor(null);
          changeDraft(revertGridRows(draft, selected));
        }}
        onAction={(kind) => void nav.action(kind)}
        onToggleInspector={() => (inspectorOpen ? nav.closeInspector() : nav.openInspector())}
        onContextAction={contextAction}
        onOpenFilter={() => setFilterDialog(true)}
        onOpenImport={() => importFile.current?.click()}
        onOpenExport={clipboard.openExport}
        onSearchChange={(value) => {
          resetSelection();
          setSearch(value);
          setResultPage(0);
        }}
        onColumnAction={columnAction}
        onClearServerFilters={(request) => void loadServerPage(request)}
      />
      <div className="grid-record-workspace">
        <GridTable
          viewportRef={viewport}
          cellsRef={cells}
          internalFocusRef={internalFocus}
          draggingRef={dragging}
          dragMovedRef={dragMoved}
          statement={statement}
          editable={editable}
          draft={draft}
          rows={rows}
          visibleColumns={visibleColumns}
          columnSizes={columnSizes}
          columnOffsets={columnOffsets}
          rowSlots={rowSlots}
          columnSlots={columnSlots}
          rowHeight={rowHeight}
          activeSort={activeSort}
          serverPage={serverPage}
          serverBlocked={serverBlocked}
          selectionMode={selectionMode}
          selected={selected}
          columnSelection={columnSelection}
          cell={cell}
          editor={editor}
          locked={locked}
          search={search}
          applySort={applySort}
          setHeaderContext={setHeaderContext}
          selectRow={nav.selectRow}
          isCellSelected={nav.isCellSelected}
          selectCells={nav.selectCells}
          focusAddress={nav.focusAddress}
          setCell={setCell}
          setContext={setContext}
          startEdit={nav.startEdit}
          changeDraft={changeDraft}
          changeCell={nav.changeCell}
          finishEditor={nav.finishEditor}
          addRow={nav.addRow}
        />
        {inspectorOpen && (
          <RecordInspector
            statement={statement}
            row={selectedRow || null}
            draft={draft}
            rowNumber={
              selectedRow?.sourceIndex === null || selectedRow?.sourceIndex === undefined
                ? 0
                : (serverPage?.offset ?? 0) + selectedRow.sourceIndex + 1
            }
            previous={inspectorRowIndex > 0}
            next={inspectorRowIndex >= 0 && inspectorRowIndex < rows.length - 1}
            readOnlyReason={inspectorReadOnly}
            related={availableRelated}
            relationshipReason={relationshipReason}
            partialCatalog={props.schema?.catalog?.complete === false}
            onMove={nav.inspectRow}
            onEdit={nav.editInspectedCell}
            onRelated={(choice) => void nav.navigateRelated(choice)}
            onCopy={clipboard.copyText}
            onClose={nav.closeInspector}
          />
        )}
      </div>
      <GridPagination
        statement={statement}
        editable={editable}
        anyWritable={anyWritable}
        cell={cell}
        selectedRow={selectedRow}
        selectedColumn={selectedColumn}
        selectedValue={selectedValue}
        locked={!!locked}
        busy={busy}
        editor={editor}
        page={page}
        pageCount={pageCount}
        pageSize={pageSize}
        loadedPageSize={loadedPageSize}
        filteredLength={filtered.length}
        sortLength={sort.length}
        search={search}
        serverBlocked={serverBlocked}
        onChangeCell={nav.changeCell}
        onFinishEditor={nav.finishEditor}
        onGoToPage={goToPage}
        onChangePageSize={changePageSize}
        onLoadServerPage={(request) => void loadServerPage(request)}
      />
      <GridDialogs
        statement={statement}
        editable={editable}
        draft={draft}
        allRows={allRows}
        selected={selected}
        cell={cell}
        locked={locked}
        pending={pending}
        hasPendingDrafts={props.hasPendingDrafts}
        transaction={transaction}
        serverPage={serverPage}
        dialogEditor={dialogEditor}
        importPreview={importPreview}
        filterDialog={filterDialog}
        exportDialog={exportDialog}
        viewedValue={viewedValue}
        customPageSize={customPageSize}
        headerContext={headerContext}
        context={context}
        headerEntries={headerEntries}
        contextEntries={contextEntries}
        exportProgress={props.exportProgress}
        resultForRows={clipboard.resultForRows}
        onChangeDraft={changeDraft}
        onSetError={setError}
        onCloseCellDialog={nav.closeCellDialog}
        onApplyImport={clipboard.applyImport}
        onCloseImport={() => setImportPreview(null)}
        onCloseFilter={() => setFilterDialog(false)}
        onPageRequest={props.onPageRequest}
        onExport={props.onExport}
        onCancelExport={props.onCancelExport}
        onExportBackground={props.onExportBackground}
        onCloseExport={() => setExportDialog(false)}
        onCopyText={clipboard.copyText}
        onCloseViewedValue={() => {
          setViewedValue(null);
          if (cell) nav.focusAddress(cell);
        }}
        onCustomPageSizeChange={setCustomPageSize}
        onApplyCustomPageSize={(value) => {
          if (serverPage) void loadServerPage({ offset: 0, limit: value, sort: serverPage.sort });
          else {
            resetSelection();
            setPageSize(value);
            setResultPage(0);
          }
        }}
        onCloseHeaderContext={() => setHeaderContext(null)}
        onColumnAction={columnAction}
        onCloseContext={() => setContext(null)}
        onContextAction={contextAction}
      />
    </div>
  );
}
