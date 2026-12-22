import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CSSProperties } from 'react';
import { lazyNamed } from '../components/LazyDialog';
import { emptyGridDraft, gridCellValue, revertGridRows } from './gridDrafts';
import { findColumnExtension, findResultExtensionViews } from '../extensions/registry';
import type { GridImportPreview } from './GridImportDialog';
import { type CellEditor, type EditableGridProps } from './gridTypes';
import {
  buildColumnEntries,
  buildGridContextEntries,
  buildHeaderEntries,
  buildRelatedEntries,
} from './gridMenus';
import { handleGridKeyDown } from './gridKeyboard';
import { useEditableGridView } from './useEditableGridView';
import { useGridNavigation } from './useGridNavigation';
import { useGridClipboard } from './useGridClipboard';
import { useGridViewport } from './useGridViewport';
import { useGridDraftHistory } from './useGridDraftHistory';
import { useGridTableActions } from './useGridTableActions';
import { useGridSessionState } from './useGridSessionState';
import { GridToolbar } from './GridToolbar';
import { GridTable } from './GridTable';
import { GridPagination } from './GridPagination';
import { GridDialogs } from './GridDialogs';
import { computeSelectionStats } from './gridStats';
import './editable-grid.css';

const RecordInspector = lazyNamed(() => import('./RecordInspector'), 'RecordInspector');
const GridStatsPanel = lazyNamed(() => import('./GridStatsPanel'), 'GridStatsPanel');
const ResultChartView = lazyNamed(() => import('./ResultChartView'), 'ResultChartView');
import './record-inspector.css';

export type { EditableGridProps, GridSession } from './gridTypes';

export default function EditableGrid(props: EditableGridProps) {
  const { statement, transaction, sessionId, sessions } = props;
  const editable = statement.edit?.readOnly ? undefined : (statement.edit ?? undefined);
  const [, refresh] = useState(0);
  const rowHeight = props.rowHeight === 32 ? 32 : 27;
  const [customPageSize, setCustomPageSize] = useState<string | null>(null);
  const dragging = useRef(false);
  const dragMoved = useRef(false);
  const [headerContext, setHeaderContext] = useState<{
    x: number;
    y: number;
    column: number;
  } | null>(null);
  const [editor, setEditor] = useState<CellEditor | null>(null);
  const [dialogEditor, setDialogEditor] = useState<CellEditor | null>(null);
  const [filterDialog, setFilterDialog] = useState(false);
  const [exportDialog, setExportDialog] = useState(false);
  const [importPreview, setImportPreview] = useState<GridImportPreview | null>(null);
  const importFile = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [context, setContext] = useState<{ x: number; y: number } | null>(null);
  const [viewedValue, setViewedValue] = useState<string | null>(null);
  const inspectorEditor = useRef<HTMLElement | null>(null);
  const internalFocus = useRef(false);
  const cells = useRef(new Map<string, HTMLTableCellElement>());
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const {
    restored,
    copyFormat,
    setCopyFormat,
    search,
    setSearch,
    resultPage,
    setResultPage,
    pageSize,
    setPageSize,
    sort,
    setSort,
    hiddenColumns,
    setHiddenColumns,
    selectionMode,
    setSelectionMode,
    cellAnchor,
    setCellAnchor,
    columnSelection,
    setColumnSelection,
    selected,
    setSelected,
    cell,
    setCell,
    error,
    setError,
    inspectorOpen,
    setInspectorOpen,
    statsOpen,
    setStatsOpen,
    chartOpen,
    setChartOpen,
    activeExtensionView,
    setActiveExtensionView,
    focusFrame,
    selectionAnchor,
    viewportMeta,
    resetSelection: resetSessionSelection,
  } = useGridSessionState({
    statement,
    sessionId,
    sessions,
    defaultPageSize: props.defaultPageSize,
    resetOverlays: () => {
      setContext(null);
      setHeaderContext(null);
      setEditor(null);
      setDialogEditor(null);
      setImportPreview(null);
      setFilterDialog(false);
      setExportDialog(false);
      setViewedValue(null);
      setCustomPageSize(null);
    },
  });
  const {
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
    pageCount,
    page,
    rows,
    viewportKey,
    rectangle,
    selectedColumns,
    selectedRows,
    selectedRow,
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
  } = useEditableGridView({
    statement,
    editable,
    drafts: props.drafts,
    disabled: props.disabled,
    busy,
    transaction,
    hasPendingDrafts: props.hasPendingDrafts,
    onPageRequest: props.onPageRequest,
    onNavigateRelated: props.onNavigateRelated,
    schema: props.schema,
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
  });
  const [statsColumn, setStatsColumn] = useState(0);
  const extensionViews = findResultExtensionViews(statement, props.schema);
  const resolvedExtensionView =
    extensionViews.find((view) => view.id === activeExtensionView) ?? null;
  const chartActive = chartOpen && !resolvedExtensionView;
  const tableVisible = !resolvedExtensionView && !chartActive;
  const selectionStats = useMemo(
    () =>
      selectedRows.length && selectedColumns.length
        ? computeSelectionStats(statement, selectedRows, selectedColumns, draft)
        : null,
    [statement, selectedRows, selectedColumns, draft],
  );
  const extensionRows = useMemo(
    () =>
      tableVisible
        ? []
        : rows.map((row) =>
            statement.columns.map((_, colIdx) => {
              const value = gridCellValue(draft, row, colIdx, statement.rows);
              return value.kind === 'value' ? value.value : null;
            }),
          ),
    [tableVisible, rows, statement.columns, draft, statement.rows],
  );
  const { scrollPosition, columnSizes, columnOffsets, rowSlots, columnSlots } = useGridViewport({
    viewportRef: viewport,
    tableVisible,
    restored,
    statement,
    rows,
    visibleColumns,
    cell,
    rowHeight,
    viewportKey,
  });
  useLayoutEffect(() => {
    viewportMeta.current = { viewportKey, scrollPosition };
  }, [viewportKey, scrollPosition, viewportMeta]);

  useEffect(() => {
    if (!cell || rows.some((row) => row.id === cell.row)) return;
    setCell(null);
    setCellAnchor(null);
    setEditor(null);
    setColumnSelection(null);
    setSelected(new Set());
  }, [cell, rows, setCell, setCellAnchor, setColumnSelection, setSelected]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('blur', stop);
    };
  }, []);

  const { history, recordEditUndo, changeDraft, undoRedo } = useGridDraftHistory({
    drafts: props.drafts,
    editable,
    locked: !!locked,
    pending,
    onDraftChange: props.onDraftChange,
    refresh: () => refresh((value) => value + 1),
  });
  const pasteContext = {
    draft,
    cell,
    cellAnchor,
    selectionMode,
    statement,
    hiddenColumns,
    tableVisible,
  };
  const pasteState = useRef(pasteContext);
  pasteState.current = pasteContext;

  const resetSelection = useCallback(() => {
    resetSessionSelection(() => setEditor(null));
  }, [resetSessionSelection]);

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

  const selectedColumnExtension = cell
    ? findColumnExtension({
        column: statement.columns[cell.column],
        gridColumn: statement.edit?.columns[cell.column],
        schema: props.schema,
        sampleValues: selectedValue?.kind === 'value' ? [selectedValue.value] : undefined,
      })
    : null;
  const selectedExtensionCopyFormats = selectedColumnExtension?.copyFormats ?? [];

  const tableActions = useGridTableActions({
    statement,
    serverPage,
    serverBlocked,
    pageSize,
    activeSort,
    hiddenColumns,
    rows,
    selectedRow,
    cell,
    availableRelated,
    headerContext,
    importFileRef: importFile,
    onPageRequest: props.onPageRequest,
    setBusy,
    setError,
    setEditor,
    setCell,
    setSelected,
    setColumnSelection,
    setCellAnchor,
    setSelectionMode,
    setSort,
    setResultPage,
    setPageSize,
    setCustomPageSize,
    setHiddenColumns,
    setCopyFormat,
    setFilterDialog,
    resetSelection,
    startEdit: nav.startEdit,
    openInspector: nav.openInspector,
    navigateRelated: nav.navigateRelated,
    revertSelection: nav.revertSelection,
    changeSelectedCells: nav.changeSelectedCells,
    copySelection: clipboard.copySelection,
    copyAsExtensionFormat: (formatId) => {
      if (selectedValue?.kind !== 'value') return;
      const format = selectedExtensionCopyFormats.find((item) => item.id === formatId);
      const converted = format?.format(selectedValue.value);
      if (converted) clipboard.copyText(converted);
      else setError(`Could not convert this cell to ${format?.label ?? formatId}.`);
    },
    pasteSelection: clipboard.pasteSelection,
    copyText: clipboard.copyText,
    addRow: nav.addRow,
    deleteRows: nav.deleteRows,
    cloneRows: clipboard.cloneRows,
    openExport: clipboard.openExport,
    focusAddress: nav.focusAddress,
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
    selectedExtensionCopyFormats: selectedExtensionCopyFormats.map(({ id, label }) => ({
      id,
      label,
    })),
    hasSelectedValue: selectedValue?.kind === 'value',
  });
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

  return (
    <div
      className="editable-results"
      data-pending-rows={pending > 0}
      data-transaction-state={transaction.state}
      style={{ '--grid-row-height': `${rowHeight}px` } as CSSProperties}
      ref={container}
      onKeyDown={(event) => {
        if (!tableVisible) return;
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
          selectionMode,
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
        });
      }}
      onPaste={(event) => {
        if (!tableVisible) return;
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        event.preventDefault();
        clipboard.pasteText(event.clipboardData.getData('text/plain'));
      }}
      onCopy={(event) => {
        if (!tableVisible) return;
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
        statsOpen={statsOpen}
        chartOpen={chartActive}
        serverPage={serverPage}
        serverBlocked={serverBlocked}
        canExport={!!(props.onExport || props.onExportCsv)}
        search={search}
        searchInputRef={searchInput}
        relatedEntries={relatedEntries}
        columnEntries={columnEntries}
        hiddenColumnsSize={hiddenColumns.size}
        extensionViews={extensionViews.map(({ id, label }) => ({ id, label }))}
        activeExtensionView={resolvedExtensionView?.id ?? null}
        onSelectExtensionView={(id) => {
          setActiveExtensionView(id);
          if (id) setChartOpen(false);
        }}
        error={error}
        onAddRow={() => nav.addRow()}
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
        onToggleStats={() => {
          if (cell) setStatsColumn(cell.column);
          setStatsOpen((open) => !open);
        }}
        onToggleChart={() => {
          setActiveExtensionView(null);
          setChartOpen((open) => !open);
        }}
        onContextAction={tableActions.contextAction}
        onOpenFilter={() => setFilterDialog(true)}
        onOpenImport={() => importFile.current?.click()}
        onOpenExport={clipboard.openExport}
        onSearchChange={(value) => {
          resetSelection();
          setSearch(value);
          setResultPage(0);
        }}
        onColumnAction={tableActions.columnAction}
        onClearServerFilters={(request) => void tableActions.loadServerPage(request)}
      />
      <div className="grid-record-workspace">
        {resolvedExtensionView ? (
          <Suspense fallback={null}>
            <resolvedExtensionView.Component
              statement={statement}
              rows={extensionRows}
              selectedRowIndex={
                selectedRow ? rows.findIndex((row) => row.id === selectedRow.id) : null
              }
              schema={props.schema}
              host={props.extensionHost}
              onSelectRow={(displayIndex) => {
                const targetRow = rows[displayIndex];
                if (targetRow) {
                  nav.selectCells({ row: targetRow.id, column: cell?.column ?? 0 }, false, false);
                }
              }}
              onInspectRow={(displayIndex) => {
                const targetRow = rows[displayIndex];
                if (targetRow) {
                  nav.selectCells({ row: targetRow.id, column: cell?.column ?? 0 }, false, false);
                  setInspectorOpen(true);
                }
              }}
              onCopyText={clipboard.copyText}
            />
          </Suspense>
        ) : chartActive ? (
          <Suspense fallback={null}>
            <ResultChartView
              statement={statement}
              rows={extensionRows}
              onSelectRow={(displayIndex) => {
                const targetRow = rows[displayIndex];
                if (targetRow) {
                  nav.selectCells({ row: targetRow.id, column: cell?.column ?? 0 }, false, false);
                }
              }}
              onCopyText={clipboard.copyText}
            />
          </Suspense>
        ) : (
          <GridTable
            viewportRef={viewport}
            cellsRef={cells}
            internalFocusRef={internalFocus}
            draggingRef={dragging}
            dragMovedRef={dragMoved}
            statement={statement}
            schema={props.schema}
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
            applySort={tableActions.applySort}
            setHeaderContext={setHeaderContext}
            selectRow={nav.selectRow}
            toggleSelectAllRows={nav.toggleSelectAllRows}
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
        )}
        {inspectorOpen && (
          <Suspense fallback={null}>
            <RecordInspector
              statement={statement}
              schema={props.schema}
              extensionHost={props.extensionHost}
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
          </Suspense>
        )}
        {statsOpen && (
          <Suspense fallback={null}>
            <GridStatsPanel
              statement={statement}
              rows={filtered}
              draft={draft}
              selectedColumnIndex={statsColumn}
              onSelectColumn={setStatsColumn}
              onClose={() => setStatsOpen(false)}
            />
          </Suspense>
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
        selectionMode={selectionMode}
        selectedCount={selectedCount}
        selectedRowsCount={selectedRows.length}
        anySelectedDeleted={selectedRows.some((row) => row.deleted)}
        inspectorOpen={inspectorOpen}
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
        selectionStats={selectionStats}
        onToggleStats={() => {
          if (cell) setStatsColumn(cell.column);
          setStatsOpen((open) => !open);
        }}
        onDeleteRows={nav.deleteRows}
        onRevertSelected={() => {
          setEditor(null);
          changeDraft(revertGridRows(draft, selected));
        }}
        onCloneRows={clipboard.cloneRows}
        onToggleInspector={() => (inspectorOpen ? nav.closeInspector() : nav.openInspector())}
        onChangeCell={nav.changeCell}
        onFinishEditor={nav.finishEditor}
        onGoToPage={tableActions.goToPage}
        onChangePageSize={tableActions.changePageSize}
        onLoadServerPage={(request) => void tableActions.loadServerPage(request)}
      />
      <GridDialogs
        statement={statement}
        schema={props.schema}
        extensionHost={props.extensionHost}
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
          if (serverPage)
            void tableActions.loadServerPage({
              offset: 0,
              limit: value,
              sort: serverPage.sort,
            });
          else {
            resetSelection();
            setPageSize(value);
            setResultPage(0);
          }
        }}
        onCloseHeaderContext={() => setHeaderContext(null)}
        onColumnAction={tableActions.columnAction}
        onCloseContext={() => setContext(null)}
        onContextAction={tableActions.contextAction}
      />
    </div>
  );
}
