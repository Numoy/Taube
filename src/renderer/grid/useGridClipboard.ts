import {
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { StatementResult } from '../../shared/types';
import { toCsv } from './results';
import {
  gridDraftCount,
  setGridCell,
  type GridDisplayRow,
  type GridDraft,
  type GridValue,
} from './gridDrafts';
import { normalizeGridInput, validateGridValue } from './gridCellTypes';
import type { GridImportPreview } from './GridImportDialog';
import {
  gridImportByteLimit,
  gridImportRowLimit,
  gridPasteTarget,
  parseGridImport,
  stageGridImport,
} from './gridImport';
import {
  buildClonedRowsDraft,
  buildResultForRows,
  buildSelectedText,
} from './gridClipboardHelpers';
import type { CellAddress, CellEditor, EditableStatement, GridCopyFormat } from './gridTypes';

interface UseGridClipboardInput {
  containerRef: RefObject<HTMLDivElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  pasteStateRef: MutableRefObject<{
    draft: GridDraft;
    cell: CellAddress | null;
    cellAnchor: CellAddress | null;
    selectionMode: 'cells' | 'rows' | 'column';
    statement: StatementResult;
    hiddenColumns: Set<number>;
    tableVisible: boolean;
  }>;
  statement: StatementResult;
  editable: EditableStatement | undefined;
  draft: GridDraft;
  allRows: GridDisplayRow[];
  filtered: GridDisplayRow[];
  rows: GridDisplayRow[];
  selectedRows: GridDisplayRow[];
  selectedColumns: number[];
  visibleColumns: number[];
  selected: Set<string>;
  selectedRow: GridDisplayRow | null | undefined;
  cell: CellAddress | null;
  cellAnchor: CellAddress | null;
  selectionMode: 'cells' | 'rows' | 'column';
  hiddenColumns: Set<number>;
  rectangleRows: string[];
  rectangleColumns: number[];
  copyFormat: GridCopyFormat;
  locked: boolean | undefined;
  pending: number;
  loadedPageSize: number;
  importPreview: GridImportPreview | null;
  onCopyText?(text: string): void | Promise<void>;
  onReadText?(): Promise<string>;
  onExportCsv?(csv: string): void | Promise<void>;
  hasOnExport: boolean;
  changeDraft(next: GridDraft, record?: boolean): void;
  changeCell(value: GridValue): void;
  undoRedo(redo: boolean): void;
  addRow(): void;
  action(kind: 'submit' | 'commit' | 'rollback'): Promise<void>;
  selectAllCells(): void;
  focusAddress(address: CellAddress, immediate?: boolean): void;
  resetSelection(): void;
  setError(value: string): void;
  setEditor: Dispatch<SetStateAction<CellEditor | null>>;
  setImportPreview: Dispatch<SetStateAction<GridImportPreview | null>>;
  setExportDialog: Dispatch<SetStateAction<boolean>>;
  setSearch: Dispatch<SetStateAction<string>>;
  setResultPage: Dispatch<SetStateAction<number>>;
  setSelectionMode: Dispatch<SetStateAction<'cells' | 'rows' | 'column'>>;
  setCellAnchor: Dispatch<SetStateAction<CellAddress | null>>;
  setColumnSelection: Dispatch<SetStateAction<number | null>>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setCell: Dispatch<SetStateAction<CellAddress | null>>;
}

export function useGridClipboard(input: UseGridClipboardInput) {
  const {
    containerRef,
    searchInputRef,
    pasteStateRef,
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
    rectangleRows,
    rectangleColumns,
    copyFormat,
    locked,
    pending,
    loadedPageSize,
    importPreview,
  } = input;

  function selectedText() {
    return buildSelectedText(selectedRows, selectedColumns, draft, statement.rows, copyFormat, {
      columns: statement.columns,
      editable: statement.edit ?? undefined,
    });
  }

  function copyText(text: string) {
    void Promise.resolve(
      input.onCopyText ? input.onCopyText(text) : navigator.clipboard.writeText(text),
    ).catch((failure) =>
      input.setError(failure instanceof Error ? failure.message : String(failure)),
    );
  }

  function copySelection() {
    copyText(selectedText());
  }

  function pasteText(text: string) {
    if (locked || !editable || !cell || !selectedRow || selectedRow.deleted) return;
    try {
      const matrix = parseGridImport(text, '\t');
      const startingRow = selectionMode === 'cells' ? (rectangleRows[0] ?? cell.row) : cell.row;
      const startingColumn =
        selectionMode === 'cells' ? (rectangleColumns[0] ?? cell.column) : cell.column;
      const index = rows.findIndex((row) => row.id === startingRow);
      const columnIndex = visibleColumns.indexOf(startingColumn);
      if (index < 0 || columnIndex < 0) return;
      const mapping = matrix[0].map((_, offset) => visibleColumns[columnIndex + offset] ?? -1);
      if (
        matrix.length === 1 &&
        matrix[0].length === 1 &&
        mapping[0] >= 0 &&
        !editable.columns[mapping[0]].generated
      ) {
        const value = {
          kind: 'value' as const,
          value: normalizeGridInput(editable.columns[mapping[0]], matrix[0][0].text),
        };
        const failure = validateGridValue(editable.columns[mapping[0]], value);
        if (failure) {
          input.setError(failure);
          return;
        }
        input.changeDraft(setGridCell(draft, rows[index], mapping[0], value, statement.rows));
      } else {
        input.setImportPreview({
          statement,
          text,
          delimiter: '\t',
          mapping: mapping.map((column) => (editable.columns[column]?.generated ? -1 : column)),
          target: gridPasteTarget(rows, index),
        });
      }
      input.setError('');
      input.setEditor(null);
    } catch (failure) {
      input.setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function importRows(file: File) {
    if (locked || !editable) return;
    if (file.size > gridImportByteLimit) {
      input.setError('Import is limited to 32 MiB. Use PostgreSQL restore for larger files.');
      return;
    }
    const owner = statement;
    try {
      const text = await file.text();
      if (!containerRef.current?.isConnected || pasteStateRef.current.statement !== owner) return;
      const delimiter = /\.tsv$/i.test(file.name) ? '\t' : ',';
      const source = parseGridImport(text, delimiter);
      const mapping = source[0].map((cellItem) =>
        editable.columns.findIndex((column) => !column.generated && column.name === cellItem.text),
      );
      input.setImportPreview({ statement: owner, text, delimiter, mapping, fileName: file.name });
      input.setError('');
    } catch (failure) {
      input.setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function applyImport(values: { column: number; value: GridValue }[][], append: boolean) {
    if (!editable || !importPreview || locked)
      return 'Finish the current operation before importing.';
    const next = stageGridImport(
      draft,
      values,
      importPreview.statement,
      pasteStateRef.current.statement,
      append ? 'append' : importPreview.target,
    );
    if (typeof next === 'string') return next;
    if (gridDraftCount(next) > gridImportRowLimit)
      return 'A submission supports at most 5,000 changed rows. Submit or revert existing edits, or split the import. No rows were imported.';
    input.changeDraft(next);
    input.setImportPreview(null);
    input.setEditor(null);
    input.setError('');
    if (append)
      input.setResultPage(Math.floor((filtered.length + values.length - 1) / loadedPageSize));
    return null;
  }

  async function pasteSelection() {
    const active =
      document.activeElement instanceof HTMLInputElement ||
      document.activeElement instanceof HTMLTextAreaElement
        ? document.activeElement
        : null;
    if (active?.readOnly) return;
    const selection = active
      ? {
          start: active.selectionStart ?? active.value.length,
          end: active.selectionEnd ?? active.value.length,
          value: active.value,
        }
      : null;
    try {
      const text = await (input.onReadText ? input.onReadText() : navigator.clipboard.readText());
      if (active && selection) {
        if (
          !active.isConnected ||
          document.activeElement !== active ||
          active.value !== selection.value ||
          active.selectionStart !== selection.start ||
          active.selectionEnd !== selection.end
        )
          return;
        const pasted =
          active instanceof HTMLTextAreaElement && active.closest('[role="dialog"]')
            ? text
            : text.replace(/[\r\n]/g, '');
        const value =
          selection.value.slice(0, selection.start) + pasted + selection.value.slice(selection.end);
        if (active.closest('[role="dialog"]')) {
          const prototype =
            active instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(active, value);
          active.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (active === searchInputRef.current) {
          input.resetSelection();
          input.setSearch(value);
          input.setResultPage(0);
        } else input.changeCell({ kind: 'value', value });
        requestAnimationFrame(() => {
          if (active.isConnected && document.activeElement === active)
            active.setSelectionRange(
              selection.start + pasted.length,
              selection.start + pasted.length,
            );
        });
      } else {
        const latest = pasteStateRef.current;
        if (
          !containerRef.current?.isConnected ||
          !latest.tableVisible ||
          latest.statement !== statement ||
          latest.hiddenColumns !== hiddenColumns ||
          latest.cellAnchor !== cellAnchor ||
          latest.selectionMode !== selectionMode ||
          latest.cell?.row !== cell?.row ||
          latest.cell?.column !== cell?.column ||
          (latest.draft !== draft && (gridDraftCount(latest.draft) || gridDraftCount(draft)))
        )
          return;
        pasteText(text);
      }
    } catch (failure) {
      input.setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function cloneRows() {
    if (locked || !editable) return;
    const targets = allRows.filter((row) => selected.has(row.id) && !row.deleted);
    if (!targets.length) return;
    const next = buildClonedRowsDraft(draft, targets, editable, statement);
    input.changeDraft(next);
    input.setSelectionMode('rows');
    input.setCellAnchor(null);
    input.setColumnSelection(null);
    input.setSelected(new Set(next.inserted.slice(-targets.length).map((row) => row.id)));
    input.setResultPage(Math.floor((filtered.length + targets.length - 1) / loadedPageSize));
    const inserted = next.inserted.at(-1)!;
    const address = {
      row: inserted.id,
      column:
        visibleColumns.find((index) => !editable.columns[index].generated) ?? visibleColumns[0],
    };
    input.setCell(address);
    input.focusAddress(address, false);
  }

  function resultForRows(displayed = allRows.filter((row) => !row.deleted)) {
    return buildResultForRows(statement, draft, displayed);
  }

  function openExport() {
    if (input.hasOnExport) input.setExportDialog(true);
    else
      void Promise.resolve(input.onExportCsv?.(toCsv(resultForRows()))).catch((failure) =>
        input.setError(failure instanceof Error ? failure.message : String(failure)),
      );
  }

  const commandListenerRef = useRef<(event: Event) => void>(() => {});
  commandListenerRef.current = (event: Event) => {
    if (!(event instanceof CustomEvent) || !containerRef.current?.contains(document.activeElement))
      return;
    const detail = event.detail as { command: string; handled?: boolean };
    if (!detail || typeof detail.command !== 'string') return;
    const active = document.activeElement;
    if (!pasteStateRef.current.tableVisible && detail.command !== 'edit.find') {
      detail.handled = true;
      if (
        !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) ||
        active.selectionStart === null ||
        active.selectionEnd === null
      )
        return;
      if (detail.command === 'edit.copy')
        copyText(active.value.slice(active.selectionStart, active.selectionEnd));
      else if (
        detail.command === 'edit.paste' &&
        (active === searchInputRef.current || active.closest('[role="dialog"]'))
      )
        void pasteSelection();
      else if (detail.command === 'edit.selectAll') active.select();
      else if (detail.command === 'edit.undo' || detail.command === 'edit.redo')
        document.execCommand(detail.command.slice(5));
      return;
    }
    if (active?.closest('[role="dialog"], .record-inspector')) {
      detail.handled = true;
      if (detail.command === 'edit.copy') copySelection();
      else if (detail.command === 'edit.paste') void pasteSelection();
      else if (
        detail.command === 'edit.selectAll' &&
        (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
      )
        active.select();
      else if (detail.command === 'edit.undo' || detail.command === 'edit.redo')
        document.execCommand(detail.command.slice(5));
      return;
    }
    switch (detail.command) {
      case 'addRow':
        input.addRow();
        break;
      case 'submit':
        if (pending && !locked) void input.action('submit');
        break;
      case 'edit.copy':
        copySelection();
        break;
      case 'edit.paste':
        void pasteSelection();
        break;
      case 'edit.selectAll':
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
          active.select();
        else input.selectAllCells();
        break;
      case 'edit.find':
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        break;
      case 'edit.undo':
        if (active instanceof HTMLTextAreaElement) break;
        else if (active === searchInputRef.current) document.execCommand('undo');
        else input.undoRedo(false);
        break;
      case 'edit.redo':
        if (active instanceof HTMLTextAreaElement) break;
        else if (active === searchInputRef.current) document.execCommand('redo');
        else input.undoRedo(true);
        break;
      default:
        return;
    }
    detail.handled = true;
  };

  useEffect(() => {
    const listener = (event: Event) => commandListenerRef.current(event);
    window.addEventListener('taube-grid-command', listener);
    return () => window.removeEventListener('taube-grid-command', listener);
  }, []);

  return {
    selectedText,
    copyText,
    copySelection,
    pasteText,
    importRows,
    applyImport,
    pasteSelection,
    cloneRows,
    resultForRows,
    openExport,
  };
}
