import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Braces, ChevronsDown, ChevronsUp, ChevronDown, ChevronRight, FilePlus2, ListFilter, LoaderCircle, Minus, MoreHorizontal, Play, PlugZap, Plus, Search, Server, Type } from 'lucide-react';
import type { ConnectionInfo, ImportedSource, SchemaInfo, TableInfo, DdlScope, CatalogLoadRequest } from '../shared/types';
import { ContextMenu } from './Menus';
import { quoteIdentifier } from './completion';
import { ColumnIcon as Columns3, DatabaseIcon as Database, FolderIcon as Folder, PrimaryKeyIcon as KeyRound, SchemaIcon as Layers3, RefreshIcon as RefreshCw, SettingsIcon as Settings2, TableIcon as Table2 } from './DatabaseIcons';
import { explorerWindow, indexExplorerSchema, parseExplorerTreeState } from './explorerTree';
import { groupSourcesByServer, type ServerMember } from './explorerServers';
import { catalogTableKey, missingCatalogDetails, schemaDetailsLoaded, tableDetailsLoaded } from './catalogCache';
import './explorer.css';

export interface ExplorerReveal { requestId: number; sourceId: string; schema: string; table?: string; column?: string; routine?: { name: string; arguments: string }; type?: string }

interface Props {
  viewMenu: ReactNode;
  reveal?: ExplorerReveal | null;
  connection: ConnectionInfo | null;
  profileId: string | null;
  profiles: ImportedSource[];
  metadata: SchemaInfo | null;
  sourceMetadata?: Record<string, SchemaInfo>;
  loadingSourceIds?: string[];
  sourceErrors?: Record<string, string>;
  catalogLoading?: { sourceId: string; request: CatalogLoadRequest }[];
  onLoadCatalog?(sourceId: string, request: CatalogLoadRequest): void;
  onBackup?(sourceId: string, scope: DdlScope): void;
  onRestore?(sourceId: string): void;
  restoreBlocked?: boolean;
  onExportDdl?(sourceId: string, scope: DdlScope): void;
  onDesignTable?(sourceId: string, schema: string, table?: string): void;
  onCompareSchemas?(sourceId: string): void;
  onDuplicateSource?(sourceId: string): void;
  onExpandSource?(sourceId: string): void;
  onConnectSource?(sourceId: string): void;
  onRefreshSource?(sourceId: string): void;
  onDisconnectSource?(sourceId: string): void;
  onRefreshObject?(table: TableInfo, sourceId?: string): void;
  refreshing: boolean;
  busy: boolean;
  projectName?: string;
  projectId?: string;
  onHide?(): void;
  onManage(profile?: ImportedSource): void;
  onRenameProfile?(profileId: string): void;
  onAction(id: string): void;
  onCopy(text: string): void;
  onQuery(text: string, sourceId?: string): void;
  onOpenTable(table: TableInfo, sourceId?: string): void;
  onInsert(text: string, sourceId?: string): void;
}
type TreeRow = {
  key: string; parent?: string; depth: number; label: string; kind: 'server' | 'source' | 'database' | 'schema' | 'folder' | 'table' | 'column' | 'routine' | 'type';
  sourceId?: string; schema?: string; loading?: boolean; expanded?: boolean; count?: string; detail?: string; primaryKey?: boolean; active?: boolean; grouped?: boolean; table?: TableInfo; profile?: ImportedSource;
  toggle?(): void; activate?(): void;
};
type ExplorerMenu = { x: number; y: number; kind: 'object' | 'source' | 'view' | 'header' | 'new'; table?: TableInfo; profile?: ImportedSource; source?: boolean; sourceId?: string; objectKind?: TreeRow['kind']; objectLabel?: string; schema?: string; reference?: string; renameId?: string };
type ExplorerView = { groups: boolean; columnTypes: boolean; toolbar: boolean; servers: boolean };
function schemaNames(info: SchemaInfo): string[] { return [...new Set([...info.schemas, ...info.tables.map(table => table.schema), ...info.routines.map(routine => routine.schema), ...(info.types?.map(type => type.schema) ?? [])])]; }
function tableKey(sourceId: string, schema: string, name: string) { return `${sourceId}:table:${encodeURIComponent(JSON.stringify([schema, name]))}`; }
function columnKey(sourceId: string, schema: string, table: string, name: string) { return `${sourceId}:column:${encodeURIComponent(JSON.stringify([schema, table, name]))}`; }
function routineKey(sourceId: string, schema: string, name: string, arguments_: string) { return `${sourceId}:routine:${JSON.stringify([schema, name, arguments_])}`; }
function typeKey(sourceId: string, schema: string, name: string) { return `${sourceId}:type:${JSON.stringify([schema, name])}`; }
function treeStorageKey(projectId: string) { return `birdsql.explorer.tree.v1:${projectId}`; }
function readTree(projectId?: string) {
  try { return parseExplorerTreeState(projectId ? localStorage.getItem(treeStorageKey(projectId)) : null); } catch { return parseExplorerTreeState(null); }
}
function viewStorageKey(projectId: string) { return `birdsql.explorer.view.v1:${projectId}`; }
function readView(projectId?: string): ExplorerView {
  const fallback = { groups: true, columnTypes: true, toolbar: true, servers: true };
  if (!projectId) return fallback;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(viewStorageKey(projectId)) ?? 'null');
    if (!value || typeof value !== 'object') return fallback;
    const candidate = value as Partial<ExplorerView>;
    return { groups: typeof candidate.groups === 'boolean' ? candidate.groups : true, columnTypes: typeof candidate.columnTypes === 'boolean' ? candidate.columnTypes : true, toolbar: typeof candidate.toolbar === 'boolean' ? candidate.toolbar : true, servers: typeof candidate.servers === 'boolean' ? candidate.servers : true };
  } catch { return fallback; }
}

export function DatabaseExplorer(props: Props) {
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState<'focus' | 'select' | null>(null);
  const [view, setView] = useState(() => readView(props.projectId));
  const { groups: showGroups, columnTypes: showColumnTypes, toolbar: showToolbar, servers: showServers } = view;
  const [initialTree] = useState(() => readTree(props.projectId));
  const [expandedSources, setExpandedSources] = useState<Set<string>>(() => new Set(initialTree.sources));
  const [expandedDatabases, setExpandedDatabases] = useState<Set<string>>(() => new Set(initialTree.databases));
  const [expandedSchemas, setExpandedSchemas] = useState<Set<string>>(() => new Set(initialTree.schemas));
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set(initialTree.folders));
  const [expandedTables, setExpandedTables] = useState<Set<string>>(() => new Set(initialTree.tables));
  const [selected, setSelected] = useState(initialTree.selection[0] ?? '');
  const [viewport, setViewport] = useState({ top: initialTree.scrollTop, height: 800 });
  const [menu, setMenu] = useState<ExplorerMenu | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const initializedSources = useRef(new Set(initialTree.initialized));
  const expandAllSources = useRef(new Set<string>());
  const rowParents = useRef(new Map<string, string | undefined>(initialTree.selection.map((key, index) => [key, initialTree.selection[index + 1]])));
  const latestProps = useRef(props);
  latestProps.current = props;
  const scrollPosition = useRef(initialTree.scrollTop);
  const scrollRestored = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistedTree = useRef(initialTree);
  const schemaIndices = useRef(new WeakMap<SchemaInfo, ReturnType<typeof indexExplorerSchema>>());
  const treeHadFocus = useRef(false);
  const beforeSearch = useRef('');
  const handledReveal = useRef('');
  const pendingReveal = useRef<string | null>(null);
  useEffect(() => {
    if (!props.projectId) return;
    try { localStorage.setItem(viewStorageKey(props.projectId), JSON.stringify(view)); } catch { return; }
  }, [props.projectId, view]);
  const cache = useMemo(() => {
    const value: Record<string, SchemaInfo> = { ...props.sourceMetadata };
    if (props.metadata && props.profileId && props.connection && !value[props.profileId]) value[props.profileId] = props.metadata;
    if (props.metadata && props.connection && !props.profileId) value.session = props.metadata;
    return value;
  }, [props.sourceMetadata, props.metadata, props.profileId, props.connection]);
  const servers = useMemo(() => showServers ? groupSourcesByServer(props.profiles) : new Map<string, ServerMember>(), [props.profiles, showServers]);
  const serverKeys = (sourceId?: string | null) => { const server = sourceId ? servers.get(sourceId) : undefined; return server ? [`server:${server.serverId}`] : []; };
  const closedKey = (serverKey: string) => `closed:${serverKey}`;
  const openServers = (keys: string[]) => setExpandedSources(previous => keys.some(key => previous.has(closedKey(key))) ? new Set([...previous].filter(item => !keys.some(key => item === closedKey(key)))) : previous);
  const activeServerKey = props.connection ? serverKeys(props.profileId)[0] : undefined;
  useEffect(() => {
    if (activeServerKey) openServers([activeServerKey]);
  }, [activeServerKey]);
  useEffect(() => {
    const additions = Object.entries(cache).filter(([id]) => !initializedSources.current.has(id));
    if (!additions.length) return;
    for (const [id] of additions) initializedSources.current.add(id);
    setExpandedDatabases(previous => new Set([...previous, ...additions.map(([id]) => id)]));
    setExpandedSchemas(previous => new Set([...previous, ...additions.flatMap(([id, info]) => (expandAllSources.current.has(id) ? schemaNames(info) : info.searchPath).map(schema => `${id}:${schema}`))]));
    setExpandedFolders(previous => new Set([...previous, ...additions.flatMap(([id, info]) => (expandAllSources.current.has(id) ? schemaNames(info) : info.searchPath).flatMap(schema => (expandAllSources.current.has(id) ? ['tables', 'views', 'materialized', 'routines', 'types'] : ['tables', 'views', 'materialized']).map(group => `${id}:${schema}:${group}`)))]));
    const complete = additions.filter(([id]) => expandAllSources.current.has(id));
    if (complete.length) setExpandedTables(previous => new Set([...previous, ...complete.flatMap(([id, info]) => info.tables.map(table => tableKey(id, table.schema, table.name)))]));
    if (props.connection && additions.some(([id]) => id === (props.profileId ?? 'session'))) setExpandedSources(previous => new Set([...previous, props.profileId ?? 'session']));
  });
  useEffect(() => {
    for (const [sourceId, info] of Object.entries(cache)) {
      if (!expandedSources.has(sourceId) || (!servers.has(sourceId) && !expandedDatabases.has(sourceId)) || !info.catalog) continue;
      if (info.catalog.stale) { if (sourceId !== 'session') latestProps.current.onExpandSource?.(sourceId); continue; }
      if (info.catalog.complete) continue;
      const tables = info.tables.filter(table => expandedTables.has(tableKey(sourceId, table.schema, table.name)));
      const schemas = schemaNames(info).filter(schema => expandedSchemas.has(`${sourceId}:${schema}`));
      const request = missingCatalogDetails(info, tables, schemas);
      if (request) latestProps.current.onLoadCatalog?.(sourceId, request);
    }
  }, [cache, servers, expandedSources, expandedDatabases, expandedSchemas, expandedTables]);
  const loadingTables = new Set(props.catalogLoading?.flatMap(item => item.request.mode === 'details' ? item.request.tables.map(table => `${item.sourceId}:${catalogTableKey(table)}`) : []) ?? []);
  const loadingSchemas = new Set(props.catalogLoading?.flatMap(item => item.request.mode === 'details' ? item.request.schemas.map(schema => `${item.sourceId}:${schema}`) : []) ?? []);
  function toggle(set: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) {
    set(previous => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  }
  function toggleSource(id: string) {
    const opening = !expandedSources.has(id);
    toggle(setExpandedSources, id);
    if (opening && (!cache[id] || cache[id].catalog?.stale) && id !== 'session') latestProps.current.onExpandSource?.(id);
  }
  function query(text: string, sourceId = props.profileId ?? undefined) { props.onQuery(text, sourceId); }
  function refreshSource(sourceId?: string) {
    if (sourceId && sourceId !== 'session' && props.onRefreshSource) props.onRefreshSource(sourceId);
    else props.onAction('tools.refreshSchema');
  }
  function disconnectSource(sourceId?: string) {
    if (sourceId && sourceId !== 'session' && props.onDisconnectSource) props.onDisconnectSource(sourceId);
    else props.onAction('tools.disconnect');
  }
  function expandAll() {
    expandAllSources.current = new Set(sources.map(source => source.id));
    setExpandedSources(new Set(sources.map(source => source.id)));
    setExpandedDatabases(new Set(sources.map(source => source.id)));
    setExpandedSchemas(new Set(Object.entries(cache).flatMap(([id, info]) => schemaNames(info).map(schema => `${id}:${schema}`))));
    setExpandedFolders(new Set(Object.entries(cache).flatMap(([id, info]) => schemaNames(info).flatMap(schema => ['tables', 'views', 'materialized', 'routines', 'types'].map(group => `${id}:${schema}:${group}`)))));
    setExpandedTables(new Set(Object.entries(cache).flatMap(([id, info]) => info.tables.map(table => tableKey(id, table.schema, table.name)))));
    for (const source of sources) if (!cache[source.id] && source.id !== 'session') props.onExpandSource?.(source.id);
  }
  function collapseAll() { expandAllSources.current.clear(); setExpandedSources(new Set(sources.flatMap(source => serverKeys(source.id)).map(closedKey))); setExpandedDatabases(new Set()); setExpandedSchemas(new Set()); setExpandedFolders(new Set()); setExpandedTables(new Set()); }
  function popup(event: React.MouseEvent<HTMLButtonElement>, kind: ExplorerMenu['kind']) {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 2, kind });
  }
  function beginSearch(value = '', selectAll = false) {
    if (!showSearch) beforeSearch.current = selected;
    setShowSearch(true);
    setSearch(value);
    setSearchFocusRequest(selectAll ? 'select' : 'focus');
  }
  function dismissSearch() {
    const target = rowByKey.get(selected)?.row ?? rowByKey.get(beforeSearch.current)?.row;
    if (target && target.key !== beforeSearch.current) {
      const ancestors: TreeRow[] = [];
      let parent = target.parent;
      while (parent) {
        const row = rowByKey.get(parent)?.row;
        if (!row) break;
        ancestors.push(row);
        parent = row.parent;
      }
      setExpandedSources(previous => new Set([...previous, ...ancestors.filter(row => row.kind === 'source').map(row => row.sourceId!)]));
      openServers(ancestors.filter(row => row.kind === 'server').map(row => row.key));
      setExpandedDatabases(previous => new Set([...previous, ...ancestors.filter(row => row.kind === 'database').map(row => row.sourceId!)]));
      setExpandedSchemas(previous => new Set([...previous, ...ancestors.filter(row => row.kind === 'schema').map(row => `${row.sourceId}:${row.schema}`)]));
      setExpandedFolders(previous => new Set([...previous, ...ancestors.filter(row => row.kind === 'folder').map(row => `${row.sourceId}:${row.schema}:${row.key.slice(row.key.lastIndexOf(':') + 1)}`)]));
      setExpandedTables(previous => new Set([...previous, ...ancestors.filter(row => row.kind === 'table').map(row => row.key)]));
    }
    setSearch('');
    setShowSearch(false);
    setSearchFocusRequest(null);
    if (target) focusRow(target.key);
    else if (beforeSearch.current) focusRow(beforeSearch.current);
    else requestAnimationFrame(() => tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus());
  }
  useEffect(() => {
    setMenu(previous => {
      if (!previous?.table || !previous.sourceId) return previous;
      const table = cache[previous.sourceId]?.tables.find(table => table.schema === previous.table!.schema && table.name === previous.table!.name);
      return table && table !== previous.table ? { ...previous, table } : previous;
    });
  }, [cache]);
  const menuDetailsReady = !menu?.table || !menu.sourceId || !cache[menu.sourceId] || tableDetailsLoaded(cache[menu.sourceId], menu.table);
  const filter = showSearch ? search.trim().toLowerCase() : '';
  const { sources, rows, rowByKey } = useMemo(() => {
    const sources: { id: string; key: string; name: string; database: string; active: boolean; profile?: ImportedSource }[] = props.profiles.map(profile => ({ id: profile.id, key: `source:${profile.id}`, name: profile.id === props.profileId && props.connection ? props.connection.name : profile.config.name, database: profile.config.database, active: profile.id === props.profileId && !!props.connection, profile }));
    if (props.connection && !sources.some(source => source.active)) sources.push({ id: 'session', key: 'source:session', name: props.connection.name, database: props.connection.database, active: true });
    const rows: TreeRow[] = [];
    const serverStart = new Map<string, number>();
    const serverSize = new Map<string, number>();
    sources.forEach((source, index) => { const id = servers.get(source.id)?.serverId; if (id === undefined) return; if (!serverStart.has(id)) serverStart.set(id, index); serverSize.set(id, (serverSize.get(id) ?? 0) + 1); });
    const position = (source: { id: string }, index: number) => serverStart.get(servers.get(source.id)?.serverId ?? '') ?? index;
    const ordered = sources.map((source, index) => ({ source, index })).sort((a, b) => position(a.source, a.index) - position(b.source, b.index) || a.index - b.index).map(item => item.source);
    let shownServer = '';
    for (const source of ordered) {
      const server = servers.get(source.id);
      const serverKey = server ? `server:${server.serverId}` : undefined;
      const metadata = cache[source.id];
      let indexed = metadata && schemaIndices.current.get(metadata);
      if (metadata && !indexed) { indexed = indexExplorerSchema(metadata); schemaIndices.current.set(metadata, indexed); }
      const sourceMatches = source.name.toLowerCase().includes(filter) || source.database.toLowerCase().includes(filter);
      const schemas = indexed ? [...indexed.keys()] : [];
      if (filter && !sourceMatches && !schemas.length) continue;
      if (server && serverKey && shownServer !== serverKey) {
        shownServer = serverKey;
        rows.push({ key: serverKey, depth: 0, label: server.serverName, kind: 'server', detail: server.host, count: `${serverSize.get(server.serverId)}`, active: ordered.some(other => other.active && servers.get(other.id)?.serverId === server.serverId), expanded: !expandedSources.has(closedKey(serverKey)) || !!filter, toggle: () => toggle(setExpandedSources, closedKey(serverKey)) });
      }
      if (serverKey && expandedSources.has(closedKey(serverKey)) && !filter) continue;
      rows.push({ key: source.key, sourceId: source.id, parent: serverKey, depth: server ? 1 : 0, label: server ? server.label : source.name, grouped: !!server, kind: 'source', profile: source.profile, active: source.active, loading: props.loadingSourceIds?.includes(source.id), expanded: expandedSources.has(source.id) || !!filter, count: metadata ? `${schemas.length}` : undefined, toggle: () => toggleSource(source.id) });
      if (!expandedSources.has(source.id) && !filter) continue;
      const databaseKey = `${source.key}:database`;
      if (!server) rows.push({ key: databaseKey, sourceId: source.id, parent: source.key, depth: 1, label: source.database, kind: 'database', expanded: expandedDatabases.has(source.id) || !!filter, toggle: () => { toggle(setExpandedDatabases, source.id); if (!metadata && !expandedDatabases.has(source.id) && source.id !== 'session') latestProps.current.onExpandSource?.(source.id); } });
      if (!server && !expandedDatabases.has(source.id) && !filter) continue;
      for (const schema of schemas) {
        const objects = indexed!.get(schema)!;
        const schemaMatches = sourceMatches || schema.toLowerCase().includes(filter);
        const schemaTables = filter && !schemaMatches ? objects.tables.filter(table => `${table.schema}.${table.name}`.toLowerCase().includes(filter) || table.columns.some(column => `${table.schema}.${table.name}.${column.name}`.toLowerCase().includes(filter))) : objects.tables;
        const schemaRoutines = filter && !schemaMatches ? objects.routines.filter(routine => `${routine.schema}.${routine.name}`.toLowerCase().includes(filter)) : objects.routines;
        const schemaTypes = filter && !schemaMatches ? objects.types.filter(type => `${type.schema}.${type.name}`.toLowerCase().includes(filter)) : objects.types;
        if (filter && !schemaMatches && !schemaTables.length && !schemaRoutines.length && !schemaTypes.length) continue;
        const schemaStateKey = `${source.id}:${schema}`;
        const schemaKey = `${databaseKey}:schema:${schema}`;
        rows.push({ key: schemaKey, sourceId: source.id, schema, parent: server ? source.key : databaseKey, depth: 2, label: schema, kind: 'schema', loading: loadingSchemas.has(schemaStateKey), expanded: expandedSchemas.has(schemaStateKey) || !!filter, toggle: () => toggle(setExpandedSchemas, schemaStateKey) });
        if (!expandedSchemas.has(schemaStateKey) && !filter) continue;
        for (const group of [{ id: 'tables', label: 'tables', items: schemaTables.filter(table => !table.kind.includes('view')) }, { id: 'views', label: 'views', items: schemaTables.filter(table => table.kind === 'view') }, { id: 'materialized', label: 'materialized views', items: schemaTables.filter(table => table.kind === 'materialized view') }]) {
          if (group.id !== 'tables' && !group.items.length) continue;
          const folderKey = `${schemaKey}:folder:${group.id}`;
          const folderStateKey = `${source.id}:${schema}:${group.id}`;
          if (showGroups) rows.push({ key: folderKey, sourceId: source.id, schema, parent: schemaKey, depth: 3, label: group.label, kind: 'folder', count: `${group.items.length}`, expanded: expandedFolders.has(folderStateKey) || !!filter, toggle: () => toggle(setExpandedFolders, folderStateKey) });
          if (showGroups && !expandedFolders.has(folderStateKey) && !filter) continue;
          for (const table of group.items) {
            const tableName = `${table.schema}.${table.name}`;
            const key = tableKey(source.id, table.schema, table.name);
            const matchingColumns = filter && !sourceMatches && !tableName.toLowerCase().includes(filter) ? table.columns.filter(column => `${tableName}.${column.name}`.toLowerCase().includes(filter)) : table.columns;
            const searchColumns = !!filter && matchingColumns.some(column => column.name.toLowerCase().includes(filter) || `${tableName}.${column.name}`.toLowerCase().includes(filter));
            rows.push({ key, sourceId: source.id, schema, parent: showGroups ? folderKey : schemaKey, depth: showGroups ? 4 : 3, label: table.name, kind: 'table', table, loading: loadingTables.has(`${source.id}:${catalogTableKey(table)}`), expanded: expandedTables.has(key) || searchColumns, toggle: () => toggle(setExpandedTables, key), activate: () => { if (!props.busy) latestProps.current.onOpenTable(table, source.profile?.id); } });
            if (expandedTables.has(key) || searchColumns) for (const column of matchingColumns) rows.push({ key: columnKey(source.id, table.schema, table.name, column.name), sourceId: source.id, schema, parent: key, depth: showGroups ? 5 : 4, label: column.name, kind: 'column', table, primaryKey: column.primaryKey, detail: column.dataType, activate: () => latestProps.current.onInsert(quoteIdentifier(column.name), source.profile?.id) });
          }
        }
        const folderKey = `${schemaKey}:folder:routines`;
        const folderStateKey = `${source.id}:${schema}:routines`;
        if (showGroups) rows.push({ key: folderKey, sourceId: source.id, schema, parent: schemaKey, depth: 3, label: 'routines', kind: 'folder', count: metadata && !schemaDetailsLoaded(metadata, schema) ? '…' : `${schemaRoutines.length}`, expanded: expandedFolders.has(folderStateKey) || !!filter, toggle: () => toggle(setExpandedFolders, folderStateKey) });
        if (!showGroups || expandedFolders.has(folderStateKey) || filter) for (const routine of schemaRoutines) rows.push({ key: routineKey(source.id, schema, routine.name, routine.arguments), sourceId: source.id, schema, parent: showGroups ? folderKey : schemaKey, depth: showGroups ? 4 : 3, label: routine.name, kind: 'routine', detail: routine.arguments, activate: () => latestProps.current.onInsert(`${quoteIdentifier(routine.schema)}.${quoteIdentifier(routine.name)}(`, source.profile?.id) });
        if (schemaTypes.length || metadata && !schemaDetailsLoaded(metadata, schema)) {
          const typeFolderKey = `${schemaKey}:folder:types`;
          const typeFolderStateKey = `${source.id}:${schema}:types`;
          if (showGroups) rows.push({ key: typeFolderKey, sourceId: source.id, schema, parent: schemaKey, depth: 3, label: 'types', kind: 'folder', count: metadata && !schemaDetailsLoaded(metadata, schema) ? '…' : `${schemaTypes.length}`, expanded: expandedFolders.has(typeFolderStateKey) || !!filter, toggle: () => toggle(setExpandedFolders, typeFolderStateKey) });
          if (!showGroups || expandedFolders.has(typeFolderStateKey) || filter) for (const type of schemaTypes) rows.push({ key: typeKey(source.id, schema, type.name), sourceId: source.id, schema, parent: showGroups ? typeFolderKey : schemaKey, depth: showGroups ? 4 : 3, label: type.name, kind: 'type', detail: type.kind, activate: () => latestProps.current.onInsert(`${quoteIdentifier(type.schema)}.${quoteIdentifier(type.name)}`, source.profile?.id) });
        }
      }
    }
    if (filter) for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if ((row.kind === 'database' || row.kind === 'source' || row.kind === 'server') && !`${row.label} ${row.profile?.config.name ?? ''}`.toLowerCase().includes(filter) && (!rows[index + 1] || rows[index + 1].depth <= row.depth)) rows.splice(index, 1);
    }
    return { sources, rows, rowByKey: new Map(rows.map((row, index) => [row.key, { row, index }])) };
  }, [props.profiles, props.profileId, props.connection, props.loadingSourceIds, props.catalogLoading, props.busy, cache, servers, expandedSources, expandedDatabases, expandedSchemas, expandedFolders, expandedTables, filter, showGroups]);
  useEffect(() => {
    const request = props.reveal;
    const identity = request ? `${props.projectId ?? ''}:${request.requestId}` : '';
    if (!request || identity === handledReveal.current) return;
    const metadata = cache[request.sourceId];
    if (!metadata || !sources.some(source => source.id === request.sourceId) || !schemaNames(metadata).includes(request.schema)) return;
    const sourceKey = `source:${request.sourceId}`;
    const schemaKey = `${sourceKey}:database:schema:${request.schema}`;
    let key = schemaKey;
    let group: string | null = null;
    if (request.table !== undefined) {
      const table = metadata.tables.find(table => table.schema === request.schema && table.name === request.table);
      if (!table || request.column !== undefined && !table.columns.some(column => column.name === request.column)) return;
      const tableIdentity = tableKey(request.sourceId, table.schema, table.name);
      key = tableIdentity;
      group = table.kind === 'materialized view' ? 'materialized' : table.kind.includes('view') ? 'views' : 'tables';
      if (request.column !== undefined) { setExpandedTables(previous => new Set([...previous, tableIdentity])); key = columnKey(request.sourceId, table.schema, table.name, request.column); }
    } else if (request.routine) {
      const routine = metadata.routines.find(routine => routine.schema === request.schema && routine.name === request.routine!.name && routine.arguments === request.routine!.arguments);
      if (!routine) return;
      key = routineKey(request.sourceId, request.schema, routine.name, routine.arguments); group = 'routines';
    } else if (request.type !== undefined) {
      if (!metadata.types?.some(type => type.schema === request.schema && type.name === request.type)) return;
      key = typeKey(request.sourceId, request.schema, request.type); group = 'types';
    } else if (request.column !== undefined) return;
    handledReveal.current = identity;
    pendingReveal.current = key;
    setSearch(''); setShowSearch(false); setSearchFocusRequest(null); setMenu(null); setSelected(key);
    setExpandedSources(previous => new Set([...previous, request.sourceId]));
    openServers(serverKeys(request.sourceId));
    setExpandedDatabases(previous => new Set([...previous, request.sourceId]));
    setExpandedSchemas(previous => new Set([...previous, `${request.sourceId}:${request.schema}`]));
    if (group) setExpandedFolders(previous => new Set([...previous, `${request.sourceId}:${request.schema}:${group}`]));
  });
  function scrollToRow(key: string) {
    const index = rowByKey.get(key)?.index;
    const element = tree.current;
    if (index === undefined || !element) return;
    const top = offsets[index] + 4;
    const bottom = offsets[index + 1] + 4;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = Math.max(0, bottom - element.clientHeight);
    scrollPosition.current = element.scrollTop;
    setViewport({ top: element.scrollTop, height: element.clientHeight });
  }
  function focusRow(key: string) {
    pendingReveal.current = key;
    setSelected(key);
    scrollToRow(key);
  }
  function reference(row: TreeRow) {
    if (row.kind === 'source' || row.kind === 'server') return row.label;
    if (row.kind === 'column' && row.table) return `${quoteIdentifier(row.table.schema)}.${quoteIdentifier(row.table.name)}.${quoteIdentifier(row.label)}`;
    if (row.table) return `${quoteIdentifier(row.table.schema)}.${quoteIdentifier(row.table.name)}`;
    if ((row.kind === 'routine' || row.kind === 'type') && row.schema) return `${quoteIdentifier(row.schema)}.${quoteIdentifier(row.label)}`;
    return quoteIdentifier(row.kind === 'folder' ? row.schema ?? row.label : row.label);
  }
  function rowMenu(row: TreeRow, x: number, y: number) {
    if (row.kind === 'server') { setSelected(row.key); return; }
    if (row.table && row.sourceId && cache[row.sourceId]) { const request = missingCatalogDetails(cache[row.sourceId], [row.table]); if (request) props.onLoadCatalog?.(row.sourceId, request); }
    const source = sources.find(source => source.id === row.sourceId);
    setSelected(row.key);
    Array.from(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []).find(element => element.dataset.key === row.key)?.focus();
    setMenu({ x, y, kind: row.kind === 'source' ? 'source' : 'object', table: row.table, profile: source?.profile, source: source?.active, sourceId: row.sourceId, objectKind: row.kind, objectLabel: row.label, schema: row.schema, reference: reference(row), renameId: row.kind === 'source' ? row.profile?.id : undefined });
  }
  function navigate(event: React.KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      focusRow(rows[next].key);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (row.expanded === false) row.toggle?.(); else if (rows[index + 1]?.parent === row.key) focusRow(rows[index + 1].key);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.expanded) row.toggle?.(); else if (row.parent) focusRow(row.parent);
    } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      rowMenu(row, rect.left + 20, rect.bottom);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && row.kind !== 'folder') { event.preventDefault(); props.onCopy(reference(row)); }
    else if (event.key === 'F4' && row.kind === 'table' && row.table) { event.preventDefault(); if (!props.busy) props.onOpenTable(row.table, row.sourceId === 'session' ? undefined : row.sourceId); }
    else if (event.key === 'Escape' && event.shiftKey && props.onHide) { event.preventDefault(); props.onHide(); }
    else if (event.key === 'Enter') { event.preventDefault(); if (row.activate) row.activate(); else row.toggle?.(); }
    else if (event.key === 'Escape' && showSearch) { event.preventDefault(); event.stopPropagation(); dismissSearch(); }
    else if (event.key === ' ') { event.preventDefault(); row.toggle?.(); }
    else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); beginSearch(showSearch ? search + event.key : event.key); }
  }
  let visibleSelected = selected;
  const visited = new Set<string>();
  while (visibleSelected && !rowByKey.has(visibleSelected) && !visited.has(visibleSelected)) {
    visited.add(visibleSelected);
    visibleSelected = rowParents.current.get(visibleSelected) ?? '';
  }
  if (!visibleSelected && selected) visibleSelected = rows[0]?.key ?? '';
  const virtualized = rows.length > 200;
  const { offsets, positions } = useMemo(() => {
    const offsets = [0];
    const counts = new Map<string | undefined, number>();
    const positions = rows.map(row => {
      const position = (counts.get(row.parent) ?? 0) + 1;
      counts.set(row.parent, position);
      offsets.push(offsets[offsets.length - 1] + 24 + (row.kind === 'source' && row.sourceId && props.sourceErrors?.[row.sourceId] ? 60 : 0));
      return { position, size: 0 };
    });
    rows.forEach((row, index) => { positions[index].size = counts.get(row.parent)!; });
    return { offsets, positions };
  }, [rows, props.sourceErrors]);
  const visibleIndices = virtualized ? explorerWindow(offsets, viewport.top, viewport.height, [rowByKey.get(visibleSelected)?.index ?? 0]) : rows.map((_, index) => index);
  useLayoutEffect(() => {
    const element = tree.current;
    if (!element) return;
    const measure = () => setViewport({ top: element.scrollTop, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { for (const row of rows) rowParents.current.set(row.key, row.parent); }, [rows]);
  useLayoutEffect(() => {
    if (!scrollRestored.current && rows.length && tree.current) { tree.current.scrollTop = scrollPosition.current; setViewport({ top: tree.current.scrollTop, height: tree.current.clientHeight }); scrollRestored.current = true; }
    if (treeHadFocus.current && document.activeElement === document.body) {
      const element = Array.from(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []).find(element => element.dataset.key === visibleSelected);
      element?.focus();
    }
    if (pendingReveal.current) {
      scrollToRow(pendingReveal.current);
      const element = Array.from(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []).find(element => element.dataset.key === pendingReveal.current);
      if (element) { pendingReveal.current = null; element.focus(); element.scrollIntoView({ block: 'nearest' }); }
    }
  });
  useLayoutEffect(() => {
    const input = searchInput.current;
    if (!showSearch || !searchFocusRequest || !input) return;
    setSearchFocusRequest(null);
    input.focus();
    if (searchFocusRequest === 'select') input.select();
  }, [showSearch, searchFocusRequest]);
  function saveTree() {
    if (!props.projectId) return;
    try { localStorage.setItem(treeStorageKey(props.projectId), JSON.stringify({ ...persistedTree.current, scrollTop: tree.current?.scrollTop ?? scrollPosition.current })); } catch { return; }
  }
  useEffect(() => {
    const selection: string[] = [];
    let key: string | undefined = selected;
    while (key && !selection.includes(key)) { selection.push(key); key = rowParents.current.get(key); }
    persistedTree.current = { sources: [...expandedSources], databases: [...expandedDatabases], schemas: [...expandedSchemas], folders: [...expandedFolders], tables: [...expandedTables], initialized: [...initializedSources.current], selection, scrollTop: scrollPosition.current };
    saveTree();
  }, [props.projectId, expandedSources, expandedDatabases, expandedSchemas, expandedFolders, expandedTables, selected, cache]);
  useEffect(() => {
    window.addEventListener('pagehide', saveTree);
    return () => { window.removeEventListener('pagehide', saveTree); if (saveTimer.current) clearTimeout(saveTimer.current); saveTree(); };
  }, [props.projectId]);
  const selectedRow = rowByKey.get(visibleSelected)?.row;
  const hasSelectedRow = !!selectedRow;
  const selectedSource = sources.find(source => source.id === selectedRow?.sourceId) ?? sources.find(source => source.active);
  const selectedProfile = selectedSource?.profile;
  const selectedSchema = selectedRow?.schema ?? (selectedSource ? cache[selectedSource.id]?.searchPath[0] : undefined) ?? 'public';
  useEffect(() => {
    const listener = (event: Event) => {
      if (!(event instanceof CustomEvent) || !tree.current?.contains(document.activeElement)) return;
      const detail = event.detail as { command: string; handled: boolean };
      if (!detail || typeof detail.command !== 'string' || !detail.command.startsWith('edit.')) return;
      if (detail.command === 'edit.copy' && selectedRow && selectedRow.kind !== 'folder') props.onCopy(reference(selectedRow));
      else if (detail.command === 'edit.find') beginSearch(showSearch ? search : '', true);
      detail.handled = true;
    };
    window.addEventListener('birdsql-explorer-command', listener);
    return () => window.removeEventListener('birdsql-explorer-command', listener);
  });
  const viewEntries = [{ id: 'view.servers', label: 'Group Data Sources by Server', checked: showServers }, { id: 'view.groups', label: 'Group Schema Objects', checked: showGroups }, { id: 'view.types', label: 'Show Column Types', checked: showColumnTypes }, { id: 'view.search', label: 'Show Search Field', checked: showSearch }];
  return <div className="database-explorer">
    <div className="explorer-heading" onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, kind: 'header' }); }}>{props.viewMenu}<div><button className="icon-button explorer-search-trigger" aria-label="Search database objects" title="Search database objects" onClick={() => beginSearch(showSearch ? search : '')}><Search size={15} /></button><button className="icon-button" aria-label="Expand all database objects" title="Expand All" onClick={expandAll}><ChevronsDown size={15} /></button><button className="icon-button" aria-label="Collapse all database objects" title="Collapse All" onClick={collapseAll}><ChevronsUp size={15} /></button><button className="icon-button" aria-label="Database Explorer options" title="Options" aria-haspopup="menu" onClick={event => popup(event, 'header')}><MoreHorizontal size={16} /></button>{props.onHide && <button className="icon-button" aria-label="Hide Database Explorer" title="Hide Tool Window" onClick={props.onHide}><Minus size={16} /></button>}</div></div>
    {showToolbar && <div className="explorer-toolbar" role="toolbar" aria-label="Database Explorer toolbar"><button className="icon-button" aria-label="New connection" title="New Data Source" onClick={() => props.onAction('file.newConnection')}><Plus size={15} /><span>Add</span></button><button className="icon-button explorer-new-options" aria-label="New database object" title="New" aria-haspopup="menu" onClick={event => popup(event, 'new')}><ChevronDown size={11} /></button><button className="icon-button" aria-label="Data source properties" title="Data Source Properties" disabled={props.busy} onClick={() => props.onManage(selectedProfile)}><Settings2 size={16} /></button><span className="explorer-toolbar-divider" /><button className="icon-button" aria-label="Refresh schema" title="Refresh" disabled={!selectedSource || props.busy || props.refreshing} onClick={() => refreshSource(selectedSource?.id)}><RefreshCw size={15} className={props.refreshing ? 'spin' : ''} /></button><button className="icon-button" aria-label="New query console" title="New Query Console" onClick={() => query('', selectedSource?.profile?.id)}><FilePlus2 size={16} /></button><button className="icon-button" aria-label="Disconnect" title="Deactivate Data Source" disabled={!selectedSource?.active || props.busy} onClick={() => disconnectSource(selectedSource?.id)}><PlugZap size={15} /></button><span className="explorer-toolbar-divider" /><button className="icon-button" aria-label="Database view options" title="View Options" aria-haspopup="menu" onClick={event => popup(event, 'view')}><ListFilter size={16} /></button></div>}
    {showSearch && <label className="explorer-speed-search"><Search size={14} /><input ref={searchInput} aria-label="Filter database objects" placeholder="Search database objects" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismissSearch(); } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) { event.preventDefault(); focusRow(event.key === 'ArrowUp' ? rows[rows.length - 1].key : rows[0].key); } }} /></label>}
    <div className="explorer-tree" role="tree" aria-label={props.projectName ? `${props.projectName} database objects` : 'Database objects'} ref={tree} onScroll={event => { const element = event.currentTarget; scrollPosition.current = element.scrollTop; setViewport({ top: element.scrollTop, height: element.clientHeight }); if (saveTimer.current) clearTimeout(saveTimer.current); saveTimer.current = setTimeout(saveTree, 150); }} onFocusCapture={() => { treeHadFocus.current = true; }} onBlurCapture={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) treeHadFocus.current = false; }}>
      <div className={virtualized ? "explorer-window" : undefined} style={virtualized ? { height: offsets[offsets.length - 1], position: "relative" } : undefined}>{visibleIndices.map(index => { const row = rows[index]; return <div key={row.key} role="presentation" style={virtualized ? { position: "absolute", top: offsets[index], left: 0, right: 0 } : undefined}><div className={`explorer-row explorer-${row.kind}${visibleSelected === row.key ? ' selected' : ''}${row.active ? ' active-source' : ''}`} data-key={row.key} role="treeitem" aria-level={row.depth + 1} aria-posinset={positions[index].position} aria-setsize={positions[index].size} aria-selected={visibleSelected === row.key} aria-busy={row.loading || undefined} aria-expanded={row.expanded} aria-label={row.kind === 'routine' ? `${row.label}(${row.detail ?? ''})` : row.label} tabIndex={visibleSelected === row.key || (!hasSelectedRow && index === 0) ? 0 : -1} style={{ paddingLeft: 2 + row.depth * 20 }} onFocus={event => { if (event.target === event.currentTarget) setSelected(row.key); }} onKeyDown={event => navigate(event, row, index)} onClick={event => { event.currentTarget.focus(); setSelected(row.key); }} onContextMenu={event => { event.preventDefault(); rowMenu(row, event.clientX, event.clientY); }}>
        {row.toggle ? <button className="explorer-chevron" tabIndex={-1} aria-label={row.table ? `${row.expanded ? 'Collapse' : 'Expand'} ${row.table.schema}.${row.table.name}` : `${row.expanded ? 'Collapse' : 'Expand'} ${row.label}`} onClick={event => { event.stopPropagation(); event.currentTarget.parentElement?.focus(); setSelected(row.key); row.toggle?.(); }}><ChevronRight size={13} className={row.expanded ? 'rotate' : ''} /></button> : <span className="explorer-chevron-space" />}
        <button className="explorer-node" tabIndex={-1} aria-label={row.kind === 'column' ? `${row.label}: ${row.detail ?? ''}` : row.label} title={row.kind === 'table' ? `Double-click to open ${row.table?.schema}.${row.label}` : row.kind === 'column' || row.kind === 'routine' || row.kind === 'type' ? `Double-click or press Enter to insert ${row.label}` : row.detail ?? row.label} onClick={() => setSelected(row.key)} onDoubleClick={() => { if (row.activate) row.activate(); else row.toggle?.(); }}>
          {row.loading ? <LoaderCircle size={15} className="spin" /> : row.kind === 'server' ? <Server size={15} /> : row.kind === 'database' || row.kind === 'source' ? <Database size={16} /> : row.kind === 'schema' ? <Layers3 size={15} /> : row.kind === 'folder' ? <Folder size={15} /> : row.kind === 'table' ? <Table2 size={15} /> : row.kind === 'routine' ? <Braces size={15} /> : row.kind === 'type' ? <Type size={15} /> : row.primaryKey ? <KeyRound size={13} className="key-icon" /> : <Columns3 size={13} />}
          <span>{row.label}</span>{row.active && <i className="connected-dot" aria-hidden="true" />}{row.count !== undefined && <small className="explorer-count">{row.count}</small>}{((showColumnTypes && row.kind === 'column') || row.kind === 'routine' || row.kind === 'server') && row.detail && <small className="explorer-column-type" title={row.detail}>{row.detail}</small>}
        </button>
        {row.kind === 'table' && <button className="explorer-row-action" tabIndex={-1} aria-label={`Open data for ${row.table?.schema}.${row.label}`} disabled={props.busy} onClick={() => row.activate?.()}><Play size={11} /></button>}
        {row.kind === 'source' && <button className="explorer-row-action" tabIndex={-1} aria-label={`Properties for ${row.label}`} disabled={props.busy} onClick={event => { event.stopPropagation(); props.onManage(row.profile); }}><Settings2 size={13} /></button>}
      </div>{row.kind === 'source' && row.sourceId && props.sourceErrors?.[row.sourceId] && <div className="explorer-source-error" role="alert">{props.sourceErrors[row.sourceId]}</div>}</div>; })}</div>
      {props.refreshing && !props.metadata && <div className="explorer-note"><LoaderCircle size={14} className="spin" />Introspecting…</div>}
      {filter && !rows.length && <div className="explorer-note" role="status">No matching objects.</div>}
      {!sources.length && <div className="explorer-start"><div className="explorer-start-icon"><Database size={25} /></div><h3>Connect your database</h3><p>PostgreSQL, Supabase, Neon and Railway. Paste a connection URL to get started.</p><button className="primary-button" onClick={() => props.onAction('file.newConnection')} aria-label="Connect database"><Plus size={14} />Add data source</button><small>Have DataGrip connections? Use the Import tab in Data Sources.</small></div>}
    </div>
    {menu && <ContextMenu x={menu.x} y={menu.y} label={menu.kind === 'view' ? 'Database view options' : menu.kind === 'header' ? 'Database Explorer options' : menu.kind === 'new' ? 'New database object' : menu.kind === 'object' ? 'Database object actions' : 'Data source actions'} onClose={() => setMenu(null)} entries={menu.kind === 'view' ? viewEntries : menu.kind === 'header' ? [{ id: 'view.toolbar', label: 'Show Toolbar', checked: showToolbar }, ...viewEntries, ...(props.onHide ? [{ id: 'view.hide', label: 'Hide Tool Window' }] : [])] : menu.kind === 'new' ? [{ id: 'source.new', label: 'Data Source…' }, { id: 'source.query', label: 'Query Console' }, { id: 'schema.newTable', label: 'Table…', disabled: !selectedSource }, { id: 'schema.newView', label: 'View…', disabled: !selectedSource }, { id: 'schema.newSchema', label: 'Schema…', disabled: !selectedSource }] : menu.objectKind === 'column' || menu.objectKind === 'routine' || menu.objectKind === 'type' ? [
      { id: 'object.clipboard', label: 'Copy/Paste', children: [{ id: 'object.reference', label: 'Copy Reference' }] },
    ] : menu.objectKind === 'table' && menu.table ? [
      { id: 'table.new', label: 'New', children: [{ id: 'table.query', label: 'Query File' }, { id: 'schema.newTable', label: 'Table…' }, { id: 'schema.newView', label: 'View…' }] },
      { id: 'table.clipboard', label: 'Copy/Paste', children: [{ id: 'table.qualified', label: 'Copy Reference' }] },
      ...(props.onBackup ? [{ id: 'object.backup', label: 'Back Up…', disabled: props.busy }] : []),
      ...(props.onExportDdl ? [{ id: 'object.exportDdl', label: 'Export DDL…', disabled: props.busy }] : []),
      { id: 'table.open', label: 'Edit Data', shortcut: 'F4', disabled: props.busy },
      ...(props.onDesignTable ? [{ id: 'table.design', label: 'Modify Table…', disabled: props.busy }] : []),
      { id: 'tools.refreshSchema', label: 'Refresh', disabled: props.busy },
      { id: 'tools.refreshSelected', label: 'Refresh Selected Object', disabled: props.busy },
      ...(menu.source ? [{ id: 'tools.disconnect', label: 'Deactivate', disabled: props.busy }] : []),
      { id: 'table-script-separator', label: '', separator: true },
      { id: 'table.scripts', label: 'SQL Scripts', disabled: !menuDetailsReady, children: [{ id: 'table.select', label: 'SELECT Statement' }, { id: 'table.insertScript', label: 'INSERT Statement' }, { id: 'table.updateScript', label: 'UPDATE Statement', disabled: !menu.table.columns.some(column => column.primaryKey) }, { id: 'table.deleteScript', label: 'DELETE Statement', disabled: !menu.table.columns.some(column => column.primaryKey) }] },
    ] : [
      ...(props.onBackup && ['source', 'database', 'schema'].includes(menu.objectKind ?? '') ? [{ id: 'object.backup', label: 'Back Up…', disabled: props.busy }] : []),
      ...(props.onRestore && ['source', 'database'].includes(menu.objectKind ?? '') ? [{ id: 'object.restore', label: 'Restore…', disabled: props.busy || props.restoreBlocked }] : []),
      ...(props.onExportDdl && ['source', 'database', 'schema'].includes(menu.objectKind ?? '') ? [{ id: 'object.exportDdl', label: 'Export DDL…', disabled: props.busy }] : []),
      ...(props.onCompareSchemas && ['source', 'database', 'schema'].includes(menu.objectKind ?? '') ? [{ id: 'object.compare', label: 'Compare Schemas…', disabled: props.busy }] : []),
      ...(menu.objectKind === 'source' ? [{ id: 'source.properties', label: 'Properties', disabled: props.busy }, { id: 'source-properties-separator', label: '', separator: true }] : []),
      { id: 'source.new', label: 'New', children: [{ id: 'source.query', label: 'Query File' }, ...(menu.objectKind === 'source' ? [{ id: 'source.new', label: 'Data Source…' }] : [{ id: 'schema.newTable', label: 'Table…' }, { id: 'schema.newView', label: 'View…' }, { id: 'schema.newSchema', label: 'Schema…' }])] },
      ...(menu.objectKind !== 'folder' ? [{ id: 'source.clipboard', label: 'Copy/Paste', children: [{ id: 'object.reference', label: 'Copy Reference' }, ...(menu.objectKind === 'source' && menu.renameId && props.onDuplicateSource ? [{ id: 'source.duplicate', label: 'Duplicate', disabled: props.busy }] : [])] }] : []),
      { id: 'tools.refreshSchema', label: 'Refresh', disabled: props.busy },
      ...(menu.source ? [{ id: 'tools.disconnect', label: 'Deactivate', disabled: props.busy }] : []),
      ...(props.onRenameProfile && menu.renameId ? [{ id: 'source-rename-separator', label: '', separator: true }, { id: 'source.rename', label: 'Rename', disabled: props.busy }] : []),
    ]} onAction={id => {
      const table = menu.table;
      const sourceId = menu.sourceId ?? selectedSource?.profile?.id;
      const sourceQuery = (text: string) => query(text, sourceId);
      const qualified = table ? `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}` : '';
      const columns = table?.columns.map(column => quoteIdentifier(column.name)) ?? [];
      const keys = table?.columns.filter(column => column.primaryKey).map(column => `${quoteIdentifier(column.name)} = NULL`) ?? [];
      if (id === 'object.backup' && sourceId) props.onBackup?.(sourceId, table ? { kind: 'table', schema: table.schema, table: table.name } : menu.objectKind === 'schema' && menu.schema ? { kind: 'schema', schema: menu.schema } : { kind: 'database' });
      else if (id === 'object.restore' && sourceId) props.onRestore?.(sourceId);
      else if (id === 'table.design' && sourceId && table) props.onDesignTable?.(sourceId, table.schema, table.name);
      else if (id === 'object.compare' && sourceId) props.onCompareSchemas?.(sourceId);
      else if (id === 'object.exportDdl' && sourceId) props.onExportDdl?.(sourceId, table ? { kind: 'table', schema: table.schema, table: table.name } : menu.objectKind === 'schema' && menu.schema ? { kind: 'schema', schema: menu.schema } : { kind: 'database' });
      else if (id === 'view.servers') setView(previous => ({ ...previous, servers: !previous.servers }));
      else if (id === 'view.groups') setView(previous => ({ ...previous, groups: !previous.groups }));
      else if (id === 'view.types') setView(previous => ({ ...previous, columnTypes: !previous.columnTypes }));
      else if (id === 'view.toolbar') setView(previous => ({ ...previous, toolbar: !previous.toolbar }));
      else if (id === 'view.search') { if (showSearch) dismissSearch(); else beginSearch(); }
      else if (id === 'view.hide') props.onHide?.();
      else if (id === 'source.new') props.onAction('file.newConnection');
      else if (id === 'source.query') sourceQuery('');
      else if (id === 'table.open' && table) props.onOpenTable(table, sourceId);
      else if ((id === 'table.query' || id === 'table.select') && table) sourceQuery(`SELECT *\nFROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}\nLIMIT 100;\n`);
      else if (id === 'table.name' && table) props.onCopy(table.name);
      else if (id === 'table.qualified' && table) props.onCopy(`${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`);
      else if (id === 'object.reference' && menu.reference) props.onCopy(menu.reference);
      else if (id === 'table.insert' && table) props.onInsert(`${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`, sourceId);
      else if (id === 'table.columns' && table) props.onCopy(table.columns.map(column => quoteIdentifier(column.name)).join(', '));
      else if (id === 'table.insertScript' && table) sourceQuery(`INSERT INTO ${qualified} (${columns.join(', ')})\nVALUES (${columns.map(() => 'DEFAULT').join(', ')});\n`);
      else if (id === 'table.updateScript' && table) sourceQuery(`UPDATE ${qualified}\nSET ${columns.filter((_, index) => !table.columns[index].primaryKey).map(column => `${column} = DEFAULT`).join(',\n    ') || `${columns[0]} = ${columns[0]}`}\nWHERE ${keys.join(' AND ')};\n`);
      else if (id === 'table.deleteScript' && table) sourceQuery(`DELETE FROM ${qualified}\nWHERE ${keys.join(' AND ')};\n`);
      else if (id === 'schema.newTable') sourceQuery(`CREATE TABLE ${quoteIdentifier(table?.schema ?? menu.schema ?? selectedSchema)}.new_table (\n    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY\n);\n`);
      else if (id === 'schema.newView') sourceQuery(`CREATE VIEW ${quoteIdentifier(table?.schema ?? menu.schema ?? selectedSchema)}.new_view AS\nSELECT 1 AS value;\n`);
      else if (id === 'schema.newSchema') sourceQuery('CREATE SCHEMA new_schema;\n');
      else if (id === 'source.properties') props.onManage(menu.profile);
      else if (id === 'tools.refreshSelected' && table && props.onRefreshObject) props.onRefreshObject(table, sourceId);
      else if (id === 'tools.refreshSchema' || id === 'tools.refreshSelected') refreshSource(sourceId);
      else if (id === 'tools.disconnect') disconnectSource(sourceId);
      else if (id === 'source.rename' && menu.renameId) props.onRenameProfile?.(menu.renameId);
      else if (id === 'source.duplicate' && menu.renameId) props.onDuplicateSource?.(menu.renameId);
      else if (id === 'source.name') props.onCopy(menu.objectKind === 'schema' ? quoteIdentifier(menu.objectLabel ?? '') : menu.objectLabel ?? menu.profile?.config.name ?? props.connection?.name ?? '');
      else props.onAction(id);
    }} />}
  </div>;
}
