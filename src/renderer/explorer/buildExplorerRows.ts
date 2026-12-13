import type { Dispatch, SetStateAction } from 'react';
import type { ConnectionInfo, ImportedSource, SchemaInfo, TableInfo } from '../../shared/types';
import { quoteIdentifier } from '../editor/completion';
import { indexExplorerSchema } from './explorerTree';
import type { ServerMember } from './explorerServers';
import { catalogTableKey, schemaDetailsLoaded } from './catalogCache';
import {
  columnKey,
  extensionKey,
  routineKey,
  tableKey,
  typeKey,
  type ExplorerSourceItem,
  type TreeRow,
} from './explorerPersistence';
import { findExtensionByName } from '../extensions/registry';

interface BuildExplorerRowsInput {
  profiles: ImportedSource[];
  profileId: string | null;
  connection: ConnectionInfo | null;
  loadingSourceIds?: string[];
  loadingTables: Set<string>;
  loadingSchemas: Set<string>;
  busy: boolean;
  cache: Record<string, SchemaInfo>;
  servers: Map<string, ServerMember>;
  schemaIndices: WeakMap<SchemaInfo, ReturnType<typeof indexExplorerSchema>>;
  expandedSources: Set<string>;
  expandedDatabases: Set<string>;
  expandedSchemas: Set<string>;
  expandedFolders: Set<string>;
  expandedTables: Set<string>;
  filter: string;
  showGroups: boolean;
  closedKey: (serverKey: string) => string;
  toggle: (set: Dispatch<SetStateAction<Set<string>>>, key: string) => void;
  setExpandedSources: Dispatch<SetStateAction<Set<string>>>;
  setExpandedDatabases: Dispatch<SetStateAction<Set<string>>>;
  setExpandedSchemas: Dispatch<SetStateAction<Set<string>>>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  setExpandedTables: Dispatch<SetStateAction<Set<string>>>;
  toggleSource: (id: string) => void;
  onExpandSource: (sourceId: string) => void;
  onOpenTable: (table: TableInfo, sourceId?: string) => void;
  onInsert: (text: string, sourceId?: string) => void;
}

export function buildExplorerRows({
  profiles,
  profileId,
  connection,
  loadingSourceIds,
  loadingTables,
  loadingSchemas,
  busy,
  cache,
  servers,
  schemaIndices,
  expandedSources,
  expandedDatabases,
  expandedSchemas,
  expandedFolders,
  expandedTables,
  filter,
  showGroups,
  closedKey,
  toggle,
  setExpandedSources,
  setExpandedDatabases,
  setExpandedSchemas,
  setExpandedFolders,
  setExpandedTables,
  toggleSource,
  onExpandSource,
  onOpenTable,
  onInsert,
}: BuildExplorerRowsInput) {
  const sources: ExplorerSourceItem[] = profiles.map((profile) => ({
    id: profile.id,
    key: `source:${profile.id}`,
    name: profile.id === profileId && connection ? connection.name : profile.config.name,
    database: profile.config.database,
    active: profile.id === profileId && !!connection,
    profile,
  }));
  if (connection && !sources.some((source) => source.active))
    sources.push({
      id: 'session',
      key: 'source:session',
      name: connection.name,
      database: connection.database,
      active: true,
    });
  const rows: TreeRow[] = [];
  const serverStart = new Map<string, number>();
  const serverSize = new Map<string, number>();
  sources.forEach((source, index) => {
    const id = servers.get(source.id)?.serverId;
    if (id === undefined) return;
    if (!serverStart.has(id)) serverStart.set(id, index);
    serverSize.set(id, (serverSize.get(id) ?? 0) + 1);
  });
  const position = (source: { id: string }, index: number) =>
    serverStart.get(servers.get(source.id)?.serverId ?? '') ?? index;
  const ordered = sources
    .map((source, index) => ({ source, index }))
    .sort((a, b) => position(a.source, a.index) - position(b.source, b.index) || a.index - b.index)
    .map((item) => item.source);
  let shownServer = '';
  for (const source of ordered) {
    const server = servers.get(source.id);
    const serverKey = server ? `server:${server.serverId}` : undefined;
    const metadata = cache[source.id];
    let indexed = metadata && schemaIndices.get(metadata);
    if (metadata && !indexed) {
      indexed = indexExplorerSchema(metadata);
      schemaIndices.set(metadata, indexed);
    }
    const sourceMatches =
      source.name.toLowerCase().includes(filter) || source.database.toLowerCase().includes(filter);
    const schemas = indexed ? [...indexed.keys()] : [];
    if (filter && !sourceMatches && !schemas.length) continue;
    if (server && serverKey && shownServer !== serverKey) {
      shownServer = serverKey;
      rows.push({
        key: serverKey,
        depth: 0,
        label: server.serverName,
        kind: 'server',
        detail: server.host,
        count: `${serverSize.get(server.serverId)}`,
        active: ordered.some(
          (other) => other.active && servers.get(other.id)?.serverId === server.serverId,
        ),
        expanded: !expandedSources.has(closedKey(serverKey)) || !!filter,
        toggle: () => toggle(setExpandedSources, closedKey(serverKey)),
      });
    }
    if (serverKey && expandedSources.has(closedKey(serverKey)) && !filter) continue;
    rows.push({
      key: source.key,
      sourceId: source.id,
      parent: serverKey,
      depth: server ? 1 : 0,
      label: server ? server.label : source.name,
      grouped: !!server,
      kind: 'source',
      profile: source.profile,
      active: source.active,
      loading: loadingSourceIds?.includes(source.id),
      expanded: expandedSources.has(source.id) || !!filter,
      count: metadata ? `${schemas.length}` : undefined,
      toggle: () => toggleSource(source.id),
    });
    if (!expandedSources.has(source.id) && !filter) continue;
    const databaseKey = `${source.key}:database`;
    if (!server)
      rows.push({
        key: databaseKey,
        sourceId: source.id,
        parent: source.key,
        depth: 1,
        label: source.database,
        kind: 'database',
        expanded: expandedDatabases.has(source.id) || !!filter,
        toggle: () => {
          toggle(setExpandedDatabases, source.id);
          if (!metadata && !expandedDatabases.has(source.id) && source.id !== 'session')
            onExpandSource(source.id);
        },
      });
    if (!server && !expandedDatabases.has(source.id) && !filter) continue;
    const extensions = metadata?.extensions ?? [];
    const matchingExtensions = filter
      ? extensions.filter(
          (ext) =>
            sourceMatches ||
            ext.name.toLowerCase().includes(filter) ||
            ext.schema.toLowerCase().includes(filter) ||
            ext.version.toLowerCase().includes(filter),
        )
      : extensions;
    if (matchingExtensions.length) {
      const extFolderKey = `${databaseKey}:folder:extensions`;
      const extFolderStateKey = `${source.id}:extensions`;
      rows.push({
        key: extFolderKey,
        sourceId: source.id,
        parent: server ? source.key : databaseKey,
        depth: 2,
        label: 'extensions',
        kind: 'folder',
        count: `${matchingExtensions.length}`,
        expanded: expandedFolders.has(extFolderStateKey) || !!filter,
        toggle: () => toggle(setExpandedFolders, extFolderStateKey),
      });
      if (expandedFolders.has(extFolderStateKey) || filter) {
        for (const ext of matchingExtensions) {
          const plugin = findExtensionByName(ext.name);
          rows.push({
            key: extensionKey(source.id, ext.name),
            sourceId: source.id,
            schema: ext.schema,
            parent: extFolderKey,
            depth: 3,
            label: ext.name,
            kind: 'extension',
            detail: `${ext.version} · ${ext.schema}`,
            nativeBadge: plugin ? 'Native' : undefined,
            tooltip: plugin
              ? `${plugin.label}: ${plugin.description}`
              : `PostgreSQL extension ${ext.name} (${ext.version}) in schema ${ext.schema}`,
            activate: () => onInsert(quoteIdentifier(ext.name), source.profile?.id),
          });
        }
      }
    }
    for (const schema of schemas) {
      const objects = indexed!.get(schema)!;
      const schemaMatches = sourceMatches || schema.toLowerCase().includes(filter);
      const schemaTables =
        filter && !schemaMatches
          ? objects.tables.filter(
              (table) =>
                `${table.schema}.${table.name}`.toLowerCase().includes(filter) ||
                table.columns.some((column) =>
                  `${table.schema}.${table.name}.${column.name}`.toLowerCase().includes(filter),
                ),
            )
          : objects.tables;
      const schemaRoutines =
        filter && !schemaMatches
          ? objects.routines.filter((routine) =>
              `${routine.schema}.${routine.name}`.toLowerCase().includes(filter),
            )
          : objects.routines;
      const schemaTypes =
        filter && !schemaMatches
          ? objects.types.filter((type) =>
              `${type.schema}.${type.name}`.toLowerCase().includes(filter),
            )
          : objects.types;
      if (
        filter &&
        !schemaMatches &&
        !schemaTables.length &&
        !schemaRoutines.length &&
        !schemaTypes.length
      )
        continue;
      const schemaStateKey = `${source.id}:${schema}`;
      const schemaKey = `${databaseKey}:schema:${schema}`;
      rows.push({
        key: schemaKey,
        sourceId: source.id,
        schema,
        parent: server ? source.key : databaseKey,
        depth: 2,
        label: schema,
        kind: 'schema',
        loading: loadingSchemas.has(schemaStateKey),
        expanded: expandedSchemas.has(schemaStateKey) || !!filter,
        toggle: () => toggle(setExpandedSchemas, schemaStateKey),
      });
      if (!expandedSchemas.has(schemaStateKey) && !filter) continue;
      for (const group of [
        {
          id: 'tables',
          label: 'tables',
          items: schemaTables.filter((table) => !table.kind.includes('view')),
        },
        {
          id: 'views',
          label: 'views',
          items: schemaTables.filter((table) => table.kind === 'view'),
        },
        {
          id: 'materialized',
          label: 'materialized views',
          items: schemaTables.filter((table) => table.kind === 'materialized view'),
        },
      ]) {
        if (group.id !== 'tables' && !group.items.length) continue;
        const folderKey = `${schemaKey}:folder:${group.id}`;
        const folderStateKey = `${source.id}:${schema}:${group.id}`;
        if (showGroups)
          rows.push({
            key: folderKey,
            sourceId: source.id,
            schema,
            parent: schemaKey,
            depth: 3,
            label: group.label,
            kind: 'folder',
            count: `${group.items.length}`,
            expanded: expandedFolders.has(folderStateKey) || !!filter,
            toggle: () => toggle(setExpandedFolders, folderStateKey),
          });
        if (showGroups && !expandedFolders.has(folderStateKey) && !filter) continue;
        for (const table of group.items) {
          const tableName = `${table.schema}.${table.name}`;
          const key = tableKey(source.id, table.schema, table.name);
          const matchingColumns =
            filter && !sourceMatches && !tableName.toLowerCase().includes(filter)
              ? table.columns.filter((column) =>
                  `${tableName}.${column.name}`.toLowerCase().includes(filter),
                )
              : table.columns;
          const searchColumns =
            !!filter &&
            matchingColumns.some(
              (column) =>
                column.name.toLowerCase().includes(filter) ||
                `${tableName}.${column.name}`.toLowerCase().includes(filter),
            );
          rows.push({
            key,
            sourceId: source.id,
            schema,
            parent: showGroups ? folderKey : schemaKey,
            depth: showGroups ? 4 : 3,
            label: table.name,
            kind: 'table',
            table,
            loading: loadingTables.has(`${source.id}:${catalogTableKey(table)}`),
            expanded: expandedTables.has(key) || searchColumns,
            toggle: () => toggle(setExpandedTables, key),
            activate: () => {
              if (!busy) onOpenTable(table, source.profile?.id);
            },
          });
          if (expandedTables.has(key) || searchColumns)
            for (const column of matchingColumns)
              rows.push({
                key: columnKey(source.id, table.schema, table.name, column.name),
                sourceId: source.id,
                schema,
                parent: key,
                depth: showGroups ? 5 : 4,
                label: column.name,
                kind: 'column',
                table,
                primaryKey: column.primaryKey,
                detail: column.dataType,
                dataType: column.dataType,
                activate: () => onInsert(quoteIdentifier(column.name), source.profile?.id),
              });
        }
      }
      const folderKey = `${schemaKey}:folder:routines`;
      const folderStateKey = `${source.id}:${schema}:routines`;
      if (showGroups)
        rows.push({
          key: folderKey,
          sourceId: source.id,
          schema,
          parent: schemaKey,
          depth: 3,
          label: 'routines',
          kind: 'folder',
          count:
            metadata && !schemaDetailsLoaded(metadata, schema) ? '…' : `${schemaRoutines.length}`,
          expanded: expandedFolders.has(folderStateKey) || !!filter,
          toggle: () => toggle(setExpandedFolders, folderStateKey),
        });
      if (!showGroups || expandedFolders.has(folderStateKey) || filter)
        for (const routine of schemaRoutines)
          rows.push({
            key: routineKey(source.id, schema, routine.name, routine.arguments),
            sourceId: source.id,
            schema,
            parent: showGroups ? folderKey : schemaKey,
            depth: showGroups ? 4 : 3,
            label: routine.name,
            kind: 'routine',
            detail: routine.arguments,
            activate: () =>
              onInsert(
                `${quoteIdentifier(routine.schema)}.${quoteIdentifier(routine.name)}(`,
                source.profile?.id,
              ),
          });
      if (schemaTypes.length || (metadata && !schemaDetailsLoaded(metadata, schema))) {
        const typeFolderKey = `${schemaKey}:folder:types`;
        const typeFolderStateKey = `${source.id}:${schema}:types`;
        if (showGroups)
          rows.push({
            key: typeFolderKey,
            sourceId: source.id,
            schema,
            parent: schemaKey,
            depth: 3,
            label: 'types',
            kind: 'folder',
            count:
              metadata && !schemaDetailsLoaded(metadata, schema) ? '…' : `${schemaTypes.length}`,
            expanded: expandedFolders.has(typeFolderStateKey) || !!filter,
            toggle: () => toggle(setExpandedFolders, typeFolderStateKey),
          });
        if (!showGroups || expandedFolders.has(typeFolderStateKey) || filter)
          for (const type of schemaTypes)
            rows.push({
              key: typeKey(source.id, schema, type.name),
              sourceId: source.id,
              schema,
              parent: showGroups ? typeFolderKey : schemaKey,
              depth: showGroups ? 4 : 3,
              label: type.name,
              kind: 'type',
              detail: type.kind,
              activate: () =>
                onInsert(
                  `${quoteIdentifier(type.schema)}.${quoteIdentifier(type.name)}`,
                  source.profile?.id,
                ),
            });
      }
    }
  }
  if (filter)
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (
        (row.kind === 'database' || row.kind === 'source' || row.kind === 'server') &&
        !`${row.label} ${row.profile?.config.name ?? ''}`.toLowerCase().includes(filter) &&
        (!rows[index + 1] || rows[index + 1].depth <= row.depth)
      )
        rows.splice(index, 1);
    }
  return {
    sources,
    rows,
    rowByKey: new Map(rows.map((row, index) => [row.key, { row, index }])),
  };
}
