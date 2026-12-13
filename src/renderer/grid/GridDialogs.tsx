import type {
  GridPageRequest,
  ResultExportProgress,
  ResultExportRequest,
  ResultExportResult,
  SchemaInfo,
  StatementResult,
  TransactionStatus,
} from '../../shared/types';
import type { ExtensionHostContext } from '../extensions/types';
import type { EditableStatement, StatementResultPage } from './gridTypes';
import { ContextMenu, type MenuEntry } from '../components/Menus';
import { LazyDialog, lazyNamed } from '../components/LazyDialog';
import { useDialogFocus } from '../components/useDialogFocus';
import type { GridImportPreview } from './GridImportDialog';

const GridCellDialog = lazyNamed(() => import('./GridCellDialog'), 'GridCellDialog');
const GridFilterDialog = lazyNamed(() => import('./GridFilterDialog'), 'GridFilterDialog');
const GridExportDialog = lazyNamed(() => import('./GridExportDialog'), 'GridExportDialog');
const GridImportDialog = lazyNamed(() => import('./GridImportDialog'), 'GridImportDialog');
import { setGridCell, type GridDisplayRow, type GridDraft, type GridValue } from './gridDrafts';
import type { CellAddress, CellEditor } from './gridTypes';

interface GridDialogsProps {
  statement: StatementResult;
  schema?: SchemaInfo | null;
  extensionHost?: ExtensionHostContext;
  editable: EditableStatement | undefined;
  draft: GridDraft;
  allRows: GridDisplayRow[];
  selected: Set<string>;
  cell: CellAddress | null;
  locked: boolean | undefined;
  pending: number;
  hasPendingDrafts?: boolean;
  transaction: TransactionStatus;
  serverPage: StatementResultPage | null | undefined;
  dialogEditor: CellEditor | null;
  importPreview: GridImportPreview | null;
  filterDialog: boolean;
  exportDialog: boolean;
  viewedValue: string | null;
  customPageSize: string | null;
  headerContext: { x: number; y: number; column: number } | null;
  context: { x: number; y: number } | null;
  headerEntries: MenuEntry[];
  contextEntries: MenuEntry[];
  exportProgress?: ResultExportProgress | null;
  resultForRows(displayed?: GridDisplayRow[]): StatementResult;
  onChangeDraft(next: GridDraft): void;
  onSetError(message: string): void;
  onCloseCellDialog(address: CellAddress): void;
  onApplyImport(values: { column: number; value: GridValue }[][], append: boolean): string | null;
  onCloseImport(): void;
  onCloseFilter(): void;
  onPageRequest?(request: GridPageRequest): Promise<void>;
  onExport?(request: ResultExportRequest): Promise<ResultExportResult | null>;
  onCancelExport?(exportId: string): Promise<void>;
  onExportBackground?(): void;
  onCloseExport(): void;
  onCopyText(text: string): void;
  onCloseViewedValue(): void;
  onCustomPageSizeChange(value: string | null): void;
  onApplyCustomPageSize(value: number): void;
  onCloseHeaderContext(): void;
  onColumnAction(id: string): void;
  onCloseContext(): void;
  onContextAction(id: string): void;
}

export function GridDialogs({
  statement,
  schema,
  extensionHost,
  editable,
  draft,
  allRows,
  selected,
  cell,
  locked,
  pending,
  hasPendingDrafts,
  transaction,
  serverPage,
  dialogEditor,
  importPreview,
  filterDialog,
  exportDialog,
  viewedValue,
  customPageSize,
  headerContext,
  context,
  headerEntries,
  contextEntries,
  exportProgress,
  resultForRows,
  onChangeDraft,
  onSetError,
  onCloseCellDialog,
  onApplyImport,
  onCloseImport,
  onCloseFilter,
  onPageRequest,
  onExport,
  onCancelExport,
  onExportBackground,
  onCloseExport,
  onCopyText,
  onCloseViewedValue,
  onCustomPageSizeChange,
  onApplyCustomPageSize,
  onCloseHeaderContext,
  onColumnAction,
  onCloseContext,
  onContextAction,
}: GridDialogsProps) {
  const viewedFocus = useDialogFocus<HTMLElement>(viewedValue !== null, {
    onEscape: onCloseViewedValue,
  });
  const pageSizeFocus = useDialogFocus<HTMLFormElement>(customPageSize !== null, {
    onEscape: () => onCustomPageSizeChange(null),
  });
  return (
    <>
      {dialogEditor && editable && (
        <LazyDialog onClose={() => onCloseCellDialog(dialogEditor)}>
          <GridCellDialog
            column={editable.columns[dialogEditor.column]}
            initial={dialogEditor.initial}
            extensionHost={extensionHost}
            onClose={() => onCloseCellDialog(dialogEditor)}
            onApply={(value) => {
              const row = allRows.find((row) => row.id === dialogEditor.row);
              if (row && !locked)
                onChangeDraft(setGridCell(draft, row, dialogEditor.column, value, statement.rows));
              onSetError('');
              onCloseCellDialog(dialogEditor);
            }}
          />
        </LazyDialog>
      )}
      {importPreview && editable && (
        <LazyDialog onClose={onCloseImport}>
          <GridImportDialog
            preview={importPreview}
            columns={editable.columns}
            onApply={onApplyImport}
            onClose={onCloseImport}
          />
        </LazyDialog>
      )}
      {filterDialog && serverPage && onPageRequest && (
        <LazyDialog onClose={onCloseFilter}>
          <GridFilterDialog
            columns={statement.columns}
            filters={serverPage.filters ?? []}
            onClose={onCloseFilter}
            onApply={(filters) =>
              onPageRequest({
                offset: 0,
                limit: serverPage.limit,
                sort: serverPage.sort,
                filters,
              })
            }
          />
        </LazyDialog>
      )}
      {exportDialog && onExport && (
        <LazyDialog onClose={onCloseExport}>
          <GridExportDialog
            selected={
              resultForRows(allRows.filter((row) => selected.has(row.id) && !row.deleted)).rows
            }
            loaded={resultForRows().rows}
            columns={statement.columns.map((column) => column.name)}
            statement={statement}
            schema={schema}
            token={statement.exportToken ?? serverPage?.token}
            allUnavailable={
              locked ||
              pending ||
              hasPendingDrafts ||
              transaction.state !== 'idle' ||
              transaction.gridPending
                ? 'Finish pending edits and transactions first.'
                : !(statement.exportToken ?? serverPage?.token)
                  ? statement.exportUnavailableReason ||
                    'This result cannot be safely re-executed for a complete export.'
                  : ''
            }
            pending={!!pending}
            progress={exportProgress}
            onExport={onExport}
            onCancel={onCancelExport}
            onBackground={
              onExportBackground
                ? () => {
                    onCloseExport();
                    onExportBackground();
                  }
                : undefined
            }
            onClose={onCloseExport}
          />
        </LazyDialog>
      )}
      {viewedValue !== null && (
        <div className="modal-backdrop">
          <section
            ref={viewedFocus}
            tabIndex={-1}
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="View cell value"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') event.stopPropagation();
            }}
          >
            <h2>{cell ? statement.columns[cell.column].name : 'Cell value'}</h2>
            <textarea
              aria-label="Cell value"
              readOnly
              value={viewedValue}
              autoFocus
              rows={8}
              style={{ width: '100%', maxHeight: '50vh', resize: 'vertical' }}
            />
            <div className="dialog-actions">
              <button className="subtle-button" onClick={() => onCopyText(viewedValue)}>
                Copy
              </button>
              <button className="primary-button" onClick={onCloseViewedValue}>
                Close
              </button>
            </div>
          </section>
        </div>
      )}
      {customPageSize !== null && (
        <div className="modal-backdrop">
          <form
            ref={pageSizeFocus}
            tabIndex={-1}
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Custom page size"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') event.stopPropagation();
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const value = Number(customPageSize);
              if (
                !Number.isSafeInteger(value) ||
                value < 1 ||
                value > (serverPage ? 5000 : 1000000)
              )
                return;
              onApplyCustomPageSize(value);
              onCustomPageSizeChange(null);
            }}
          >
            <h2>Custom Page Size</h2>
            <label>
              Loaded rows per page
              <input
                aria-label="Rows per page"
                type="number"
                min={1}
                max={serverPage ? 5000 : 1000000}
                required
                value={customPageSize}
                autoFocus
                onChange={(event) => onCustomPageSizeChange(event.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button
                type="button"
                className="subtle-button"
                onClick={() => onCustomPageSizeChange(null)}
              >
                Cancel
              </button>
              <button type="submit" className="primary-button">
                Apply
              </button>
            </div>
          </form>
        </div>
      )}
      {headerContext && (
        <ContextMenu
          x={headerContext.x}
          y={headerContext.y}
          label="Result column actions"
          entries={headerEntries}
          onClose={onCloseHeaderContext}
          onAction={onColumnAction}
        />
      )}
      {context && (
        <ContextMenu
          x={context.x}
          y={context.y}
          label="Result cell actions"
          entries={contextEntries}
          onClose={onCloseContext}
          onAction={onContextAction}
        />
      )}
    </>
  );
}
