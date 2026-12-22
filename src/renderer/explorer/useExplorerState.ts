import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CatalogLoadRequest,
  ConnectionInfo,
  DdlScope,
  ImportedSource,
  SchemaInfo,
  TableInfo,
} from '../../shared/types';
import { explorerWindow, indexExplorerSchema } from './explorerTree';
import { groupSourcesByServer, type ServerMember } from './explorerServers';
import { catalogTableKey, missingCatalogDetails, tableDetailsLoaded } from './catalogCache';
import {
  columnKey,
  readTree,
  readView,
  routineKey,
  schemaNames,
  tableKey,
  treeStorageKey,
  typeKey,
  viewStorageKey,
  type ExplorerMenu,
  type ExplorerReveal,
  type TreeRow,
} from './explorerPersistence';
import { buildExplorerRows } from './buildExplorerRows';

export interface DatabaseExplorerProps {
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
  onSchemaDiagram?(sourceId: string, schema?: string, table?: string): void;
  onCompareSchemas?(sourceId: string): void;
  onBulkImport?(sourceId: string, schema?: string, table?: string): void;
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

export function useExplorerState(props: DatabaseExplorerProps) {
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState<'focus' | 'select' | null>(null);
  const [view, setView] = useState(() => readView(props.projectId));
  const {
    groups: showGroups,
    columnTypes: showColumnTypes,
    toolbar: showToolbar,
    servers: showServers,
  } = view;
  const [initialTree] = useState(() => readTree(props.projectId));
  const [expandedSources, setExpandedSources] = useState<Set<string>>(
    () => new Set(initialTree.sources),
  );
  const [expandedDatabases, setExpandedDatabases] = useState<Set<string>>(
    () => new Set(initialTree.databases),
  );
  const [expandedSchemas, setExpandedSchemas] = useState<Set<string>>(
    () => new Set(initialTree.schemas),
  );
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(initialTree.folders),
  );
  const [expandedTables, setExpandedTables] = useState<Set<string>>(
    () => new Set(initialTree.tables),
  );
  const [selected, setSelected] = useState(initialTree.selection[0] ?? '');
  const [viewport, setViewport] = useState({ top: initialTree.scrollTop, height: 800 });
  const [menu, setMenu] = useState<ExplorerMenu | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const initializedSources = useRef(new Set(initialTree.initialized));
  const expandAllSources = useRef(new Set<string>());
  const rowParents = useRef(
    new Map<string, string | undefined>(
      initialTree.selection.map((key, index) => [key, initialTree.selection[index + 1]]),
    ),
  );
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
    try {
      localStorage.setItem(viewStorageKey(props.projectId), JSON.stringify(view));
    } catch {
      return;
    }
  }, [props.projectId, view]);

  const cache = useMemo(() => {
    const value: Record<string, SchemaInfo> = { ...props.sourceMetadata };
    if (props.metadata && props.profileId && props.connection && !value[props.profileId])
      value[props.profileId] = props.metadata;
    if (props.metadata && props.connection && !props.profileId) value.session = props.metadata;
    return value;
  }, [props.sourceMetadata, props.metadata, props.profileId, props.connection]);

  const servers = useMemo(
    () => (showServers ? groupSourcesByServer(props.profiles) : new Map<string, ServerMember>()),
    [props.profiles, showServers],
  );
  const serverKeys = useCallback(
    (sourceId?: string | null) => {
      const server = sourceId ? servers.get(sourceId) : undefined;
      return server ? [`server:${server.serverId}`] : [];
    },
    [servers],
  );
  const closedKey = (serverKey: string) => `closed:${serverKey}`;
  const openServers = useCallback(
    (keys: string[]) =>
      setExpandedSources((previous) =>
        keys.some((key) => previous.has(closedKey(key)))
          ? new Set([...previous].filter((item) => !keys.some((key) => item === closedKey(key))))
          : previous,
      ),
    [],
  );
  const activeServerKey = props.connection ? serverKeys(props.profileId)[0] : undefined;

  useEffect(() => {
    if (activeServerKey) openServers([activeServerKey]);
  }, [activeServerKey, openServers]);

  useEffect(() => {
    const additions = Object.entries(cache).filter(([id]) => !initializedSources.current.has(id));
    if (!additions.length) return;
    for (const [id] of additions) initializedSources.current.add(id);
    setExpandedDatabases((previous) => new Set([...previous, ...additions.map(([id]) => id)]));
    setExpandedSchemas(
      (previous) =>
        new Set([
          ...previous,
          ...additions.flatMap(([id, info]) =>
            (expandAllSources.current.has(id) ? schemaNames(info) : info.searchPath).map(
              (schema) => `${id}:${schema}`,
            ),
          ),
        ]),
    );
    setExpandedFolders(
      (previous) =>
        new Set([
          ...previous,
          ...additions.flatMap(([id, info]) =>
            (expandAllSources.current.has(id) ? schemaNames(info) : info.searchPath).flatMap(
              (schema) =>
                (expandAllSources.current.has(id)
                  ? ['tables', 'views', 'materialized', 'routines', 'types']
                  : ['tables', 'views', 'materialized']
                ).map((group) => `${id}:${schema}:${group}`),
            ),
          ),
        ]),
    );
    const complete = additions.filter(([id]) => expandAllSources.current.has(id));
    if (complete.length)
      setExpandedTables(
        (previous) =>
          new Set([
            ...previous,
            ...complete.flatMap(([id, info]) =>
              info.tables.map((table) => tableKey(id, table.schema, table.name)),
            ),
          ]),
      );
    if (props.connection && additions.some(([id]) => id === (props.profileId ?? 'session')))
      setExpandedSources((previous) => new Set([...previous, props.profileId ?? 'session']));
  }, [cache, props.connection, props.profileId]);

  useEffect(() => {
    for (const [sourceId, info] of Object.entries(cache)) {
      if (
        !expandedSources.has(sourceId) ||
        (!servers.has(sourceId) && !expandedDatabases.has(sourceId)) ||
        !info.catalog
      )
        continue;
      if (info.catalog.stale) {
        if (sourceId !== 'session') latestProps.current.onExpandSource?.(sourceId);
        continue;
      }
      if (info.catalog.complete) continue;
      const tables = info.tables.filter((table) =>
        expandedTables.has(tableKey(sourceId, table.schema, table.name)),
      );
      const schemas = schemaNames(info).filter((schema) =>
        expandedSchemas.has(`${sourceId}:${schema}`),
      );
      const request = missingCatalogDetails(info, tables, schemas);
      if (request) latestProps.current.onLoadCatalog?.(sourceId, request);
    }
  }, [cache, servers, expandedSources, expandedDatabases, expandedSchemas, expandedTables]);

  const { loadingTables, loadingSchemas } = useMemo(() => {
    const tables = new Set<string>();
    const schemas = new Set<string>();
    for (const item of props.catalogLoading ?? []) {
      if (item.request.mode !== 'details') continue;
      item.request.tables.forEach((table) =>
        tables.add(`${item.sourceId}:${catalogTableKey(table)}`),
      );
      item.request.schemas.forEach((schema) => schemas.add(`${item.sourceId}:${schema}`));
    }
    return { loadingTables: tables, loadingSchemas: schemas };
  }, [props.catalogLoading]);

  function toggle(set: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) {
    set((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const toggleSource = useCallback(
    (id: string) => {
      const opening = !expandedSources.has(id);
      toggle(setExpandedSources, id);
      if (opening && (!cache[id] || cache[id].catalog?.stale) && id !== 'session')
        latestProps.current.onExpandSource?.(id);
    },
    [cache, expandedSources],
  );
  function query(text: string, sourceId = props.profileId ?? undefined) {
    props.onQuery(text, sourceId);
  }
  function refreshSource(sourceId?: string) {
    if (sourceId && sourceId !== 'session' && props.onRefreshSource)
      props.onRefreshSource(sourceId);
    else props.onAction('tools.refreshSchema');
  }
  function disconnectSource(sourceId?: string) {
    if (sourceId && sourceId !== 'session' && props.onDisconnectSource)
      props.onDisconnectSource(sourceId);
    else props.onAction('tools.disconnect');
  }

  useEffect(() => {
    setMenu((previous) => {
      if (!previous?.table || !previous.sourceId) return previous;
      const table = cache[previous.sourceId]?.tables.find(
        (table) => table.schema === previous.table!.schema && table.name === previous.table!.name,
      );
      return table && table !== previous.table ? { ...previous, table } : previous;
    });
  }, [cache]);

  const menuDetailsReady =
    !menu?.table ||
    !menu.sourceId ||
    !cache[menu.sourceId] ||
    tableDetailsLoaded(cache[menu.sourceId], menu.table);
  const filter = showSearch ? search.trim().toLowerCase() : '';

  const { sources, rows, rowByKey } = useMemo(
    () =>
      buildExplorerRows({
        profiles: props.profiles,
        profileId: props.profileId,
        connection: props.connection,
        loadingSourceIds: props.loadingSourceIds,
        loadingTables,
        loadingSchemas,
        busy: props.busy,
        cache,
        servers,
        schemaIndices: schemaIndices.current,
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
        onExpandSource: (id) => latestProps.current.onExpandSource?.(id),
        onOpenTable: (table, id) => latestProps.current.onOpenTable(table, id),
        onInsert: (text, id) => latestProps.current.onInsert(text, id),
      }),
    [
      props.profiles,
      props.profileId,
      props.connection,
      props.loadingSourceIds,
      props.busy,
      loadingSchemas,
      loadingTables,
      toggleSource,
      cache,
      servers,
      expandedSources,
      expandedDatabases,
      expandedSchemas,
      expandedFolders,
      expandedTables,
      filter,
      showGroups,
    ],
  );

  useEffect(() => {
    const request = props.reveal;
    const identity = request ? `${props.projectId ?? ''}:${request.requestId}` : '';
    if (!request || identity === handledReveal.current) return;
    const metadata = cache[request.sourceId];
    if (
      !metadata ||
      !sources.some((source) => source.id === request.sourceId) ||
      !schemaNames(metadata).includes(request.schema)
    )
      return;
    const sourceKey = `source:${request.sourceId}`;
    const schemaKey = `${sourceKey}:database:schema:${request.schema}`;
    let key = schemaKey;
    let group: string | null = null;
    if (request.table !== undefined) {
      const table = metadata.tables.find(
        (table) => table.schema === request.schema && table.name === request.table,
      );
      if (
        !table ||
        (request.column !== undefined &&
          !table.columns.some((column) => column.name === request.column))
      )
        return;
      const tableIdentity = tableKey(request.sourceId, table.schema, table.name);
      key = tableIdentity;
      group =
        table.kind === 'materialized view'
          ? 'materialized'
          : table.kind.includes('view')
            ? 'views'
            : 'tables';
      if (request.column !== undefined) {
        setExpandedTables((previous) => new Set([...previous, tableIdentity]));
        key = columnKey(request.sourceId, table.schema, table.name, request.column);
      }
    } else if (request.routine) {
      const routine = metadata.routines.find(
        (routine) =>
          routine.schema === request.schema &&
          routine.name === request.routine!.name &&
          routine.arguments === request.routine!.arguments,
      );
      if (!routine) return;
      key = routineKey(request.sourceId, request.schema, routine.name, routine.arguments);
      group = 'routines';
    } else if (request.type !== undefined) {
      if (
        !metadata.types?.some(
          (type) => type.schema === request.schema && type.name === request.type,
        )
      )
        return;
      key = typeKey(request.sourceId, request.schema, request.type);
      group = 'types';
    } else if (request.column !== undefined) return;
    handledReveal.current = identity;
    pendingReveal.current = key;
    setSearch('');
    setShowSearch(false);
    setSearchFocusRequest(null);
    setMenu(null);
    setSelected(key);
    setExpandedSources((previous) => new Set([...previous, request.sourceId]));
    openServers(serverKeys(request.sourceId));
    setExpandedDatabases((previous) => new Set([...previous, request.sourceId]));
    setExpandedSchemas(
      (previous) => new Set([...previous, `${request.sourceId}:${request.schema}`]),
    );
    if (group)
      setExpandedFolders(
        (previous) => new Set([...previous, `${request.sourceId}:${request.schema}:${group}`]),
      );
  }, [props.reveal, props.projectId, cache, sources, openServers, serverKeys]);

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
    const positions = rows.map((row) => {
      const position = (counts.get(row.parent) ?? 0) + 1;
      counts.set(row.parent, position);
      offsets.push(
        offsets[offsets.length - 1] +
          24 +
          (row.kind === 'source' && row.sourceId && props.sourceErrors?.[row.sourceId] ? 60 : 0),
      );
      return { position, size: 0 };
    });
    rows.forEach((row, index) => {
      positions[index].size = counts.get(row.parent)!;
    });
    return { offsets, positions };
  }, [rows, props.sourceErrors]);
  const scrollToRow = useCallback(
    (key: string) => {
      const index = rowByKey.get(key)?.index;
      const element = tree.current;
      if (index === undefined || !element) return;
      const top = offsets[index] + 4;
      const bottom = offsets[index + 1] + 4;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (bottom > element.scrollTop + element.clientHeight)
        element.scrollTop = Math.max(0, bottom - element.clientHeight);
      scrollPosition.current = element.scrollTop;
      const topPos = element.scrollTop,
        heightPos = element.clientHeight;
      setViewport((p) =>
        p.top === topPos && p.height === heightPos ? p : { top: topPos, height: heightPos },
      );
    },
    [offsets, rowByKey],
  );
  const visibleIndices = virtualized
    ? explorerWindow(offsets, viewport.top, viewport.height, [
        rowByKey.get(visibleSelected)?.index ?? 0,
      ])
    : rows.map((_, index) => index);

  function expandAll() {
    expandAllSources.current = new Set(sources.map((source) => source.id));
    setExpandedSources(new Set(sources.map((source) => source.id)));
    setExpandedDatabases(new Set(sources.map((source) => source.id)));
    setExpandedSchemas(
      new Set(
        Object.entries(cache).flatMap(([id, info]) =>
          schemaNames(info).map((schema) => `${id}:${schema}`),
        ),
      ),
    );
    setExpandedFolders(
      new Set(
        Object.entries(cache).flatMap(([id, info]) =>
          schemaNames(info).flatMap((schema) =>
            ['tables', 'views', 'materialized', 'routines', 'types'].map(
              (group) => `${id}:${schema}:${group}`,
            ),
          ),
        ),
      ),
    );
    setExpandedTables(
      new Set(
        Object.entries(cache).flatMap(([id, info]) =>
          info.tables.map((table) => tableKey(id, table.schema, table.name)),
        ),
      ),
    );
    for (const source of sources)
      if (!cache[source.id] && source.id !== 'session') props.onExpandSource?.(source.id);
  }
  function collapseAll() {
    expandAllSources.current.clear();
    setExpandedSources(new Set(sources.flatMap((source) => serverKeys(source.id)).map(closedKey)));
    setExpandedDatabases(new Set());
    setExpandedSchemas(new Set());
    setExpandedFolders(new Set());
    setExpandedTables(new Set());
  }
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
  function focusRow(key: string) {
    pendingReveal.current = key;
    setSelected(key);
    scrollToRow(key);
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
      setExpandedSources(
        (previous) =>
          new Set([
            ...previous,
            ...ancestors.filter((row) => row.kind === 'source').map((row) => row.sourceId!),
          ]),
      );
      openServers(ancestors.filter((row) => row.kind === 'server').map((row) => row.key));
      setExpandedDatabases(
        (previous) =>
          new Set([
            ...previous,
            ...ancestors.filter((row) => row.kind === 'database').map((row) => row.sourceId!),
          ]),
      );
      setExpandedSchemas(
        (previous) =>
          new Set([
            ...previous,
            ...ancestors
              .filter((row) => row.kind === 'schema')
              .map((row) => `${row.sourceId}:${row.schema}`),
          ]),
      );
      setExpandedFolders(
        (previous) =>
          new Set([
            ...previous,
            ...ancestors
              .filter((row) => row.kind === 'folder')
              .map(
                (row) =>
                  `${row.sourceId}:${row.schema}:${row.key.slice(row.key.lastIndexOf(':') + 1)}`,
              ),
          ]),
      );
      setExpandedTables(
        (previous) =>
          new Set([
            ...previous,
            ...ancestors.filter((row) => row.kind === 'table').map((row) => row.key),
          ]),
      );
    }
    setSearch('');
    setShowSearch(false);
    setSearchFocusRequest(null);
    if (target) focusRow(target.key);
    else if (beforeSearch.current) focusRow(beforeSearch.current);
    else
      requestAnimationFrame(() =>
        tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus(),
      );
  }

  const saveTree = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!props.projectId) return;
    try {
      localStorage.setItem(
        treeStorageKey(props.projectId),
        JSON.stringify({
          ...persistedTree.current,
          scrollTop: tree.current?.scrollTop ?? scrollPosition.current,
        }),
      );
    } catch {
      return;
    }
  }, [props.projectId]);
  useEffect(() => {
    const selection: string[] = [];
    let key: string | undefined = selected;
    while (key && !selection.includes(key)) {
      selection.push(key);
      key = rowParents.current.get(key);
    }
    persistedTree.current = {
      sources: [...expandedSources],
      databases: [...expandedDatabases],
      schemas: [...expandedSchemas],
      folders: [...expandedFolders],
      tables: [...expandedTables],
      initialized: [...initializedSources.current],
      selection,
      scrollTop: scrollPosition.current,
    };
    saveTree();
  }, [
    saveTree,
    expandedSources,
    expandedDatabases,
    expandedSchemas,
    expandedFolders,
    expandedTables,
    selected,
    cache,
  ]);
  useEffect(() => {
    window.addEventListener('pagehide', saveTree);
    return () => {
      window.removeEventListener('pagehide', saveTree);
      saveTree();
    };
  }, [saveTree]);

  return {
    search,
    setSearch,
    showSearch,
    searchFocusRequest,
    setSearchFocusRequest,
    setView,
    showGroups,
    showColumnTypes,
    showToolbar,
    showServers,
    setSelected,
    viewport,
    setViewport,
    menu,
    setMenu,
    tree,
    searchInput,
    rowParents,
    scrollPosition,
    scrollRestored,
    saveTimer,
    treeHadFocus,
    pendingReveal,
    cache,
    query,
    refreshSource,
    disconnectSource,
    menuDetailsReady,
    filter,
    sources,
    rows,
    rowByKey,
    visibleSelected,
    virtualized,
    offsets,
    positions,
    scrollToRow,
    visibleIndices,
    expandAll,
    collapseAll,
    popup,
    beginSearch,
    focusRow,
    dismissSearch,
    saveTree,
  };
}
