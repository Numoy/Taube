import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { LoaderCircle, Plus } from 'lucide-react';
import type {
  ConnectionInfo,
  ImportedSource,
  SchemaInfo,
  TableInfo,
  DdlScope,
  CatalogLoadRequest,
} from '../../shared/types';
import { DatabaseIcon as Database } from '../components/DatabaseIcons';
import { explorerWindow, indexExplorerSchema } from './explorerTree';
import { groupSourcesByServer, type ServerMember } from './explorerServers';
import { catalogTableKey, missingCatalogDetails, tableDetailsLoaded } from './catalogCache';
import {
  columnKey,
  readTree,
  readView,
  routineKey,
  rowReference,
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
import { ExplorerHeader } from './ExplorerHeader';
import { ExplorerTreeRow } from './ExplorerTreeRow';
import { ExplorerContextMenu } from './ExplorerContextMenu';
import './explorer.css';

export type { ExplorerReveal } from './explorerPersistence';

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

export function DatabaseExplorer(props: Props) {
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

  function focusRow(key: string) {
    pendingReveal.current = key;
    setSelected(key);
    scrollToRow(key);
  }
  function rowMenu(row: TreeRow, x: number, y: number) {
    if (row.kind === 'server') {
      setSelected(row.key);
      return;
    }
    if (row.table && row.sourceId && cache[row.sourceId]) {
      const request = missingCatalogDetails(cache[row.sourceId], [row.table]);
      if (request) props.onLoadCatalog?.(row.sourceId, request);
    }
    const source = sources.find((source) => source.id === row.sourceId);
    setSelected(row.key);
    Array.from(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])
      .find((element) => element.dataset.key === row.key)
      ?.focus();
    setMenu({
      x,
      y,
      kind: row.kind === 'source' ? 'source' : 'object',
      table: row.table,
      profile: source?.profile,
      source: source?.active,
      sourceId: row.sourceId,
      objectKind: row.kind,
      objectLabel: row.label,
      schema: row.schema,
      reference: rowReference(row),
      renameId: row.kind === 'source' ? row.profile?.id : undefined,
    });
  }
  function navigate(event: React.KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number) {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault();
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      focusRow(rows[next].key);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (row.expanded === false) row.toggle?.();
      else if (rows[index + 1]?.parent === row.key) focusRow(rows[index + 1].key);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.expanded) row.toggle?.();
      else if (row.parent) focusRow(row.parent);
    } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      rowMenu(row, rect.left + 20, rect.bottom);
    } else if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === 'c' &&
      row.kind !== 'folder'
    ) {
      event.preventDefault();
      props.onCopy(rowReference(row));
    } else if (event.key === 'F4' && row.kind === 'table' && row.table) {
      event.preventDefault();
      if (!props.busy)
        props.onOpenTable(row.table, row.sourceId === 'session' ? undefined : row.sourceId);
    } else if (event.key === 'Escape' && event.shiftKey && props.onHide) {
      event.preventDefault();
      props.onHide();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (row.activate) row.activate();
      else row.toggle?.();
    } else if (event.key === 'Escape' && showSearch) {
      event.preventDefault();
      event.stopPropagation();
      dismissSearch();
    } else if (event.key === ' ') {
      event.preventDefault();
      row.toggle?.();
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      beginSearch(showSearch ? search + event.key : event.key);
    }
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

  useLayoutEffect(() => {
    const element = tree.current;
    if (!element) return;
    const measure = () => {
      const top = element.scrollTop;
      const height = element.clientHeight;
      setViewport((previous) =>
        previous.top === top && previous.height === height ? previous : { top, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    for (const row of rows) rowParents.current.set(row.key, row.parent);
  }, [rows]);
  useLayoutEffect(() => {
    if (!scrollRestored.current && rows.length && tree.current) {
      tree.current.scrollTop = scrollPosition.current;
      const element = tree.current;
      const top = element.scrollTop;
      const height = element.clientHeight;
      setViewport((previous) =>
        previous.top === top && previous.height === height ? previous : { top, height },
      );
      scrollRestored.current = true;
    }
    if (treeHadFocus.current && document.activeElement === document.body) {
      const element = Array.from(
        tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
      ).find((element) => element.dataset.key === visibleSelected);
      element?.focus();
    }
    if (pendingReveal.current && rowByKey.has(pendingReveal.current)) {
      scrollToRow(pendingReveal.current);
      const element = Array.from(
        tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
      ).find((item) => item.dataset.key === pendingReveal.current);
      if (element) {
        pendingReveal.current = null;
        element.focus();
        element.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [rows, visibleSelected, viewport, rowByKey, scrollToRow]);
  useLayoutEffect(() => {
    const input = searchInput.current;
    if (!showSearch || !searchFocusRequest || !input) return;
    setSearchFocusRequest(null);
    input.focus();
    if (searchFocusRequest === 'select') input.select();
  }, [showSearch, searchFocusRequest]);

  const saveTree = useCallback(() => {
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
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTree();
    };
  }, [saveTree]);

  const selectedRow = rowByKey.get(visibleSelected)?.row;
  const hasSelectedRow = !!selectedRow;
  const selectedSource =
    sources.find((source) => source.id === selectedRow?.sourceId) ??
    sources.find((source) => source.active);
  const selectedProfile = selectedSource?.profile;
  const selectedSchema =
    selectedRow?.schema ??
    (selectedSource ? cache[selectedSource.id]?.searchPath[0] : undefined) ??
    'public';

  useEffect(() => {
    const listener = (event: Event) => {
      if (!(event instanceof CustomEvent) || !tree.current?.contains(document.activeElement))
        return;
      const detail = event.detail as { command: string; handled: boolean };
      if (!detail || typeof detail.command !== 'string' || !detail.command.startsWith('edit.'))
        return;
      if (detail.command === 'edit.copy' && selectedRow && selectedRow.kind !== 'folder')
        props.onCopy(rowReference(selectedRow));
      else if (detail.command === 'edit.find') beginSearch(showSearch ? search : '', true);
      detail.handled = true;
    };
    window.addEventListener('birdsql-explorer-command', listener);
    return () => window.removeEventListener('birdsql-explorer-command', listener);
  });

  const viewEntries = [
    { id: 'view.servers', label: 'Group Data Sources by Server', checked: showServers },
    { id: 'view.groups', label: 'Group Schema Objects', checked: showGroups },
    { id: 'view.types', label: 'Show Column Types', checked: showColumnTypes },
    { id: 'view.search', label: 'Show Search Field', checked: showSearch },
  ];

  return (
    <div className="database-explorer">
      <ExplorerHeader
        viewMenu={props.viewMenu}
        showSearch={showSearch}
        showToolbar={showToolbar}
        search={search}
        searchInputRef={searchInput}
        busy={props.busy}
        refreshing={props.refreshing}
        selectedSource={selectedSource}
        selectedProfile={selectedProfile}
        hasHide={!!props.onHide}
        hasRows={rows.length > 0}
        onOpenHeaderContextMenu={(x, y) => setMenu({ x, y, kind: 'header' })}
        onPopup={popup}
        onBeginSearch={(value) => beginSearch(value ?? '')}
        onSearchChange={setSearch}
        onDismissSearch={dismissSearch}
        onFocusBoundaryRow={(last) => focusRow(last ? rows[rows.length - 1].key : rows[0].key)}
        onExpandAll={expandAll}
        onCollapseAll={collapseAll}
        onHide={props.onHide}
        onAction={props.onAction}
        onManage={props.onManage}
        onRefreshSource={refreshSource}
        onDisconnectSource={disconnectSource}
        onQuery={query}
      />
      <div
        className="explorer-tree"
        role="tree"
        aria-label={
          props.projectName ? `${props.projectName} database objects` : 'Database objects'
        }
        ref={tree}
        onScroll={(event) => {
          const element = event.currentTarget;
          scrollPosition.current = element.scrollTop;
          setViewport({ top: element.scrollTop, height: element.clientHeight });
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(saveTree, 150);
        }}
        onFocusCapture={() => {
          treeHadFocus.current = true;
        }}
        onBlurCapture={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
            treeHadFocus.current = false;
        }}
      >
        <div
          className={virtualized ? 'explorer-window' : undefined}
          style={
            virtualized ? { height: offsets[offsets.length - 1], position: 'relative' } : undefined
          }
        >
          {visibleIndices.map((index) => {
            const row = rows[index];
            return (
              <ExplorerTreeRow
                key={row.key}
                row={row}
                index={index}
                virtualized={virtualized}
                offsetTop={offsets[index]}
                position={positions[index].position}
                size={positions[index].size}
                visibleSelected={visibleSelected}
                hasSelectedRow={hasSelectedRow}
                showColumnTypes={showColumnTypes}
                busy={props.busy}
                sourceError={row.sourceId ? props.sourceErrors?.[row.sourceId] : undefined}
                onSelect={setSelected}
                onNavigate={navigate}
                onContextMenu={rowMenu}
                onManage={props.onManage}
              />
            );
          })}
        </div>
        {props.refreshing && !props.metadata && (
          <div className="explorer-note">
            <LoaderCircle size={14} className="spin" />
            Introspecting…
          </div>
        )}
        {filter && !rows.length && (
          <div className="explorer-note" role="status">
            No matching objects.
          </div>
        )}
        {!sources.length && (
          <div className="explorer-start">
            <div className="explorer-start-icon">
              <Database size={25} />
            </div>
            <h3>Connect your database</h3>
            <p>PostgreSQL, Supabase, Neon and Railway. Paste a connection URL to get started.</p>
            <button
              className="primary-button"
              onClick={() => props.onAction('file.newConnection')}
              aria-label="Connect database"
            >
              <Plus size={14} />
              Add data source
            </button>
            <small>Have DataGrip connections? Use the Import tab in Data Sources.</small>
          </div>
        )}
      </div>
      {menu && (
        <ExplorerContextMenu
          menu={menu}
          viewEntries={viewEntries}
          showToolbar={showToolbar}
          showSearch={showSearch}
          menuDetailsReady={menuDetailsReady}
          busy={props.busy}
          restoreBlocked={props.restoreBlocked}
          hasHide={!!props.onHide}
          hasBackup={!!props.onBackup}
          hasRestore={!!props.onRestore}
          hasExportDdl={!!props.onExportDdl}
          hasDesignTable={!!props.onDesignTable}
          hasCompareSchemas={!!props.onCompareSchemas}
          hasDuplicateSource={!!props.onDuplicateSource}
          hasRenameProfile={!!props.onRenameProfile}
          hasRefreshObject={!!props.onRefreshObject}
          selectedSource={selectedSource}
          selectedSchema={selectedSchema}
          connection={props.connection}
          onClose={() => setMenu(null)}
          onHide={props.onHide}
          onBackup={props.onBackup}
          onRestore={props.onRestore}
          onExportDdl={props.onExportDdl}
          onDesignTable={props.onDesignTable}
          onCompareSchemas={props.onCompareSchemas}
          onManage={props.onManage}
          onRenameProfile={props.onRenameProfile}
          onDuplicateSource={props.onDuplicateSource}
          onRefreshObject={props.onRefreshObject}
          onOpenTable={props.onOpenTable}
          onInsert={props.onInsert}
          onCopy={props.onCopy}
          onQuery={props.onQuery}
          onAction={props.onAction}
          onToggleViewOption={(option) =>
            setView((previous) => ({ ...previous, [option]: !previous[option] }))
          }
          onToggleSearch={() => {
            if (showSearch) dismissSearch();
            else beginSearch();
          }}
          onRefreshSource={refreshSource}
          onDisconnectSource={disconnectSource}
        />
      )}
    </div>
  );
}
