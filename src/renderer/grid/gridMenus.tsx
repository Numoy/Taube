import { Columns3, Copy, FileDown, FileUp, Link2, Plus, Undo2 } from 'lucide-react';
import type { MenuEntry } from '../components/Menus';
import { copyFormatLabel } from './gridClipboardHelpers';
import type { GridDisplayRow } from './gridDrafts';
import type { RelatedRecordChoice } from './relatedRecords';
import type {
  CellAddress,
  EditableStatement,
  GridCopyFormat,
  StatementColumn,
  StatementResultPage,
} from './gridTypes';

interface BuildRelatedEntriesInput {
  availableRelated: (RelatedRecordChoice & { unavailable?: string | null })[];
  selectedRow: GridDisplayRow | null | undefined;
  relationshipReason: string | null;
}

export function buildRelatedEntries({
  availableRelated,
  selectedRow,
  relationshipReason,
}: BuildRelatedEntriesInput): MenuEntry[] {
  if (!availableRelated.length)
    return [
      {
        id: 'related.unavailable',
        label: !selectedRow
          ? 'Select a row to browse relationships'
          : (relationshipReason ?? 'No relationships in the loaded schema'),
        disabled: true,
      },
    ];
  return (['referenced', 'referencing'] as const).flatMap((direction) => {
    const choices = availableRelated.filter((choice) => choice.direction === direction);
    return choices.length
      ? [
          {
            id: `related.${direction}`,
            label: direction === 'referenced' ? 'Referenced Rows' : 'Referencing Rows',
            children: choices.map((choice) => ({
              id: `related.open.${choice.id}`,
              label: `${choice.label} (${choice.detail})`,
              disabled: !!choice.unavailable,
            })),
          },
        ]
      : [];
  });
}

interface BuildContextEntriesInput {
  editable: EditableStatement | undefined;
  selectedColumn: EditableStatement['columns'][number] | null | undefined | 0;
  selectedRow: GridDisplayRow | null | undefined;
  locked: boolean | undefined;
  disabled: boolean | undefined;
  busy: boolean;
  selectedWritable: boolean;
  selectedNullable: boolean;
  selectedPending: boolean;
  cell: CellAddress | null;
  copyFormat: GridCopyFormat;
  selectedRowsCount: number;
  selectedColumnsCount: number;
  selectedCount: number;
  canExport: boolean;
  relatedEntries: MenuEntry[];
  selectedExtensionCopyFormats?: { id: string; label: string }[];
  hasSelectedValue?: boolean;
}

export function buildGridContextEntries({
  editable,
  selectedColumn,
  selectedRow,
  locked,
  disabled,
  busy,
  selectedWritable,
  selectedNullable,
  selectedPending,
  cell,
  copyFormat,
  selectedRowsCount,
  selectedColumnsCount,
  selectedCount,
  canExport,
  relatedEntries,
  selectedExtensionCopyFormats,
  hasSelectedValue,
}: BuildContextEntriesInput): MenuEntry[] {
  return [
    {
      id: 'cell.edit',
      label:
        editable && selectedColumn && !selectedColumn.generated && !selectedRow?.deleted && !locked
          ? 'Edit'
          : 'View',
      shortcut: '↵',
      keybinding: 'Enter F2 Alt+Enter',
      disabled: disabled || busy || !selectedRow,
    },
    { id: 'cell.expandedEdit', label: 'Edit in Dialog…', disabled: !selectedWritable || !cell },
    {
      id: 'row.inspect',
      label: 'Inspect Row',
      shortcut: '⌥⌘I',
      keybinding: 'Alt+Meta+I Control+Alt+I',
      icon: <Columns3 size={14} />,
      disabled: !selectedRow,
    },
    {
      id: 'row.related',
      label: 'Related Records',
      icon: <Link2 size={14} />,
      children: relatedEntries,
    },
    { id: 'edit-separator', label: '', separator: true },
    {
      id: 'cell.revert',
      label: 'Revert Selected',
      shortcut: '⌥⌘Z',
      keybinding: 'Alt+Meta+Z',
      icon: <Undo2 size={14} />,
      disabled: disabled || busy || !selectedPending,
    },
    { id: 'value-separator', label: '', separator: true },
    {
      id: 'cell.default',
      label: 'Set DEFAULT',
      shortcut: '⌥⌘D',
      keybinding: 'Alt+Meta+D',
      disabled: !selectedWritable,
    },
    { id: 'cell.clear', label: 'Clear Field', disabled: !selectedWritable },
    {
      id: 'cell.null',
      label: 'Set NULL',
      shortcut: '⌥⌘N',
      keybinding: 'Alt+Meta+N',
      disabled: !selectedNullable,
    },
    { id: 'copy-separator', label: '', separator: true },
    {
      id: 'cell.copy',
      label:
        copyFormat === 'tsv'
          ? 'Copy'
          : copyFormat === 'csv'
            ? selectedRowsCount > 1 || selectedColumnsCount > 1
              ? 'Copy Using Data Extractor (CSV)'
              : 'Copy'
            : `Copy Using Data Extractor (${copyFormatLabel(copyFormat)})`,
      shortcut: '⌘C',
      keybinding: 'Meta+C',
      icon: <Copy size={14} />,
    },
    ...(selectedExtensionCopyFormats?.length && hasSelectedValue
      ? [
          {
            id: 'cell.copyAs',
            label: 'Copy As',
            children: selectedExtensionCopyFormats.map((format) => ({
              id: `cell.copyAs.${format.id}`,
              label: format.label,
            })),
          },
        ]
      : []),
    {
      id: 'copy-format',
      label: 'Change Data Extractor',
      children: [
        { id: 'extractor.tsv', label: 'TSV', checked: copyFormat === 'tsv' },
        { id: 'extractor.csv', label: 'CSV', checked: copyFormat === 'csv' },
        { id: 'extractor.sql-insert', label: 'SQL INSERT', checked: copyFormat === 'sql-insert' },
        { id: 'extractor.sql-update', label: 'SQL UPDATE', checked: copyFormat === 'sql-update' },
        { id: 'extractor.sql-in', label: 'SQL IN (...)', checked: copyFormat === 'sql-in' },
        { id: 'extractor.markdown', label: 'Markdown', checked: copyFormat === 'markdown' },
        { id: 'extractor.json', label: 'JSON', checked: copyFormat === 'json' },
        { id: 'extractor.ndjson', label: 'NDJSON', checked: copyFormat === 'ndjson' },
      ],
    },
    {
      id: 'cell.paste',
      label: 'Paste',
      shortcut: '⌘V',
      keybinding: 'Meta+V',
      disabled:
        locked ||
        !selectedRow ||
        selectedRow.deleted ||
        !selectedColumn ||
        selectedColumn.generated,
    },
    { id: 'row-separator', label: '', separator: true },
    {
      id: 'row.add',
      label: 'Add Row',
      shortcut: '⌘N',
      keybinding: 'Meta+N Control+Enter',
      icon: <Plus size={14} />,
      disabled: locked || !editable,
    },
    {
      id: 'row.delete',
      label: 'Delete Selected Rows',
      shortcut: '⌘⌫',
      keybinding: 'Meta+Backspace',
      disabled: locked || !editable || !selectedCount,
    },
    {
      id: 'row.clone',
      label: 'Clone Row',
      shortcut: '⌘D',
      keybinding: 'Meta+D',
      icon: <Copy size={14} />,
      disabled: locked || !editable || !selectedCount,
    },
    { id: 'export-separator', label: '', separator: true },
    {
      id: 'cell.import',
      label: 'Import CSV / TSV…',
      icon: <FileUp size={14} />,
      disabled: locked || !editable,
    },
    {
      id: 'cell.export',
      label: 'Export Data…',
      icon: <FileDown size={14} />,
      disabled: !canExport,
    },
  ];
}

interface BuildHeaderEntriesInput {
  columns: StatementColumn[];
  hiddenColumns: Set<number>;
  visibleColumnsCount: number;
  filteredCount: number;
  serverPage: StatementResultPage | null | undefined;
  serverBlocked: boolean;
  activeSortCount: number;
}

export function buildColumnEntries(
  columns: StatementColumn[],
  hiddenColumns: Set<number>,
  visibleColumnsCount: number,
): MenuEntry[] {
  return columns.map((column, index) => ({
    id: `column.toggle.${index}`,
    label: column.name,
    checked: !hiddenColumns.has(index),
    disabled: !hiddenColumns.has(index) && visibleColumnsCount === 1,
  }));
}

export function buildHeaderEntries({
  columns,
  hiddenColumns,
  visibleColumnsCount,
  filteredCount,
  serverPage,
  serverBlocked,
  activeSortCount,
}: BuildHeaderEntriesInput): MenuEntry[] {
  const columnEntries = buildColumnEntries(columns, hiddenColumns, visibleColumnsCount);
  return [
    { id: 'column.copyName', label: 'Copy Column Name' },
    { id: 'column.select', label: 'Select Column', disabled: !filteredCount },
    { id: 'column.filter', label: 'Database Row Filters…', disabled: !serverPage || serverBlocked },
    { id: 'columns-separator', label: '', separator: true },
    { id: 'column.hide', label: 'Hide Column', disabled: visibleColumnsCount === 1 },
    { id: 'column.hideOthers', label: 'Hide Other Columns', disabled: visibleColumnsCount === 1 },
    { id: 'column.showAll', label: 'Show All Columns', disabled: !hiddenColumns.size },
    { id: 'column.list', label: 'Columns List', children: columnEntries },
    { id: 'sort-separator', label: '', separator: true },
    {
      id: 'column.order',
      label: 'Order By',
      children: [
        { id: 'column.ascending', label: 'Ascending', disabled: !!serverPage && serverBlocked },
        { id: 'column.descending', label: 'Descending', disabled: !!serverPage && serverBlocked },
      ],
    },
    {
      id: 'column.addOrder',
      label: 'Add To Order By',
      children: [
        {
          id: 'column.addAscending',
          label: 'Add Ascending',
          disabled: !!serverPage && serverBlocked,
        },
        {
          id: 'column.addDescending',
          label: 'Add Descending',
          disabled: !!serverPage && serverBlocked,
        },
      ],
    },
    { id: 'clear-sort-separator', label: '', separator: true },
    {
      id: 'column.clearSort',
      label: 'Clear Sorting',
      disabled: !activeSortCount || (!!serverPage && serverBlocked),
    },
  ];
}
