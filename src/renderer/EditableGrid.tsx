import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Columns3, Copy, FileDown, FileUp, Filter, Link2, LockKeyhole, Minus, Plus, Search, Sigma, Undo2, X } from 'lucide-react';
import type { GridPageRequest, ResultExportProgress, ResultExportRequest, ResultExportResult, SchemaInfo, StatementResult, TransactionStatus } from '../shared/types';
import { ActionMenu, ContextMenu, type MenuEntry } from './Menus';
import { toCsv } from './results';
import { ColumnIcon, PrimaryKeyIcon, RefreshIcon } from './DatabaseIcons';
import { addGridRow, deleteGridRows, emptyGridDraft, gridCellValue, gridDisplayRows, gridDraftCount, gridValueText, originalGridValue, pendingGridRows, revertGridRows, setGridCell } from './gridDrafts';
import type { GridDisplayRow, GridDraft, GridValue } from './gridDrafts';
import { changeGridSort, sortGridRows, type GridSort } from './gridView';
import { gridCellRectangle, gridClipboardText } from './gridSelection';
import { gridViewportSlots } from './gridViewport';
import { gridEditorKind, validateGridValue } from './gridCellTypes';
import { GridCellDialog } from './GridCellDialog';
import { GridFilterDialog } from './GridFilterDialog';
import { GridExportDialog } from './GridExportDialog';
import { GridImportDialog, type GridImportPreview } from './GridImportDialog';
import { gridImportByteLimit, parseGridImport } from './gridImport';
import { relatedRecordChoices, type RelatedRecordChoice, type RelatedRecordRequest } from './relatedRecords';
import { RecordInspector } from './RecordInspector';
import { GridTransactionStatus } from './GridTransactionStatus';
import './editable-grid.css';
import './record-inspector.css';

export interface EditableGridProps {
  statement: StatementResult;
  sessionId: string;
  sessions: Map<string, GridSession>;
  drafts: Map<string, GridDraft>;
  disabled?: boolean;
  defaultPageSize?: number;
  rowHeight?: number;
  schema?: SchemaInfo | null;
  onNavigateRelated?(request: RelatedRecordRequest): Promise<void>;
  hasPendingDrafts?: boolean;
  transaction: TransactionStatus;
  onPageRequest?(request: GridPageRequest): Promise<void>;
  onDraftChange(token: string, draft: GridDraft | null): void;
  onSubmit(draft: GridDraft): Promise<boolean>;
  onCommit(): Promise<boolean>;
  onRollback(): Promise<boolean>;
  onCopyText?(text: string): void | Promise<void>;
  onReadText?(): Promise<string>;
  onExportCsv?(csv: string): void | Promise<void>;
  onExport?(request: ResultExportRequest): Promise<ResultExportResult | null>;
  onCancelExport?(exportId: string): Promise<void>;
  onExportBackground?(): void;
  exportProgress?: ResultExportProgress | null;
  onCellContextMenu?(event: MouseEvent, value: unknown, row: unknown[]): void;
}

interface CellAddress { row: string; column: number }
interface CellEditor extends CellAddress { initial: GridValue }
interface GridHistory { undo: GridDraft[]; redo: GridDraft[] }
export interface GridSession {
  statement: StatementResult;
  copyFormat: 'tsv' | 'csv';
  search: string;
  resultPage: number;
  pageSize: number | 'all';
  sort: GridSort[];
  hiddenColumns: Set<number>;
  selectionMode: 'cells' | 'rows' | 'column';
  cellAnchor: CellAddress | null;
  columnSelection: number | null;
  selected: Set<string>;
  cell: CellAddress | null;
  selectionAnchor: string | null;
  viewportKey: string;
  scrollTop: number;
  scrollLeft: number;
  error: string;
  inspectorOpen?: boolean;
}
const draftHistories = new WeakMap<Map<string, GridDraft>, Map<string, GridHistory>>();

export default function EditableGrid(props: EditableGridProps) {
  const { statement, transaction } = props;
  const editable = statement.edit?.readOnly ? undefined : statement.edit;
  const saved = useRef(props.sessions.get(props.sessionId)).current;
  const restored = saved && JSON.stringify(saved.statement.columns) === JSON.stringify(statement.columns) ? saved : null;
  const sameStatement = restored?.statement === statement;
  const [, refresh] = useState(0);
  const [copyFormat, setCopyFormat] = useState<'tsv' | 'csv'>(restored?.copyFormat ?? 'tsv');
  const [search, setSearch] = useState(restored?.search ?? '');
  const [resultPage, setResultPage] = useState(restored?.resultPage ?? 0);
  const [pageSize, setPageSize] = useState<number | 'all'>(restored?.pageSize ?? props.defaultPageSize ?? 100);
  const rowHeight = props.rowHeight === 32 ? 32 : 27;
  const [customPageSize, setCustomPageSize] = useState<string | null>(null);
  const [sort, setSort] = useState<GridSort[]>(restored?.sort ?? []);
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(restored?.hiddenColumns ?? new Set());
  const [selectionMode, setSelectionMode] = useState<'cells' | 'rows' | 'column'>(sameStatement ? restored.selectionMode : 'cells');
  const [cellAnchor, setCellAnchor] = useState<CellAddress | null>(sameStatement ? restored.cellAnchor : null);
  const dragging = useRef(false);
  const dragMoved = useRef(false);
  const [columnSelection, setColumnSelection] = useState<number | null>(sameStatement ? restored.columnSelection : null);
  const [headerContext, setHeaderContext] = useState<{ x: number; y: number; column: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(sameStatement ? restored.selected : new Set());
  const [cell, setCell] = useState<CellAddress | null>(sameStatement ? restored.cell : null);
  const [editor, setEditor] = useState<CellEditor | null>(null);
  const [dialogEditor, setDialogEditor] = useState<CellEditor | null>(null);
  const [filterDialog, setFilterDialog] = useState(false);
  const [exportDialog, setExportDialog] = useState(false);
  const [importPreview, setImportPreview] = useState<GridImportPreview | null>(null);
  const importFile = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setErrorState] = useState(sameStatement ? restored.error : '');
  function setError(value: string) { setErrorState(value); const session = props.sessions.get(props.sessionId); if (session) session.error = value; }
  const [context, setContext] = useState<{ x: number; y: number } | null>(null);
  const [viewedValue, setViewedValue] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(restored?.inspectorOpen ?? false);
  const inspectorEditor = useRef<HTMLElement | null>(null);
  const internalFocus = useRef(false);
  const focusFrame = useRef<number | null>(null);
  const cells = useRef(new Map<string, HTMLTableCellElement>());
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: restored?.scrollTop ?? 0, left: restored?.scrollLeft ?? 0, width: 0, height: 0 });
  const searchInput = useRef<HTMLInputElement>(null);
  const selectionAnchor = useRef<string | null>(sameStatement ? restored.selectionAnchor : null);
  const emptyDraft = useMemo(emptyGridDraft, []);
  const draft = editable ? props.drafts.get(editable.token) ?? emptyDraft : emptyDraft;
  const pending = gridDraftCount(draft);
  const elsewhere = pendingGridRows(props.drafts, editable?.token);
  const transactionActive = pending + elsewhere > 0 || transaction.state !== 'idle' || transaction.gridPending;
  const locked = props.disabled || busy || transaction.state === 'failed';
  const allRows = useMemo(() => gridDisplayRows(statement.rows, draft), [statement.rows, draft]);
  const serverPage = props.onPageRequest ? statement.page : null;
  const activeSort: GridSort[] = serverPage ? serverPage.sort.map(item => ({ column: item.column, direction: item.direction === 'asc' ? 'ascending' : 'descending' })) : sort;
  const serverBlocked = !!(locked || pending || props.hasPendingDrafts || transaction.state !== 'idle' || transaction.gridPending);
  const visibleColumns = useMemo(() => statement.columns.map((_, index) => index).filter(index => !hiddenColumns.has(index)), [statement.columns, hiddenColumns]);
  const filtered = useMemo(() => sortGridRows(allRows.filter(row => row.inserted || row.deleted || !!draft.updated[row.sourceIndex!] || !search || statement.columns.some((_, column) => gridValueText(gridCellValue(draft, row, column, statement.rows)).toLocaleLowerCase().includes(search.toLocaleLowerCase()))), statement.rows, statement.columns, serverPage ? [] : sort), [allRows, draft, search, statement.rows, statement.columns, serverPage, sort]);
  const loadedPageSize = serverPage?.limit ?? (pageSize === 'all' ? Math.max(1, filtered.length) : pageSize);
  const totalRows = serverPage?.totalRows ?? filtered.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / loadedPageSize));
  const page = serverPage ? Math.floor(serverPage.offset / loadedPageSize) : Math.min(resultPage, pageCount - 1);
  const rows = useMemo(() => serverPage ? filtered : filtered.slice(page * loadedPageSize, (page + 1) * loadedPageSize), [serverPage, filtered, page, loadedPageSize]);
  const columnWidths = useMemo(() => statement.columns.map((column, index) => {
    let width = Math.min(600, Math.max(90, column.name.length * 8 + 60));
    for (const values of statement.rows.slice(0, 100)) {
      const value = values[index];
      const length = value == null ? 4 : typeof value === 'object' ? 30 : String(value).length;
      width = Math.min(600, Math.max(width, Math.min(74, length) * 8 + 12));
    }
    return width;
  }), [statement.columns, statement.rows]);
  const columnSizes = useMemo(() => {
    const sizes = visibleColumns.map(index => columnWidths[index]);
    if (sizes.length) sizes[sizes.length - 1] += Math.max(0, view.width - 40 - sizes.reduce((sum, width) => sum + width, 0));
    return sizes;
  }, [visibleColumns, columnWidths, view.width]);
  const columnOffsets = useMemo(() => {
    const offsets = [0];
    for (const width of columnSizes) offsets.push(offsets.at(-1)! + width);
    return offsets;
  }, [columnSizes]);
  const rowOffsets = useMemo(() => Array.from({ length: rows.length + 1 }, (_, index) => index * rowHeight), [rows.length, rowHeight]);
  const rowSlots = gridViewportSlots(rowOffsets, view.top, view.height, rows.length <= 100 ? 100 : 12, cell ? rows.findIndex(row => row.id === cell.row) : -1);
  const columnSlots = gridViewportSlots(columnOffsets, view.left, Math.max(0, view.width - 40), 2, cell ? visibleColumns.indexOf(cell.column) : -1);
  const viewportKey = JSON.stringify([serverPage?.token ?? null, serverPage?.offset ?? page * loadedPageSize, loadedPageSize, activeSort, serverPage?.filters]);
  const rectangle = gridCellRectangle(rows.map(row => row.id), visibleColumns, cellAnchor, cell);
  const selectedColumns = selectionMode === 'column' && columnSelection !== null ? [columnSelection] : selectionMode === 'rows' ? visibleColumns : rectangle.columns;
  const selectedRows = rows.filter(row => selected.has(row.id));
  const selectedRow = cell && allRows.find(row => row.id === cell.row);
  const related = useMemo(() => selectedRow ? relatedRecordChoices(statement, selectedRow, draft, props.schema, props.sessionId) : [], [statement, selectedRow, draft, props.schema, props.sessionId]);
  const relationshipReason = !statement.edit ? 'Relationships require a live result mapped directly to one table with its complete primary key.' : !props.onNavigateRelated ? 'Reconnect this result to browse its relationships.' : locked ? 'Finish the current operation or roll back the failed transaction before browsing.' : transaction.state !== 'idle' || transaction.gridPending ? 'Commit or roll back this transaction before browsing related rows.' : null;
  const availableRelated = relationshipReason ? related.map(choice => ({ ...choice, unavailable: relationshipReason })) : related;
  const inspectorRowIndex = selectedRow ? rows.findIndex(row => row.id === selectedRow.id) : -1;
  const inspectorReadOnly = props.disabled || busy ? 'This result is busy or disconnected.' : transaction.state === 'failed' ? 'Roll back the failed transaction before editing.' : selectedRow?.deleted ? 'This row is marked for deletion. Revert it to edit its values.' : !editable ? statement.readOnlyReason || 'This result cannot be safely edited.' : null;
  const selectedColumn = cell && editable?.columns[cell.column];
  const selectedValue = cell && selectedRow ? gridCellValue(draft, selectedRow, cell.column, statement.rows) : null;
  const selectedCount = allRows.filter(row => selected.has(row.id) && !row.deleted).length;
  const anyWritable = useMemo(() => editable?.columns.some(column => !column.generated), [editable]);
  const selectedWritable = !locked && !!editable && selectedRows.some(row => !row.deleted) && selectedColumns.some(column => editable.columns[column] && !editable.columns[column].generated);
  const selectedNullable = selectedWritable && selectedColumns.some(column => editable?.columns[column]?.nullable && !editable.columns[column].generated);
  const selectedPending = selectedRows.some(row => row.inserted || row.deleted || selectedColumns.some(column => !!draft.updated[row.sourceIndex!]?.[column]));
  const pasteState = useRef({ draft, cell, cellAnchor, selectionMode, statement, hiddenColumns });
  pasteState.current = { draft, cell, cellAnchor, selectionMode, statement, hiddenColumns };

  const session = useRef<GridSession>(null!);
  const scrollPosition = useRef({ scrollTop: restored?.scrollTop ?? 0, scrollLeft: restored?.scrollLeft ?? 0 });
  session.current = { statement, copyFormat, search, resultPage, pageSize, sort, hiddenColumns, selectionMode, cellAnchor, columnSelection, selected, cell, selectionAnchor: selectionAnchor.current, viewportKey, scrollTop: 0, scrollLeft: 0, error, inspectorOpen };
  useLayoutEffect(() => () => {
    props.sessions.set(props.sessionId, { ...session.current, ...scrollPosition.current });
  }, []);
  function measureViewport() {
    const element = viewport.current!;
    scrollPosition.current = { scrollTop: element.scrollTop, scrollLeft: element.scrollLeft };
    const rowBatch = rowHeight * 4;
    const next = { top: Math.floor(element.scrollTop / rowBatch) * rowBatch, left: Math.floor(element.scrollLeft / 64) * 64, width: element.clientWidth, height: element.clientHeight };
    setView(previous => previous.top === next.top && previous.left === next.left && previous.width === next.width && previous.height === next.height ? previous : next);
  }
  const initialViewport = useRef(true);
  useLayoutEffect(() => {
    if (viewport.current) {
      viewport.current.scrollTop = initialViewport.current && restored?.viewportKey === viewportKey ? restored.scrollTop : 0;
      if (initialViewport.current && restored) viewport.current.scrollLeft = restored.scrollLeft;
      measureViewport();
    }
    initialViewport.current = false;
  }, [viewportKey]);

  useLayoutEffect(() => {
    const element = viewport.current!;
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      measureViewport();
    };
    const schedule = () => { if (frame === null) frame = requestAnimationFrame(measure); };
    const handleScroll = () => {
      scrollPosition.current = { scrollTop: element.scrollTop, scrollLeft: element.scrollLeft };
      schedule();
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    element.addEventListener('scroll', handleScroll, { passive: true });
    measure();
    return () => { observer.disconnect(); element.removeEventListener('scroll', handleScroll); if (frame !== null) cancelAnimationFrame(frame); };
  }, [rowHeight]);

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
    setSelected(new Set());
    setColumnSelection(null);
    setCellAnchor(null);
    setSelectionMode('cells');
    selectionAnchor.current = null;
  }, [statement]);

  useEffect(() => {
    if (!cell || rows.some(row => row.id === cell.row)) return;
    setCell(null);
    setEditor(null);
    setColumnSelection(null);
    setSelected(new Set());
  }, [cell, rows]);

  useEffect(() => {
    const stop = () => { dragging.current = false; };
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
    return () => { window.removeEventListener('mouseup', stop); window.removeEventListener('blur', stop); if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current); };
  }, []);

  function history(): GridHistory | null {
    if (!editable) return null;
    let histories = draftHistories.get(props.drafts);
    if (!histories) { histories = new Map(); draftHistories.set(props.drafts, histories); }
    let value = histories.get(editable.token);
    if (!value) { value = { undo: [], redo: [] }; histories.set(editable.token, value); }
    return value;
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
    refresh(value => value + 1);
  }

  function undoRedo(redo: boolean) {
    if (locked || !editable) return;
    const edits = history()!;
    const next = (redo ? edits.redo : edits.undo).pop();
    if (!next) return;
    (redo ? edits.undo : edits.redo).push(props.drafts.get(editable.token) ?? emptyGridDraft());
    changeDraft(next, false);
  }

  function selectedText(): string {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return active.value.slice(active.selectionStart ?? 0, active.selectionEnd ?? active.value.length);
    const values = selectedRows.map(row => selectedColumns.map(column => gridValueText(gridCellValue(draft, row, column, statement.rows))));
    if (values.length === 1 && values[0].length === 1) return values[0][0];
    return copyFormat === 'csv' ? values.map(row => row.map(value => `"${value.replace(/"/g, '""')}"`).join(',')).join('\r\n') : gridClipboardText(values);
  }

  function copyText(text: string) {
    void Promise.resolve(props.onCopyText ? props.onCopyText(text) : navigator.clipboard.writeText(text)).catch(failure => setError(failure instanceof Error ? failure.message : String(failure)));
  }

  function copySelection() { copyText(selectedText()); }

  function pasteText(text: string) {
    if (locked || !editable || !cell || !selectedRow || selectedRow.deleted) return;
    try {
      const matrix = parseGridImport(text, '\t');
      const startingRow = selectionMode === 'cells' ? rectangle.rows[0] ?? cell.row : cell.row;
      const startingColumn = selectionMode === 'cells' ? rectangle.columns[0] ?? cell.column : cell.column;
      const index = rows.findIndex(row => row.id === startingRow);
      const mapping = matrix[0].map((_, offset) => visibleColumns[visibleColumns.indexOf(startingColumn) + offset] ?? -1);
      if (matrix.length === 1 && matrix[0].length === 1 && mapping[0] >= 0 && !editable.columns[mapping[0]].generated) {
        const value = { kind: 'value' as const, value: matrix[0][0].text };
        const failure = validateGridValue(editable.columns[mapping[0]], value);
        if (failure) { setError(failure); return; }
        changeDraft(setGridCell(draft, rows[index], mapping[0], value, statement.rows));
      } else {
        setImportPreview({ text, delimiter: '\t', mapping: mapping.map(column => editable.columns[column]?.generated ? -1 : column), targetRows: rows.slice(index).map(row => row.id) });
      }
      setError(''); setEditor(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  async function importRows(file: File) {
    if (locked || !editable) return;
    if (file.size > gridImportByteLimit) { setError('Import is limited to 32 MiB. Use PostgreSQL restore for larger files.'); return; }
    const owner = statement;
    try {
      const text = await file.text();
      if (!container.current?.isConnected || pasteState.current.statement !== owner) return;
      const delimiter = /\.tsv$/i.test(file.name) ? '\t' : ',';
      const source = parseGridImport(text, delimiter);
      const mapping = source[0].map(cell => editable.columns.findIndex(column => !column.generated && column.name === cell.text));
      setImportPreview({ text, delimiter, mapping, targetRows: [], fileName: file.name });
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  function applyImport(values: { column: number; value: GridValue }[][], append: boolean) {
    if (!editable || !importPreview || locked) return 'Finish the current operation before importing.';
    const targets = importPreview.targetRows.map(id => allRows.find(row => row.id === id));
    if (!append && values.some((_, index) => !targets[index] || targets[index]!.deleted)) return 'The destination rows changed or include a deleted row. Choose another selection.';
    let next = draft;
    if (append) {
      const inserted = values.map((values, index) => {
        const cells: GridValue[] = Array.from({ length: statement.columns.length }, () => ({ kind: 'default' }));
        for (const { column, value } of values) cells[column] = value;
        return { id: `new-${draft.nextId + index}`, cells };
      });
      next = { ...draft, nextId: draft.nextId + values.length, inserted: [...draft.inserted, ...inserted] };
    }
    else for (const [index, cells] of values.entries()) {
      let row = targets[index];
      for (const { column, value } of cells) {
        if (row!.inserted) row = { ...row!, inserted: next.inserted.find(item => item.id === row!.id)! };
        next = setGridCell(next, row!, column, value, statement.rows);
      }
    }
    if (gridDraftCount(next) > 5000) return 'A submission supports at most 5,000 changed rows. Submit or revert existing edits, or split the import. No rows were imported.';
    changeDraft(next); setImportPreview(null); setEditor(null); setError('');
    if (append) setResultPage(Math.floor((allRows.length + values.length - 1) / loadedPageSize));
    return null;
  }

  async function pasteSelection() {
    const input = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null;
    if (input?.readOnly) return;
    const selection = input ? { start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length, value: input.value } : null;
    try {
      const text = await (props.onReadText ? props.onReadText() : navigator.clipboard.readText());
      if (input && selection) {
        if (!input.isConnected || document.activeElement !== input || input.value !== selection.value || input.selectionStart !== selection.start || input.selectionEnd !== selection.end) return;
        const pasted = input instanceof HTMLTextAreaElement && input.closest('[role="dialog"]') ? text : text.replace(/[\r\n]/g, '');
        const value = selection.value.slice(0, selection.start) + pasted + selection.value.slice(selection.end);
        if (input.closest('[role="dialog"]')) {
          const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (input === searchInput.current) { resetSelection(); setSearch(value); setResultPage(0); }
        else changeCell({ kind: 'value', value });
        requestAnimationFrame(() => { if (input.isConnected && document.activeElement === input) input.setSelectionRange(selection.start + pasted.length, selection.start + pasted.length); });
      } else {
        const latest = pasteState.current;
        if (!container.current?.isConnected || latest.statement !== statement || latest.hiddenColumns !== hiddenColumns || latest.cellAnchor !== cellAnchor || latest.selectionMode !== selectionMode || latest.cell?.row !== cell?.row || latest.cell?.column !== cell?.column || (latest.draft !== draft && (gridDraftCount(latest.draft) || gridDraftCount(draft)))) return;
        pasteText(text);
      }
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  function cloneRows() {
    if (locked || !editable) return;
    let next = draft;
    const targets = allRows.filter(row => selected.has(row.id) && !row.deleted);
    for (const row of targets) {
      next = addGridRow(next, statement.columns.length);
      const inserted = next.inserted.at(-1)!;
      const values = editable.columns.map((column, index) => column.generated || (column.primaryKey && column.hasDefault) ? { kind: 'default' as const } : gridCellValue(draft, row, index, statement.rows));
      next = { ...next, inserted: next.inserted.map(item => item.id === inserted.id ? { ...item, cells: values } : item) };
    }
    if (!targets.length) return;
    changeDraft(next);
    setSelectionMode('rows'); setCellAnchor(null); setColumnSelection(null);
    setSelected(new Set(next.inserted.slice(-targets.length).map(row => row.id)));
    setResultPage(Math.floor((filtered.length + targets.length - 1) / loadedPageSize));
    const inserted = next.inserted.at(-1)!;
    const address = { row: inserted.id, column: visibleColumns.find(index => !editable.columns[index].generated) ?? visibleColumns[0] };
    setCell(address); focusAddress(address, false);
  }

  function resultForRows(displayed = allRows.filter(row => !row.deleted)): StatementResult {
    return { ...statement, rows: displayed.map(row => statement.columns.map((_, index) => {
      if (!row.inserted && !draft.updated[row.sourceIndex!]?.[index]) return statement.rows[row.sourceIndex!][index];
      const value = gridCellValue(draft, row, index, statement.rows);
      return value.kind === 'null' ? null : gridValueText(value);
    })) };
  }

  function openExport() {
    if (props.onExport) setExportDialog(true);
    else void Promise.resolve(props.onExportCsv?.(toCsv(resultForRows()))).catch(failure => setError(failure instanceof Error ? failure.message : String(failure)));
  }

  useEffect(() => {
    const listener = (event: Event) => {
      if (!(event instanceof CustomEvent) || !container.current?.contains(document.activeElement)) return;
      const detail = event.detail as { command: string; handled?: boolean };
      if (!detail || typeof detail.command !== 'string') return;
      const active = document.activeElement;
      if (active?.closest('[role="dialog"], .record-inspector')) {
        detail.handled = true;
        if (detail.command === 'edit.copy') copySelection();
        else if (detail.command === 'edit.paste') void pasteSelection();
        else if (detail.command === 'edit.selectAll' && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) active.select();
        else if (detail.command === 'edit.undo' || detail.command === 'edit.redo') document.execCommand(detail.command.slice(5));
        return;
      }
      switch (detail.command) {
        case 'addRow': addRow(); break;
        case 'submit': if (pending && !locked) void action('submit'); break;
        case 'edit.copy': copySelection(); break;
        case 'edit.paste': void pasteSelection(); break;
        case 'edit.selectAll': if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.select(); else selectAllCells(); break;
        case 'edit.find': searchInput.current?.focus(); searchInput.current?.select(); break;
        case 'edit.undo': if (active instanceof HTMLTextAreaElement) break; else if (active === searchInput.current) document.execCommand('undo'); else undoRedo(false); break;
        case 'edit.redo': if (active instanceof HTMLTextAreaElement) break; else if (active === searchInput.current) document.execCommand('redo'); else undoRedo(true); break;
        default: return;
      }
      detail.handled = true;
    };
    window.addEventListener('birdsql-grid-command', listener);
    return () => window.removeEventListener('birdsql-grid-command', listener);
  });

  function focusAddress(address: CellAddress, immediate = true) {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    const focus = () => {
      const element = viewport.current;
      const row = rows.findIndex(row => row.id === address.row);
      const column = visibleColumns.indexOf(address.column);
      if (element && row >= 0 && column >= 0) {
        const top = row * rowHeight;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (top + rowHeight * 2 > element.scrollTop + element.clientHeight) element.scrollTop = top + rowHeight * 2 - element.clientHeight;
        if (columnOffsets[column] < element.scrollLeft) element.scrollLeft = columnOffsets[column];
        else if (columnOffsets[column + 1] + 40 > element.scrollLeft + element.clientWidth) element.scrollLeft = columnOffsets[column + 1] + 40 - element.clientWidth;
      }
      internalFocus.current = true;
      cells.current.get(`${address.row}:${address.column}`)?.focus({ preventScroll: true });
      internalFocus.current = false;
    };
    if (immediate && cells.current.has(`${address.row}:${address.column}`)) focus();
    else focusFrame.current = requestAnimationFrame(() => { focusFrame.current = null; focus(); });
  }

  function selectCells(address: CellAddress, extend = false, focus = true) {
    const anchor = extend && selectionMode === 'cells' && cellAnchor ? cellAnchor : extend && cell ? cell : address;
    const next = gridCellRectangle(rows.map(row => row.id), visibleColumns, anchor, address);
    setSelectionMode('cells');
    setColumnSelection(null);
    setCellAnchor(anchor);
    setCell(address);
    setSelected(new Set(next.rows));
    if (focus) focusAddress(address);
  }

  function focusCell(address: CellAddress) { selectCells(address); }

  function selectAllCells() {
    if (!rows.length || !visibleColumns.length) return;
    const anchor = { row: rows[0].id, column: visibleColumns[0] };
    const lead = { row: rows.at(-1)!.id, column: visibleColumns.at(-1)! };
    setSelectionMode('cells'); setColumnSelection(null); setCellAnchor(anchor); setCell(lead);
    setSelected(new Set(rows.map(row => row.id)));
    focusAddress(lead);
  }

  function isCellSelected(address: CellAddress) {
    return selected.has(address.row) && selectedColumns.includes(address.column);
  }

  function selectRow(event: MouseEvent, row: GridDisplayRow) {
    setSelectionMode('rows');
    setCellAnchor(null);
    setColumnSelection(null);
    const extend = event.metaKey || event.ctrlKey;
    const anchorIndex = filtered.findIndex(item => item.id === selectionAnchor.current);
    const index = filtered.findIndex(item => item.id === row.id);
    const next = extend && selectionMode === 'rows' ? new Set(selected) : new Set<string>();
    if (event.shiftKey && anchorIndex >= 0) {
      for (const item of filtered.slice(Math.min(anchorIndex, index), Math.max(anchorIndex, index) + 1)) next.add(item.id);
    } else if (next.has(row.id)) next.delete(row.id);
    else next.add(row.id);
    setSelected(next);
    if (!event.shiftKey || anchorIndex < 0) selectionAnchor.current = row.id;
    const focusedRow = next.has(row.id) ? row.id : rows.find(item => next.has(item.id))?.id;
    if (focusedRow) {
      const address = { row: focusedRow, column: visibleColumns[0] };
      setCell(address); focusAddress(address);
    } else setCell(null);

  }

  function startEdit(row: GridDisplayRow, column: number, expanded = false) {
    setColumnSelection(null);
    if (props.disabled || busy) return;
    if (locked || row.deleted || !editable?.columns[column] || editable.columns[column].generated) { setViewedValue(gridValueText(gridCellValue(draft, row, column, statement.rows))); return; }
    selectCells({ row: row.id, column }, false, false);
    const next = { row: row.id, column, initial: gridCellValue(draft, row, column, statement.rows) };
    if (expanded || !['text', 'enum'].includes(gridEditorKind(editable.columns[column]))) { setEditor(null); setDialogEditor(next); }
    else setEditor(next);
  }

  function changeCell(value: GridValue) {
    if (!selectedRow || !cell || locked || !selectedColumn || selectedColumn.generated || selectedRow.deleted) return;
    changeDraft(setGridCell(draft, selectedRow, cell.column, value, statement.rows));
  }

  function changeSelectedCells(value: GridValue) {
    if (locked || !editable) return;
    let next = draft;
    for (const row of selectedRows) for (const column of selectedColumns) {
      const metadata = editable.columns[column];
      if (row.deleted || !metadata || metadata.generated || (value.kind === 'null' && !metadata.nullable)) continue;
      next = setGridCell(next, row, column, value, statement.rows);
    }
    setEditor(null); changeDraft(next);
  }

  function revertSelection() {
    if (props.disabled || busy || !editable) return;
    let next = draft;
    for (const row of selectedRows) {
      if (row.deleted || row.inserted || selectionMode === 'rows') next = revertGridRows(next, new Set([row.id]));
      else for (const column of selectedColumns) {
        const value = originalGridValue(statement.rows[row.sourceIndex!][column]);
        next = setGridCell(next, row, column, value, statement.rows);
      }
    }
    setEditor(null); changeDraft(next);
  }

  function finishEditor(cancel = false) {
    if (!editor) return;
    const row = allRows.find(row => row.id === editor.row);
    if (cancel && row) changeDraft(setGridCell(draft, row, editor.column, editor.initial, statement.rows));
    if (!cancel && row && editable) {
      const failure = validateGridValue(editable.columns[editor.column], gridCellValue(draft, row, editor.column, statement.rows));
      if (failure) { setError(`${editable.columns[editor.column].name}: ${failure}`); return false; }
    }
    setEditor(null);
    setError('');
    focusCell(editor);
    return true;
  }

  function moveCell(horizontal: number, vertical: number, editing = false, extend = false, wrap = false) {
    if (!cell) return;
    let rowIndex = rows.findIndex(row => row.id === cell.row) + vertical;
    let columnIndex = visibleColumns.indexOf(cell.column) + horizontal;
    if (wrap && columnIndex >= visibleColumns.length) { columnIndex = 0; rowIndex += 1; }
    if (wrap && columnIndex < 0) { columnIndex = visibleColumns.length - 1; rowIndex -= 1; }
    columnIndex = Math.max(0, Math.min(visibleColumns.length - 1, columnIndex));
    rowIndex = Math.max(0, Math.min(rows.length - 1, rowIndex));
    const column = visibleColumns[columnIndex];
    const row = rows[rowIndex];
    setEditor(null);
    if (!row) return;
    if (editing && editable?.columns[column] && !editable.columns[column].generated && !row.deleted) startEdit(row, column);
    else selectCells({ row: row.id, column }, extend);
  }

  async function action(kind: 'submit' | 'commit' | 'rollback') {
    if (busy || props.disabled) return;
    if (kind !== 'rollback' && editable) {
      for (const row of allRows) {
        if (row.deleted) continue;
        for (const [index, column] of editable.columns.entries()) {
          if (column.generated || !row.inserted && !draft.updated[row.sourceIndex!]?.[index]) continue;
          const failure = validateGridValue(column, gridCellValue(draft, row, index, statement.rows));
          if (failure) { setError(`${column.name}: ${failure}`); return; }
        }
      }
    }
    setContext(null); setHeaderContext(null);
    setEditor(null);
    setBusy(true);
    setError('');
    try {
      const success = await (kind === 'submit' ? props.onSubmit(draft) : kind === 'commit' ? props.onCommit() : props.onRollback());
      if (success) {
        changeDraft(emptyGridDraft(), false);
        const edits = history();
        if (edits) { edits.undo = []; edits.redo = []; }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  }

  function addRow() {
    if (locked || !editable) return;
    const next = addGridRow(draft, statement.columns.length);
    const inserted = next.inserted.at(-1)!;
    changeDraft(next);
    setResultPage(Math.floor((filtered.length) / loadedPageSize));
    setSelectionMode('cells'); setColumnSelection(null);
    setSelected(new Set([inserted.id]));
    const column = visibleColumns.find(index => !editable.columns[index].generated) ?? -1;
    if (column >= 0) {
      setCellAnchor({ row: inserted.id, column });
      setCell({ row: inserted.id, column });
      setEditor({ row: inserted.id, column, initial: inserted.cells[column] });
    }
  }

  function deleteRows() {
    if (locked || !editable || !selectedCount) return;
    setEditor(null);
    changeDraft(deleteGridRows(draft, selected));
  }

  function openInspector() {
    if (editor && finishEditor() === false) return;
    if (!selectedRow && rows[0] && visibleColumns.length) selectCells({ row: rows[0].id, column: visibleColumns[0] }, false, false);
    setInspectorOpen(true);
  }

  function closeInspector() {
    setInspectorOpen(false);
    if (cell) focusAddress(cell, false);
  }

  function inspectRow(direction: number) {
    const row = rows[inspectorRowIndex + direction];
    if (row && visibleColumns.length) selectCells({ row: row.id, column: cell?.column ?? visibleColumns[0] }, false, false);
  }

  function editInspectedCell(column: number, opener: HTMLButtonElement) {
    if (!selectedRow || inspectorReadOnly || !editable?.columns[column] || editable.columns[column].generated) return;
    inspectorEditor.current = opener;
    setEditor(null);
    setDialogEditor({ row: selectedRow.id, column, initial: gridCellValue(draft, selectedRow, column, statement.rows) });
  }

  function closeCellDialog(address: CellAddress) {
    const returnTarget = inspectorEditor.current;
    inspectorEditor.current = null;
    setDialogEditor(null);
    if (returnTarget?.isConnected) requestAnimationFrame(() => returnTarget.focus());
    else focusAddress(address);
  }

  async function navigateRelated(choice: RelatedRecordChoice) {
    if (!props.onNavigateRelated || relationshipReason || choice.unavailable || !choice.request) return;
    const owner = statement;
    setEditor(null); setError(''); setBusy(true);
    try { await props.onNavigateRelated(choice.request); }
    catch (failure) { if (container.current?.isConnected && pasteState.current.statement === owner) setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { if (container.current?.isConnected && pasteState.current.statement === owner) setBusy(false); }
  }

  function keyDown(event: KeyboardEvent) {
    if (dialogEditor || filterDialog || exportDialog || importPreview) return;
    if (event.target === searchInput.current) return;
    if (viewedValue !== null) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setViewedValue(null); if (cell) focusAddress(cell); } return; }
    const primary = /Mac|iPhone|iPad/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
    const key = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    if (primary && event.altKey && !event.shiftKey && key === 'i') {
      event.preventDefault(); event.stopPropagation(); if (inspectorOpen) closeInspector(); else openInspector(); return;
    }
    if (primary && event.altKey && event.shiftKey && event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      if (!locked && (transaction.state !== 'idle' || pending || props.hasPendingDrafts)) void action('commit');
      return;
    }
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === 'Enter' && /Mac|iPhone|iPad/.test(navigator.platform)) {
      event.preventDefault(); event.stopPropagation(); addRow(); return;
    }
    if (primary && !event.altKey && !event.shiftKey && event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      if (pending && !locked) void action('submit');
      return;
    }
    if (primary && event.altKey && key === 'z') {
      event.preventDefault(); event.stopPropagation(); revertSelection(); return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'z' && event.target !== searchInput.current) {
      event.preventDefault(); event.stopPropagation(); undoRedo(event.shiftKey); return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault(); event.stopPropagation(); searchInput.current?.focus(); searchInput.current?.select(); return;
    }
    if (primary && event.altKey && (key === 'n' || key === 'd')) {
      event.preventDefault(); event.stopPropagation();
      if (key === 'n') changeSelectedCells({ kind: 'null' });
      if (key === 'd') changeSelectedCells({ kind: 'default' });
      return;
    }
    if (!editor && !(event.target instanceof HTMLInputElement) && primary && !event.altKey && !event.shiftKey && ['n', 'd'].includes(key)) {
      event.preventDefault(); event.stopPropagation(); if (key === 'n') addRow(); else cloneRows(); return;
    }
    if (!editor && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && cell) {
      const element = cells.current.get(`${cell.row}:${cell.column}`);
      if (element) { event.preventDefault(); event.stopPropagation(); const rect = element.getBoundingClientRect(); setContext({ x: rect.left, y: rect.bottom }); }
      return;
    }
    if (editor) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishEditor(true); }
      if (event.target instanceof HTMLSelectElement && event.key === 'Enter') return;
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); finishEditor(); }
      if (event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); if (finishEditor()) moveCell(event.shiftKey ? -1 : 1, 0, true, false, true); }
      return;
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement || event.target instanceof HTMLSelectElement) return;
    if (event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'Tab' || (!event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)))) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault(); event.stopPropagation(); selectAllCells();
    } else if (event.key === 'Tab') {
      event.preventDefault(); event.stopPropagation(); moveCell(event.shiftKey ? -1 : 1, 0, false, false, true);
    } else if (event.key === 'Home' || event.key === 'End') {
      if (!cell) return;
      event.preventDefault(); event.stopPropagation();
      const column = event.key === 'Home' ? visibleColumns[0] : visibleColumns.at(-1)!;
      const row = (event.ctrlKey || event.metaKey) ? (event.key === 'Home' ? rows[0] : rows.at(-1))?.id : cell.row;
      if (row) selectCells({ row, column }, event.shiftKey);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault(); event.stopPropagation();
      moveCell(0, Math.max(1, Math.floor((viewport.current?.clientHeight ?? rowHeight * 10) / rowHeight) - 1) * (event.key === 'PageUp' ? -1 : 1), false, event.shiftKey);
    } else if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); if (cell) selectCells(cell);
    } else if (event.key === 'F2' || event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      if (cell && selectedRow) startEdit(selectedRow, cell.column);
    } else if (event.shiftKey && !event.altKey && !primary && event.code === 'Space' && cell) {
      event.preventDefault(); event.stopPropagation();
      setSelectionMode('rows'); setColumnSelection(null); setCellAnchor(null);
      selectionAnchor.current = cell.row;
    } else if (event.altKey && !primary && !event.shiftKey && event.key === 'ArrowUp' && cell) {
      event.preventDefault(); event.stopPropagation();
      setSelectionMode('column'); setColumnSelection(cell.column); setCellAnchor(null);
      setSelected(new Set(rows.map(row => row.id)));
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault(); event.stopPropagation();
      moveCell(event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0, event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0, false, event.shiftKey);
    } else if (primary && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault(); event.stopPropagation(); deleteRows();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault(); event.stopPropagation();
    }
  }

  const relatedEntries: MenuEntry[] = availableRelated.length ? (['referenced', 'referencing'] as const).flatMap(direction => {
    const choices = availableRelated.filter(choice => choice.direction === direction);
    return choices.length ? [{ id: `related.${direction}`, label: direction === 'referenced' ? 'Referenced Rows' : 'Referencing Rows', children: choices.map(choice => ({ id: `related.open.${choice.id}`, label: `${choice.label} (${choice.detail})`, disabled: !!choice.unavailable })) }] : [];
  }) : [{ id: 'related.unavailable', label: !selectedRow ? 'Select a row to browse relationships' : relationshipReason ?? 'No relationships in the loaded schema', disabled: true }];
  const contextEntries: MenuEntry[] = [
    { id: 'cell.edit', label: editable && selectedColumn && !selectedColumn.generated && !selectedRow?.deleted && !locked ? 'Edit' : 'View', shortcut: '↵', keybinding: 'Enter F2 Alt+Enter', disabled: props.disabled || busy || !selectedRow },
    { id: 'cell.expandedEdit', label: 'Edit in Dialog…', disabled: !selectedWritable || !cell },
    { id: 'row.inspect', label: 'Inspect Row', shortcut: '⌥⌘I', keybinding: 'Alt+Meta+I Control+Alt+I', icon: <Columns3 size={14} />, disabled: !selectedRow },
    { id: 'row.related', label: 'Related Records', icon: <Link2 size={14} />, children: relatedEntries },
    { id: 'edit-separator', label: '', separator: true },
    { id: 'cell.revert', label: 'Revert Selected', shortcut: '⌥⌘Z', keybinding: 'Alt+Meta+Z', icon: <Undo2 size={14} />, disabled: props.disabled || busy || !selectedPending },
    { id: 'value-separator', label: '', separator: true },
    { id: 'cell.default', label: 'Set DEFAULT', shortcut: '⌥⌘D', keybinding: 'Alt+Meta+D', disabled: !selectedWritable },
    { id: 'cell.clear', label: 'Clear Field', disabled: !selectedWritable },
    { id: 'cell.null', label: 'Set NULL', shortcut: '⌥⌘N', keybinding: 'Alt+Meta+N', disabled: !selectedNullable },
    { id: 'copy-separator', label: '', separator: true },
    { id: 'cell.copy', label: copyFormat === 'csv' && (selectedRows.length > 1 || selectedColumns.length > 1) ? 'Copy Using Data Extractor (CSV)' : 'Copy', shortcut: '⌘C', keybinding: 'Meta+C', icon: <Copy size={14} /> },
    { id: 'copy-format', label: 'Change Data Extractor', children: [{ id: 'extractor.tsv', label: 'TSV', checked: copyFormat === 'tsv' }, { id: 'extractor.csv', label: 'CSV', checked: copyFormat === 'csv' }] },
    { id: 'cell.paste', label: 'Paste', shortcut: '⌘V', keybinding: 'Meta+V', disabled: locked || !selectedRow || selectedRow.deleted || !selectedColumn || selectedColumn.generated },
    { id: 'row-separator', label: '', separator: true },
    { id: 'row.add', label: 'Add Row', shortcut: '⌘N', keybinding: 'Meta+N Control+Enter', icon: <Plus size={14} />, disabled: locked || !editable },
    { id: 'row.delete', label: 'Delete Selected Rows', shortcut: '⌘⌫', keybinding: 'Meta+Backspace', disabled: locked || !editable || !selectedCount },
    { id: 'row.clone', label: 'Clone Row', shortcut: '⌘D', keybinding: 'Meta+D', icon: <Copy size={14} />, disabled: locked || !editable || !selectedCount },
    { id: 'export-separator', label: '', separator: true },
    { id: 'cell.import', label: 'Import CSV / TSV…', icon: <FileUp size={14} />, disabled: locked || !editable },
    { id: 'cell.export', label: 'Export Data…', icon: <FileDown size={14} />, disabled: !props.onExportCsv && !props.onExport },
  ];
  function contextAction(id: string) {
    if (id === 'cell.edit' && selectedRow && cell) startEdit(selectedRow, cell.column);
    else if (id === 'cell.expandedEdit' && selectedRow && cell) startEdit(selectedRow, cell.column, true);
    else if (id === 'row.inspect') openInspector();
    else if (id.startsWith('related.open.')) { const choice = availableRelated.find(choice => `related.open.${choice.id}` === id); if (choice) void navigateRelated(choice); }
    else if (id === 'cell.revert') revertSelection();
    else if (id === 'cell.default') changeSelectedCells({ kind: 'default' });
    else if (id === 'cell.clear') changeSelectedCells({ kind: 'value', value: '' });
    else if (id === 'cell.null') changeSelectedCells({ kind: 'null' });
    else if (id === 'cell.copy') copySelection();
    else if (id === 'cell.paste') void pasteSelection();
    else if (id === 'extractor.tsv' || id === 'extractor.csv') setCopyFormat(id === 'extractor.csv' ? 'csv' : 'tsv');
    else if (id === 'row.add') addRow();
    else if (id === 'row.delete') deleteRows();
    else if (id === 'row.clone') cloneRows();
    else if (id === 'cell.import') importFile.current?.click();
    else if (id === 'cell.export') openExport();
  }

  function resetSelection() {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    setCell(null); setCellAnchor(null); setSelected(new Set()); setColumnSelection(null); setSelectionMode('cells'); setEditor(null); selectionAnchor.current = null;
  }

  async function loadServerPage(request: GridPageRequest) {
    if (!props.onPageRequest || serverBlocked) return;
    setBusy(true); setError(''); setEditor(null);
    try {
      await props.onPageRequest({ ...request, filters: request.filters ?? serverPage?.filters ?? [] });
      setCell(null); setSelected(new Set()); setColumnSelection(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }

  function applySort(column: number, direction: GridSort['direction'] | null, additive = false) {
    const next = changeGridSort(activeSort, column, direction, additive);
    if (serverPage) {
      void loadServerPage({ offset: 0, limit: serverPage.limit, sort: next.map(item => ({ column: item.column, direction: item.direction === 'ascending' ? 'asc' : 'desc' })) });
    } else { resetSelection(); setSort(next); setResultPage(0); }
  }

  function goToPage(pageIndex: number) {
    if (serverPage) void loadServerPage({ offset: pageIndex * serverPage.limit, limit: serverPage.limit, sort: serverPage.sort });
    else { resetSelection(); setResultPage(pageIndex); }
  }

  function showColumns(next: Set<number>) {
    if (next.size >= statement.columns.length) return;
    setHiddenColumns(next);
    setEditor(null);
    if (cell) {
      const address = { ...cell, column: next.has(cell.column) ? statement.columns.findIndex((_, index) => !next.has(index)) : cell.column };
      setCell(address); setCellAnchor(address); setSelected(new Set([cell.row]));
      setColumnSelection(null); setSelectionMode('cells');
    }
  }

  const columnEntries: MenuEntry[] = statement.columns.map((column, index) => ({ id: `column.toggle.${index}`, label: column.name, checked: !hiddenColumns.has(index), disabled: !hiddenColumns.has(index) && visibleColumns.length === 1 }));
  const headerEntries: MenuEntry[] = [
    { id: 'column.copyName', label: 'Copy Column Name' },
    { id: 'column.select', label: 'Select Column', disabled: !filtered.length },
    { id: 'column.filter', label: 'Database Row Filters…', disabled: !serverPage || serverBlocked },
    { id: 'columns-separator', label: '', separator: true },
    { id: 'column.hide', label: 'Hide Column', disabled: visibleColumns.length === 1 },
    { id: 'column.hideOthers', label: 'Hide Other Columns', disabled: visibleColumns.length === 1 },
    { id: 'column.showAll', label: 'Show All Columns', disabled: !hiddenColumns.size },
    { id: 'column.list', label: 'Columns List', children: columnEntries },
    { id: 'sort-separator', label: '', separator: true },
    { id: 'column.order', label: 'Order By', children: [{ id: 'column.ascending', label: 'Ascending', disabled: !!serverPage && serverBlocked }, { id: 'column.descending', label: 'Descending', disabled: !!serverPage && serverBlocked }] },
    { id: 'column.addOrder', label: 'Add To Order By', children: [{ id: 'column.addAscending', label: 'Add Ascending', disabled: !!serverPage && serverBlocked }, { id: 'column.addDescending', label: 'Add Descending', disabled: !!serverPage && serverBlocked }] },
    { id: 'clear-sort-separator', label: '', separator: true },
    { id: 'column.clearSort', label: 'Clear Sorting', disabled: !activeSort.length || (!!serverPage && serverBlocked) },
  ];

  function columnAction(id: string) {
    const column = headerContext?.column;
    if (id.startsWith('column.toggle.')) {
      const index = Number(id.slice('column.toggle.'.length));
      const next = new Set(hiddenColumns);
      if (next.has(index)) next.delete(index); else next.add(index);
      showColumns(next);
    } else if (id === 'column.filter') setFilterDialog(true);
    else if (id === 'column.showAll') showColumns(new Set());
    else if (id === 'column.clearSort') { if (serverPage) void loadServerPage({ offset: 0, limit: serverPage.limit, sort: [] }); else { resetSelection(); setSort([]); setResultPage(0); } }
    else if (column !== undefined) {
      if (id === 'column.copyName') copyText(statement.columns[column].name);
      else if (id === 'column.select') {
        setSelectionMode('column');
        setCellAnchor(null);
        setColumnSelection(column);
        setSelected(new Set(rows.map(row => row.id)));
        if (rows[0]) { const address = { row: rows[0].id, column }; setCell(address); focusAddress(address); }
      } else if (id === 'column.hide') showColumns(new Set([...hiddenColumns, column]));
      else if (id === 'column.hideOthers') showColumns(new Set(statement.columns.map((_, index) => index).filter(index => index !== column)));
      else if (id === 'column.ascending' || id === 'column.addAscending') applySort(column, 'ascending', id === 'column.addAscending');
      else if (id === 'column.descending' || id === 'column.addDescending') applySort(column, 'descending', id === 'column.addDescending');
    }
  }

  function changePageSize(value: string) {
    if (value === 'custom') { setCustomPageSize(String(serverPage?.limit ?? (pageSize === 'all' ? 100 : pageSize))); return; }
    if (serverPage) { void loadServerPage({ offset: 0, limit: Number(value), sort: serverPage.sort }); return; }
    resetSelection();
    setPageSize(value === 'all' ? 'all' : Number(value));
    setResultPage(0);
    setEditor(null);
  }

  return <div className="editable-results" data-pending-rows={pending > 0} data-transaction-state={transaction.state} style={{ '--grid-row-height': `${rowHeight}px` } as CSSProperties} ref={container} onKeyDown={keyDown} onPaste={event => { if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return; event.preventDefault(); pasteText(event.clipboardData.getData('text/plain')); }} onCopy={event => { if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return; event.preventDefault(); event.clipboardData.setData('text/plain', selectedText()); }}>
    <input ref={importFile} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" aria-label="Import data file" hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importRows(file); }} />
    <div className="grid-edit-toolbar" role="toolbar" aria-label="Result editing" data-has-work={transactionActive}>
      <div className="grid-action-group grid-row-actions" role="group" aria-label="Row changes">
      <button className="icon-button grid-add-action" aria-label="Add row" title="Add Row" disabled={locked || !editable} onClick={addRow}><Plus size={15} /><span className="grid-add-label">Add row</span></button>
      <button className="icon-button" aria-label="Delete selected rows" title="Delete Selected Rows" disabled={locked || !editable || !selectedCount} onClick={deleteRows}><Minus size={16} /></button>
      <button className="grid-action grid-revert-local" aria-label="Revert local changes" title="Revert changes that have not been submitted" disabled={busy || props.disabled || !pending} onClick={() => { setEditor(null); changeDraft(emptyGridDraft()); }}><Undo2 size={16} /></button>
      <button className="icon-button grid-revert-selected" aria-label="Revert selected rows" title="Revert Selected Rows" disabled={busy || props.disabled || !selectedPending} onClick={() => { setEditor(null); changeDraft(revertGridRows(draft, selected)); }}><Undo2 size={12} /></button>
      </div>
      <div className="grid-action-group grid-transaction-group" role="group" aria-label="Transaction">
      <GridTransactionStatus transaction={transaction} pending={pending} elsewhere={elsewhere} />
      <button className="grid-action grid-labeled-action grid-submit-action" aria-label="Submit changes" title="Submit this result’s edits to PostgreSQL, leaving the transaction open (⌘Enter)" disabled={locked || !pending} onClick={() => void action('submit')}><ArrowUpToLine size={16} /><span className="grid-action-label">Submit</span></button>
      <button className="grid-action grid-labeled-action grid-commit-action" aria-label="Commit transaction" title="Submit edits from every result in this session and commit" disabled={locked || !transactionActive} onClick={() => void action('commit')}><Check size={16} /><span className="grid-action-label">Commit</span></button>
      <button className="grid-action grid-labeled-action grid-rollback-action" aria-label="Rollback transaction" title="Discard local edits and roll back this session’s transaction" disabled={busy || props.disabled || !transactionActive} onClick={() => void action('rollback')}><Undo2 size={16} /><span className="grid-action-label">Roll back</span></button>
      </div>
      <div className="grid-action-group grid-data-tools" role="group" aria-label="Data tools"><button className="icon-button" aria-label="Record inspector" aria-pressed={inspectorOpen} title="Inspect the selected record (⌥⌘I)" disabled={!rows.length} onClick={() => inspectorOpen ? closeInspector() : openInspector()}><Columns3 size={14} /></button><ActionMenu label="Related records" icon={<Link2 size={14} />} entries={relatedEntries} onAction={contextAction} /><button className="icon-button" aria-label="Database row filters" title={serverPage ? 'Filter all matching rows on PostgreSQL' : 'Database filters require a supported server result'} disabled={!serverPage || serverBlocked} onClick={() => setFilterDialog(true)}><Filter size={14} /></button><button className="icon-button" aria-label="Import data" title="Import CSV / TSV into local row drafts" disabled={locked || !editable} onClick={() => importFile.current?.click()}><FileUp size={14} /></button><button className="icon-button" aria-label="Export data" title="Export selected, loaded or all matching rows" disabled={!props.onExport && !props.onExportCsv} onClick={openExport}><FileDown size={14} /></button></div><div className="result-filter-row grid-toolbar-filter"><label className="result-search"><Search size={13} /><input ref={searchInput} aria-label="Filter result rows" placeholder={serverPage ? 'Filter loaded page…' : 'Filter results…'} title="Text filtering applies only to the rows currently loaded." value={search} onChange={event => { resetSelection(); setSearch(event.target.value); setResultPage(0); }} /></label><ActionMenu label="Result columns" entries={[{ id: 'column.showAll', label: 'Show All Columns', disabled: !hiddenColumns.size }, ...columnEntries]} onAction={columnAction} /></div>
    </div>
    {!!serverPage?.filters?.length && <div className="grid-browse-status">{serverPage.filters.length} database condition{serverPage.filters.length === 1 ? '' : 's'} applied · {serverPage.totalRows.toLocaleString()} matching rows <button disabled={serverBlocked} onClick={() => setFilterDialog(true)}>Edit filters</button><button disabled={serverBlocked} onClick={() => void loadServerPage({ offset: 0, limit: serverPage.limit, sort: serverPage.sort, filters: [] })}>Clear filters</button></div>}
    {!editable && <div className="grid-readonly"><LockKeyhole size={12} /><span>{statement.readOnlyReason || 'This result cannot be edited safely. Select columns from one table with its complete primary key.'}</span></div>}
    {transaction.state === 'failed' && <div className="grid-edit-error" role="alert">The transaction failed. Roll back before submitting further changes.</div>}
    {error && <div className="grid-edit-error" role="alert">{error}</div>}
    {!serverPage && <div className="grid-browse-status">Loaded results only · {statement.pagingUnavailableReason || 'This result cannot be safely reloaded or paged on the server. Execute the console again to retrieve current data.'}</div>}
    <div className="grid-record-workspace"><div className="result-grid editable-grid" ref={viewport}><div style={{ minHeight: (rows.length + 1) * rowHeight }}><table role="grid" aria-label="Query result" aria-readonly={!editable} aria-multiselectable="true" aria-rowcount={rows.length + 1} aria-colcount={visibleColumns.length + 1} style={{ tableLayout: 'fixed', width: 40 + columnOffsets.at(-1)! }}><colgroup><col style={{ width: 40 }} />{visibleColumns.map((index, position) => <col key={index} style={{ width: columnSizes[position] }} />)}</colgroup><thead><tr><th className="row-number" scope="col">#</th>{visibleColumns.map(index => { const column = statement.columns[index]; const ordering = activeSort.find(item => item.column === index); return <th scope="col" key={index} aria-sort={ordering?.direction ?? 'none'} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); event.currentTarget.querySelector('button')?.focus(); setHeaderContext({ x: event.clientX, y: event.clientY, column: index }); }}><button className="grid-column-header" aria-label={`Sort by ${column.name}`} disabled={!!serverPage && serverBlocked} title={serverPage ? 'Sort all rows on the database server. Shift-click adds a sort column.' : 'Sort loaded rows only. Shift-click adds a sort column. Right-click for column actions.'} onClick={event => applySort(index, ordering?.direction === 'ascending' ? 'descending' : ordering?.direction === 'descending' ? null : 'ascending', event.shiftKey)} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); setHeaderContext({ x: rect.left, y: rect.bottom, column: index }); } }}>{statement.edit?.columns[index]?.primaryKey ? <PrimaryKeyIcon className="grid-column-kind" size={14} /> : <ColumnIcon className="grid-column-kind" size={14} />}{column.name}{ordering && <>{ordering.direction === 'ascending' ? <ArrowUp size={11} /> : <ArrowDown size={11} />}{activeSort.length > 1 && <small>{activeSort.indexOf(ordering) + 1}</small>}</>}{statement.edit?.columns[index]?.generated && <LockKeyhole size={10} aria-label="Read-only column" />}</button></th>; })}</tr></thead><tbody>{rowSlots.map(slot => {
      if (slot.gap) return <tr key={`gap-${slot.index}`} aria-hidden="true"><td className="grid-viewport-gap" colSpan={visibleColumns.length + 1} style={{ height: slot.size, border: 0 }} /></tr>;
      const rowIndex = slot.index;
      const row = rows[rowIndex];
      return <tr key={row.id} aria-rowindex={rowIndex + 2} className={[selectionMode === 'rows' && selected.has(row.id) ? 'grid-row-selected' : '', row.deleted ? 'grid-row-deleted' : '', row.inserted ? 'grid-row-added' : ''].join(' ')} aria-selected={selected.has(row.id)}>
      <td className="row-number"><button aria-label={`Select row ${row.sourceIndex === null ? 'new ' + row.id.slice(4) : (serverPage?.offset ?? 0) + row.sourceIndex + 1}`} aria-pressed={selected.has(row.id)} onClick={event => selectRow(event, row)}>{row.inserted ? '+' : (serverPage?.offset ?? 0) + row.sourceIndex! + 1}</button></td>
      {columnSlots.map(slot => {
        if (slot.gap) return <td key={`gap-${slot.index}`} className="grid-viewport-gap" colSpan={slot.count} aria-hidden="true" />;
        const columnIndex = visibleColumns[slot.index];
        const column = statement.columns[columnIndex];
        const value = gridCellValue(draft, row, columnIndex, statement.rows);
        const editing = editor?.row === row.id && editor.column === columnIndex;
        const active = cell?.row === row.id && cell.column === columnIndex;
        const modified = row.inserted || !!draft.updated[row.sourceIndex!]?.[columnIndex];
        const writable = !locked && !row.deleted && !!editable?.columns[columnIndex] && !editable.columns[columnIndex].generated;
        return <td key={columnIndex} aria-colindex={slot.index + 2} ref={element => { const key = `${row.id}:${columnIndex}`; if (element) cells.current.set(key, element); else cells.current.delete(key); }} tabIndex={active || (!cell && rowIndex === 0 && columnIndex === visibleColumns[0]) ? 0 : -1} data-row-id={row.id} data-column-index={columnIndex} aria-label={editable ? `${column.name}, row ${row.sourceIndex === null ? 'new ' + row.id.slice(4) : (serverPage?.offset ?? 0) + row.sourceIndex + 1}` : undefined} aria-readonly={!writable} aria-selected={isCellSelected({ row: row.id, column: columnIndex })} className={[value.kind !== 'value' ? 'null-value' : '', value.kind === 'default' ? 'default-value' : '', modified ? 'grid-cell-modified' : '', active ? 'grid-cell-active' : '', isCellSelected({ row: row.id, column: columnIndex }) ? 'grid-cell-selected' : '', columnSelection === columnIndex ? 'grid-column-selected' : ''].join(' ')} title={gridValueText(value)} onFocus={() => { if (!internalFocus.current && !isCellSelected({ row: row.id, column: columnIndex })) selectCells({ row: row.id, column: columnIndex }, false, false); }} onMouseDown={event => { if (event.button !== 0 || editing) return; event.preventDefault(); dragging.current = true; dragMoved.current = false; selectCells({ row: row.id, column: columnIndex }, event.shiftKey); }} onMouseEnter={() => { if (!dragging.current || editing) return; dragMoved.current = true; selectCells({ row: row.id, column: columnIndex }, true); }} onClick={event => { if (!editing && !dragMoved.current) selectCells({ row: row.id, column: columnIndex }, event.shiftKey); dragMoved.current = false; }} onDoubleClick={() => startEdit(row, columnIndex)} onContextMenu={event => { if (editing) return; event.preventDefault(); event.stopPropagation(); const address = { row: row.id, column: columnIndex }; if (!isCellSelected(address)) { selectCells(address, false, false); focusAddress(address, true); } else if (selectionMode !== 'cells') { setCell(address); focusAddress(address, true); } else if (cell) focusAddress(cell, true); setContext({ x: event.clientX, y: event.clientY }); }}>
          {editing && editable?.columns[columnIndex]?.enumValues?.length ? <select className="grid-cell-input" aria-label={`Edit ${column.name}`} autoFocus value={value.kind === 'value' ? value.value : ''} onChange={event => { if (writable) changeDraft(setGridCell(draft, row, columnIndex, { kind: 'value', value: event.target.value }, statement.rows)); }} onDoubleClick={event => event.stopPropagation()} onBlur={event => { if (!(event.relatedTarget instanceof Element) || event.relatedTarget.closest('[role="menu"], [role="menubar"], .action-menu')) return; setEditor(previous => previous?.row === row.id && previous.column === columnIndex ? null : previous); }}>{(value.kind !== 'value' || !editable.columns[columnIndex].enumValues?.includes(value.value)) && <option value="">{value.kind === 'value' ? 'Choose a value' : gridValueText(value)}</option>}{editable.columns[columnIndex].enumValues?.map(option => <option key={option}>{option}</option>)}</select> : editing ? <input className="grid-cell-input" aria-label={`Edit ${column.name}`} autoFocus value={value.kind === 'value' ? value.value : ''} placeholder={value.kind === 'value' ? undefined : gridValueText(value)} onFocus={event => event.currentTarget.select()} onChange={event => changeCell({ kind: 'value', value: event.target.value })} onBlur={event => { if (event.relatedTarget instanceof Element && event.relatedTarget.closest('[role="menu"], [role="menubar"], .action-menu')) return; setEditor(previous => previous?.row === row.id && previous.column === columnIndex ? null : previous); }} /> : gridValueText(value)}
        </td>;
      })}
    </tr>; })}</tbody></table></div>{!rows.length && <div className="no-rows">{search ? 'No rows match this filter.' : statement.truncated && statement.rowCount > 0 ? 'No rows fit within the result display limit. Select fewer columns or smaller values.' : 'The query returned no rows.'}{editable && <button className="grid-empty-add" disabled={locked} onClick={addRow}>Add a row</button>}</div>}</div>
    {inspectorOpen && <RecordInspector statement={statement} row={selectedRow || null} draft={draft} rowNumber={selectedRow?.sourceIndex === null || selectedRow?.sourceIndex === undefined ? 0 : (serverPage?.offset ?? 0) + selectedRow.sourceIndex + 1} previous={inspectorRowIndex > 0} next={inspectorRowIndex >= 0 && inspectorRowIndex < rows.length - 1} readOnlyReason={inspectorReadOnly} related={availableRelated} relationshipReason={relationshipReason} partialCatalog={props.schema?.catalog?.complete === false} onMove={inspectRow} onEdit={editInspectedCell} onRelated={choice => void navigateRelated(choice)} onCopy={copyText} onClose={closeInspector} />}</div>
    {editable && anyWritable && cell && <div className="grid-cell-actions"><span>{cell ? statement.columns[cell.column]?.name : 'Select a cell'}{selectedValue && <small>{selectedValue.kind === 'value' ? ' · Value' : ` · ${gridValueText(selectedValue)}`}</small>}</span><button disabled={!selectedRow || selectedRow.deleted || locked || !selectedColumn || selectedColumn.generated || !selectedColumn.nullable} onMouseDown={event => event.preventDefault()} onClick={() => changeCell({ kind: 'null' })}>Set NULL</button><button disabled={!selectedRow || selectedRow.deleted || locked || !selectedColumn || selectedColumn.generated} onMouseDown={event => event.preventDefault()} onClick={() => changeCell({ kind: 'default' })}>Set DEFAULT</button>{editor && <><button aria-label="Accept cell edit" onMouseDown={event => event.preventDefault()} onClick={() => finishEditor()}><Check size={12} /></button><button aria-label="Cancel cell edit" onMouseDown={event => event.preventDefault()} onClick={() => finishEditor(true)}><X size={12} /></button></>}<small className="grid-key-hint">{editor && selectedColumn?.enumValues?.length ? 'Enter to choose · Tab or ✓ to accept · Esc to cancel' : 'Double-click or F2 to edit · Enter to accept · Esc to cancel'}</small></div>}
    <div className="pagination grid-server-pagination" role="toolbar" aria-label="Result pagination"><div className="grid-page-controls"><button className="icon-button" aria-label="First page" disabled={page === 0 || (!!serverPage && serverBlocked)} onClick={() => goToPage(0)}><ChevronsLeft size={15} /></button><button className="icon-button" aria-label="Previous page" disabled={page === 0 || (!!serverPage && serverBlocked)} onClick={() => goToPage(Math.max(0, page - 1))}><ChevronLeft size={15} /></button><label className="grid-page-size">Page size <select aria-label={serverPage ? 'Result page size' : 'Loaded result page size'} title={serverPage ? 'Fetch this many rows per page from PostgreSQL (maximum 5000).' : 'Display loaded rows per page without fetching more rows.'} disabled={!!serverPage && serverBlocked} value={serverPage?.limit ?? pageSize} onChange={event => changePageSize(event.target.value)}>{[10, 100, 500, 1000].map(size => <option key={size} value={size}>{size}</option>)}{(serverPage?.limit ?? pageSize) !== 'all' && ![10, 100, 500, 1000].includes(Number(serverPage?.limit ?? pageSize)) && <option value={serverPage?.limit ?? pageSize}>{serverPage?.limit ?? pageSize}</option>}{!serverPage && <option value="all">All loaded</option>}<option value="custom">Custom…</option></select></label><button className="icon-button" aria-label="Count rows" title={serverPage ? 'Recount all matching rows on PostgreSQL and refresh this page' : 'Counting all database rows requires a supported server result'} disabled={!serverPage || serverBlocked} onClick={() => { if (serverPage) void loadServerPage({ offset: serverPage.offset, limit: serverPage.limit, sort: serverPage.sort }); }}><Sigma size={14} /></button><button className="icon-button" aria-label="Next page" disabled={(serverPage ? !serverPage.hasNext : page >= pageCount - 1) || (!!serverPage && serverBlocked)} onClick={() => goToPage(page + 1)}><ChevronRight size={15} /></button><button className="icon-button" aria-label="Last page" disabled={page >= pageCount - 1 || (!!serverPage && serverBlocked)} onClick={() => goToPage(pageCount - 1)}><ChevronsRight size={15} /></button><span className="grid-toolbar-divider" /><button className="icon-button" aria-label="Reload result" title={serverPage ? 'Reload this result page from PostgreSQL' : 'This result cannot be reloaded safely; execute its console again'} disabled={!serverPage || serverBlocked} onClick={() => { if (serverPage) void loadServerPage({ offset: serverPage.offset, limit: serverPage.limit, sort: serverPage.sort }); }}><RefreshIcon size={16} className={busy && serverPage ? 'spin' : ''} /></button></div><div className="grid-result-status"><span className="grid-result-source">{editable ? `${editable.schema}.${editable.table}` : 'Read-only'}</span><span title={serverPage ? 'Sorting, paging and counting run on PostgreSQL. Text filtering only searches this loaded page.' : 'Filtering and sorting apply only to rows already loaded. Local edits retain their original sort positions until refreshed.'}>{serverPage ? `${serverPage.totalRows.toLocaleString()} rows · Server sorting/paging` : <>{sort.length > 0 && <span className="grid-local-sort">Sorted locally · </span>}{statement.truncated ? `Showing first ${statement.rows.length.toLocaleString()} of ${statement.rowCount.toLocaleString()} rows · Filter/sort loaded rows only` : `${statement.rowCount.toLocaleString()} row${statement.rowCount === 1 ? '' : 's'}`}</>}</span></div><span className="grid-page-range">{serverPage ? statement.rows.length ? `${serverPage.offset + 1}–${serverPage.offset + statement.rows.length} of ${serverPage.totalRows.toLocaleString()}` : `0 of ${serverPage.totalRows.toLocaleString()} rows` : filtered.length ? `${page * loadedPageSize + 1}–${Math.min((page + 1) * loadedPageSize, filtered.length)} of ${filtered.length.toLocaleString()}` : '0 rows'}{search ? serverPage ? ` · ${filtered.length} shown on this page` : ' matching rows' : ''}</span><span>{page + 1} / {pageCount}</span></div>
    {dialogEditor && editable && <GridCellDialog column={editable.columns[dialogEditor.column]} initial={dialogEditor.initial} onClose={() => closeCellDialog(dialogEditor)} onApply={value => { const row = allRows.find(row => row.id === dialogEditor.row); if (row && !locked) changeDraft(setGridCell(draft, row, dialogEditor.column, value, statement.rows)); setError(''); closeCellDialog(dialogEditor); }} />}
    {importPreview && editable && <GridImportDialog preview={importPreview} columns={editable.columns} onApply={applyImport} onClose={() => setImportPreview(null)} />}
    {filterDialog && serverPage && props.onPageRequest && <GridFilterDialog columns={statement.columns} filters={serverPage.filters ?? []} onClose={() => setFilterDialog(false)} onApply={filters => props.onPageRequest!({ offset: 0, limit: serverPage.limit, sort: serverPage.sort, filters })} />}
    {exportDialog && props.onExport && <GridExportDialog selected={resultForRows(allRows.filter(row => selected.has(row.id) && !row.deleted)).rows} loaded={resultForRows().rows} columns={statement.columns.map(column => column.name)} token={statement.exportToken ?? serverPage?.token} allUnavailable={locked || pending || props.hasPendingDrafts || transaction.state !== 'idle' || transaction.gridPending ? 'Finish pending edits and transactions first.' : !(statement.exportToken ?? serverPage?.token) ? statement.exportUnavailableReason || 'This result cannot be safely re-executed for a complete export.' : ''} pending={!!pending} progress={props.exportProgress} onExport={props.onExport} onCancel={props.onCancelExport} onBackground={props.onExportBackground ? () => { setExportDialog(false); props.onExportBackground?.(); } : undefined} onClose={() => setExportDialog(false)} />}
    {viewedValue !== null && <div className="modal-backdrop"><section className="confirm-dialog" role="dialog" aria-modal="true" aria-label="View cell value"><h2>{cell ? statement.columns[cell.column].name : 'Cell value'}</h2><textarea aria-label="Cell value" readOnly value={viewedValue} autoFocus rows={8} style={{ width: '100%', maxHeight: '50vh', resize: 'vertical' }} /><div className="dialog-actions"><button className="subtle-button" onClick={() => copyText(viewedValue)}>Copy</button><button className="primary-button" onClick={() => { setViewedValue(null); if (cell) focusAddress(cell); }}>Close</button></div></section></div>}
    {customPageSize !== null && <div className="modal-backdrop"><form className="confirm-dialog" role="dialog" aria-modal="true" aria-label="Custom page size" onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); setCustomPageSize(null); } }} onSubmit={event => { event.preventDefault(); const value = Number(customPageSize); if (!Number.isSafeInteger(value) || value < 1 || value > (serverPage ? 5000 : 1000000)) return; if (serverPage) void loadServerPage({ offset: 0, limit: value, sort: serverPage.sort }); else { resetSelection(); setPageSize(value); setResultPage(0); } setCustomPageSize(null); }}><h2>Custom Page Size</h2><label>Loaded rows per page<input aria-label="Rows per page" type="number" min={1} max={serverPage ? 5000 : 1000000} required value={customPageSize} autoFocus onChange={event => setCustomPageSize(event.target.value)} /></label><div className="dialog-actions"><button type="button" className="subtle-button" onClick={() => setCustomPageSize(null)}>Cancel</button><button type="submit" className="primary-button">Apply</button></div></form></div>}
    {headerContext && <ContextMenu x={headerContext.x} y={headerContext.y} label="Result column actions" entries={headerEntries} onClose={() => setHeaderContext(null)} onAction={columnAction} />}
    {context && <ContextMenu x={context.x} y={context.y} label="Result cell actions" entries={contextEntries} onClose={() => setContext(null)} onAction={contextAction} />}
  </div>;
}
