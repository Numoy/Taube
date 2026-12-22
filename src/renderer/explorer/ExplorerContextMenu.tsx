import type {
  ConnectionInfo,
  DdlScope,
  ImportedSource,
  SchemaInfo,
  TableInfo,
} from '../../shared/types';
import { ContextMenu, type MenuEntry } from '../components/Menus';
import { quoteIdentifier } from '../editor/completion';
import { findColumnSqlActions } from '../extensions/registry';
import type { ExplorerMenu, ExplorerSourceItem } from './explorerPersistence';

interface ExplorerContextMenuProps {
  menu: ExplorerMenu;
  viewEntries: MenuEntry[];
  showToolbar: boolean;
  showSearch: boolean;
  menuDetailsReady: boolean;
  busy: boolean;
  restoreBlocked?: boolean;
  hasHide: boolean;
  hasBackup: boolean;
  hasRestore: boolean;
  hasExportDdl: boolean;
  hasDesignTable: boolean;
  hasSchemaDiagram?: boolean;
  hasCompareSchemas: boolean;
  hasBulkImport?: boolean;
  hasDuplicateSource: boolean;
  hasRenameProfile: boolean;
  hasRefreshObject: boolean;
  selectedSource: ExplorerSourceItem | undefined;
  selectedSchema: string;
  schemaInfo?: SchemaInfo | null;
  connection: ConnectionInfo | null;
  onClose(): void;
  onHide?(): void;
  onBackup?(sourceId: string, scope: DdlScope): void;
  onRestore?(sourceId: string): void;
  onExportDdl?(sourceId: string, scope: DdlScope): void;
  onDesignTable?(sourceId: string, schema: string, table?: string): void;
  onSchemaDiagram?(sourceId: string, schema?: string, table?: string): void;
  onCompareSchemas?(sourceId: string): void;
  onBulkImport?(sourceId: string, schema?: string, table?: string): void;
  onManage(profile?: ImportedSource): void;
  onRenameProfile?(profileId: string): void;
  onDuplicateSource?(sourceId: string): void;
  onRefreshObject?(table: TableInfo, sourceId?: string): void;
  onOpenTable(table: TableInfo, sourceId?: string): void;
  onInsert(text: string, sourceId?: string): void;
  onCopy(text: string): void;
  onQuery(text: string, sourceId?: string): void;
  onAction(id: string): void;
  onToggleViewOption(option: 'servers' | 'groups' | 'columnTypes' | 'toolbar'): void;
  onToggleSearch(): void;
  onRefreshSource(sourceId?: string): void;
  onDisconnectSource(sourceId?: string): void;
}

export function ExplorerContextMenu({
  menu,
  viewEntries,
  showToolbar,
  menuDetailsReady,
  busy,
  restoreBlocked,
  hasHide,
  hasBackup,
  hasRestore,
  hasExportDdl,
  hasDesignTable,
  hasSchemaDiagram,
  hasCompareSchemas,
  hasBulkImport,
  hasDuplicateSource,
  hasRenameProfile,
  hasRefreshObject,
  selectedSource,
  selectedSchema,
  schemaInfo,
  connection,
  onClose,
  onHide,
  onBackup,
  onRestore,
  onExportDdl,
  onDesignTable,
  onSchemaDiagram,
  onCompareSchemas,
  onBulkImport,
  onManage,
  onRenameProfile,
  onDuplicateSource,
  onRefreshObject,
  onOpenTable,
  onInsert,
  onCopy,
  onQuery,
  onAction,
  onToggleViewOption,
  onToggleSearch,
  onRefreshSource,
  onDisconnectSource,
}: ExplorerContextMenuProps) {
  const columnSqlGroups =
    menu.objectKind === 'column' && menu.table && menu.objectLabel
      ? findColumnSqlActions({ name: menu.objectLabel, dataType: menu.dataType }, schemaInfo)
      : [];
  const entries: MenuEntry[] =
    menu.kind === 'view'
      ? viewEntries
      : menu.kind === 'header'
        ? [
            { id: 'view.toolbar', label: 'Show Toolbar', checked: showToolbar },
            ...viewEntries,
            ...(hasHide ? [{ id: 'view.hide', label: 'Hide Tool Window' }] : []),
          ]
        : menu.kind === 'new'
          ? [
              { id: 'source.new', label: 'Data Source…' },
              { id: 'source.query', label: 'Query Console' },
              { id: 'schema.newTable', label: 'Table…', disabled: !selectedSource },
              { id: 'schema.newView', label: 'View…', disabled: !selectedSource },
              { id: 'schema.newSchema', label: 'Schema…', disabled: !selectedSource },
            ]
          : menu.objectKind === 'column' ||
              menu.objectKind === 'routine' ||
              menu.objectKind === 'type' ||
              menu.objectKind === 'extension' ||
              menu.objectKind === 'index' ||
              menu.objectKind === 'constraint' ||
              menu.objectKind === 'trigger' ||
              menu.objectKind === 'policy' ||
              menu.objectKind === 'partition' ||
              menu.objectKind === 'sequence' ||
              menu.objectKind === 'role' ||
              menu.objectKind === 'publication'
            ? [
                {
                  id: 'object.clipboard',
                  label: 'Copy/Paste',
                  children: [{ id: 'object.reference', label: 'Copy Reference' }],
                },
                ...columnSqlGroups.map(({ plugin, actions }) => ({
                  id: `column.plugin:${plugin.id}`,
                  label: plugin.label,
                  children: actions.map((action) => ({
                    id: `column.sql:${plugin.id}:${action.id}`,
                    label: action.label,
                  })),
                })),
              ]
            : menu.objectKind === 'table' && menu.table
              ? [
                  {
                    id: 'table.new',
                    label: 'New',
                    children: [
                      { id: 'table.query', label: 'Query File' },
                      { id: 'schema.newTable', label: 'Table…' },
                      { id: 'schema.newView', label: 'View…' },
                    ],
                  },
                  {
                    id: 'table.clipboard',
                    label: 'Copy/Paste',
                    children: [{ id: 'table.qualified', label: 'Copy Reference' }],
                  },
                  ...(hasBackup
                    ? [{ id: 'object.backup', label: 'Back Up…', disabled: busy }]
                    : []),
                  ...(hasExportDdl
                    ? [{ id: 'object.exportDdl', label: 'Export DDL…', disabled: busy }]
                    : []),
                  { id: 'table.open', label: 'Edit Data', shortcut: 'F4', disabled: busy },
                  ...(hasDesignTable
                    ? [{ id: 'table.design', label: 'Modify Table…', disabled: busy }]
                    : []),
                  ...(hasSchemaDiagram
                    ? [{ id: 'object.diagram', label: 'Schema Diagram…', disabled: busy }]
                    : []),
                  ...(hasBulkImport
                    ? [{ id: 'table.bulkImport', label: 'Bulk Import (COPY)…', disabled: busy }]
                    : []),
                  { id: 'tools.refreshSchema', label: 'Refresh', disabled: busy },
                  {
                    id: 'tools.refreshSelected',
                    label: 'Refresh Selected Object',
                    disabled: busy,
                  },
                  ...(menu.source
                    ? [{ id: 'tools.disconnect', label: 'Deactivate', disabled: busy }]
                    : []),
                  { id: 'table-script-separator', label: '', separator: true },
                  {
                    id: 'table.scripts',
                    label: 'SQL Scripts',
                    disabled: !menuDetailsReady,
                    children: [
                      { id: 'table.select', label: 'SELECT Statement' },
                      { id: 'table.insertScript', label: 'INSERT Statement' },
                      {
                        id: 'table.updateScript',
                        label: 'UPDATE Statement',
                        disabled: !menu.table.columns.some((column) => column.primaryKey),
                      },
                      {
                        id: 'table.deleteScript',
                        label: 'DELETE Statement',
                        disabled: !menu.table.columns.some((column) => column.primaryKey),
                      },
                      ...(menu.table.kind === 'materialized view'
                        ? [
                            { id: 'table.refreshMatView', label: 'REFRESH MATERIALIZED VIEW' },
                            {
                              id: 'table.refreshMatViewConcurrently',
                              label: 'REFRESH MATERIALIZED VIEW CONCURRENTLY',
                            },
                          ]
                        : []),
                    ],
                  },
                ]
              : [
                  ...(hasBackup && ['source', 'database', 'schema'].includes(menu.objectKind ?? '')
                    ? [{ id: 'object.backup', label: 'Back Up…', disabled: busy }]
                    : []),
                  ...(hasRestore && ['source', 'database'].includes(menu.objectKind ?? '')
                    ? [
                        {
                          id: 'object.restore',
                          label: 'Restore…',
                          disabled: busy || restoreBlocked,
                        },
                      ]
                    : []),
                  ...(hasExportDdl &&
                  ['source', 'database', 'schema'].includes(menu.objectKind ?? '')
                    ? [{ id: 'object.exportDdl', label: 'Export DDL…', disabled: busy }]
                    : []),
                  ...(hasCompareSchemas &&
                  ['source', 'database', 'schema'].includes(menu.objectKind ?? '')
                    ? [{ id: 'object.compare', label: 'Compare Schemas…', disabled: busy }]
                    : []),
                  ...(hasSchemaDiagram &&
                  ['source', 'database', 'schema'].includes(menu.objectKind ?? '')
                    ? [{ id: 'object.diagram', label: 'Schema Diagram…', disabled: busy }]
                    : []),
                  ...(menu.objectKind === 'source'
                    ? [
                        { id: 'source.properties', label: 'Properties', disabled: busy },
                        { id: 'source-properties-separator', label: '', separator: true },
                      ]
                    : []),
                  {
                    id: 'source.new',
                    label: 'New',
                    children: [
                      { id: 'source.query', label: 'Query File' },
                      ...(menu.objectKind === 'source'
                        ? [{ id: 'source.new', label: 'Data Source…' }]
                        : [
                            { id: 'schema.newTable', label: 'Table…' },
                            { id: 'schema.newView', label: 'View…' },
                            { id: 'schema.newSchema', label: 'Schema…' },
                          ]),
                    ],
                  },
                  ...(menu.objectKind !== 'folder'
                    ? [
                        {
                          id: 'source.clipboard',
                          label: 'Copy/Paste',
                          children: [
                            { id: 'object.reference', label: 'Copy Reference' },
                            ...(menu.objectKind === 'source' && menu.renameId && hasDuplicateSource
                              ? [{ id: 'source.duplicate', label: 'Duplicate', disabled: busy }]
                              : []),
                          ],
                        },
                      ]
                    : []),
                  { id: 'tools.refreshSchema', label: 'Refresh', disabled: busy },
                  ...(menu.source
                    ? [{ id: 'tools.disconnect', label: 'Deactivate', disabled: busy }]
                    : []),
                  ...(hasRenameProfile && menu.renameId
                    ? [
                        { id: 'source-rename-separator', label: '', separator: true },
                        { id: 'source.rename', label: 'Rename', disabled: busy },
                      ]
                    : []),
                ];

  return (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      label={
        menu.kind === 'view'
          ? 'Database view options'
          : menu.kind === 'header'
            ? 'Database Explorer options'
            : menu.kind === 'new'
              ? 'New database object'
              : menu.kind === 'object'
                ? 'Database object actions'
                : 'Data source actions'
      }
      onClose={onClose}
      entries={entries}
      onAction={(id) => {
        const table = menu.table;
        const sourceId = menu.sourceId ?? selectedSource?.profile?.id;
        const sourceQuery = (text: string) => onQuery(text, sourceId);
        const qualified = table
          ? `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`
          : '';
        const columns = table?.columns.map((column) => quoteIdentifier(column.name)) ?? [];
        const keys =
          table?.columns
            .filter((column) => column.primaryKey)
            .map((column) => `${quoteIdentifier(column.name)} = NULL`) ?? [];
        if (id === 'object.backup' && sourceId)
          onBackup?.(
            sourceId,
            table
              ? { kind: 'table', schema: table.schema, table: table.name }
              : menu.objectKind === 'schema' && menu.schema
                ? { kind: 'schema', schema: menu.schema }
                : { kind: 'database' },
          );
        else if (id === 'object.restore' && sourceId) onRestore?.(sourceId);
        else if (id === 'table.design' && sourceId && table)
          onDesignTable?.(sourceId, table.schema, table.name);
        else if (id === 'object.diagram' && sourceId)
          onSchemaDiagram?.(sourceId, table?.schema ?? menu.schema, table?.name);
        else if (id === 'table.bulkImport' && sourceId && table)
          onBulkImport?.(sourceId, table.schema, table.name);
        else if (id === 'object.compare' && sourceId) onCompareSchemas?.(sourceId);
        else if (id === 'object.exportDdl' && sourceId)
          onExportDdl?.(
            sourceId,
            table
              ? { kind: 'table', schema: table.schema, table: table.name }
              : menu.objectKind === 'schema' && menu.schema
                ? { kind: 'schema', schema: menu.schema }
                : { kind: 'database' },
          );
        else if (id === 'view.servers') onToggleViewOption('servers');
        else if (id === 'view.groups') onToggleViewOption('groups');
        else if (id === 'view.types') onToggleViewOption('columnTypes');
        else if (id === 'view.toolbar') onToggleViewOption('toolbar');
        else if (id === 'view.search') onToggleSearch();
        else if (id === 'view.hide') onHide?.();
        else if (id === 'source.new') onAction('file.newConnection');
        else if (id === 'source.query') sourceQuery('');
        else if (id === 'table.open' && table) onOpenTable(table, sourceId);
        else if ((id === 'table.query' || id === 'table.select') && table)
          sourceQuery(
            `SELECT *\nFROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}\nLIMIT 100;\n`,
          );
        else if (id === 'table.name' && table) onCopy(table.name);
        else if (id === 'table.qualified' && table)
          onCopy(`${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`);
        else if (id === 'object.reference' && menu.reference) onCopy(menu.reference);
        else if (id === 'table.insert' && table)
          onInsert(`${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`, sourceId);
        else if (id === 'table.columns' && table)
          onCopy(table.columns.map((column) => quoteIdentifier(column.name)).join(', '));
        else if (id === 'table.insertScript' && table)
          sourceQuery(
            `INSERT INTO ${qualified} (${columns.join(', ')})\nVALUES (${columns.map(() => 'DEFAULT').join(', ')});\n`,
          );
        else if (id === 'table.updateScript' && table)
          sourceQuery(
            `UPDATE ${qualified}\nSET ${
              columns
                .filter((_, index) => !table.columns[index].primaryKey)
                .map((column) => `${column} = DEFAULT`)
                .join(',\n    ') || `${columns[0]} = ${columns[0]}`
            }\nWHERE ${keys.join(' AND ')};\n`,
          );
        else if (id === 'table.deleteScript' && table)
          sourceQuery(`DELETE FROM ${qualified}\nWHERE ${keys.join(' AND ')};\n`);
        else if (id === 'table.refreshMatView' && table)
          sourceQuery(`REFRESH MATERIALIZED VIEW ${qualified};\n`);
        else if (id === 'table.refreshMatViewConcurrently' && table)
          sourceQuery(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${qualified};\n`);
        else if (id === 'schema.newTable')
          sourceQuery(
            `CREATE TABLE ${quoteIdentifier(table?.schema ?? menu.schema ?? selectedSchema)}.new_table (\n    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY\n);\n`,
          );
        else if (id === 'schema.newView')
          sourceQuery(
            `CREATE VIEW ${quoteIdentifier(table?.schema ?? menu.schema ?? selectedSchema)}.new_view AS\nSELECT 1 AS value;\n`,
          );
        else if (id === 'schema.newSchema') sourceQuery('CREATE SCHEMA new_schema;\n');
        else if (id === 'source.properties') onManage(menu.profile);
        else if (id === 'tools.refreshSelected' && table && hasRefreshObject)
          onRefreshObject?.(table, sourceId);
        else if (id === 'tools.refreshSchema' || id === 'tools.refreshSelected')
          onRefreshSource(sourceId);
        else if (id === 'tools.disconnect') onDisconnectSource(sourceId);
        else if (id === 'source.rename' && menu.renameId) onRenameProfile?.(menu.renameId);
        else if (id === 'source.duplicate' && menu.renameId) onDuplicateSource?.(menu.renameId);
        else if (id === 'source.name')
          onCopy(
            menu.objectKind === 'schema'
              ? quoteIdentifier(menu.objectLabel ?? '')
              : (menu.objectLabel ?? menu.profile?.config.name ?? connection?.name ?? ''),
          );
        else if (id.startsWith('column.sql:') && table && menu.objectLabel) {
          for (const { plugin, actions } of columnSqlGroups) {
            const match = actions.find((action) => `column.sql:${plugin.id}:${action.id}` === id);
            if (match) {
              sourceQuery(
                `${match.buildSql({
                  extensionSchema: schemaInfo?.extensions?.find(
                    (ext) => ext.name === plugin.pgExtensionNames[0],
                  )?.schema,
                  schema: table.schema,
                  table: table.name,
                  column: menu.objectLabel,
                  dataType: menu.dataType,
                  tableKind: table.kind,
                })}\n`,
              );
              return;
            }
          }
          onAction(id);
        } else onAction(id);
      }}
    />
  );
}
