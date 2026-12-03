import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  AppError,
  ConnectionConfig,
  ImportedSource,
  ObjectDefinition,
  ObjectUsage,
  ObjectUsages,
  ProjectSqlFiles,
  SchemaInfo,
} from '../../shared/types';
import { api } from '../api';
import { connectionErrorText, sourceSettingsBlocked } from '../connections/connection';
import { sessionIdentity } from '../connections/connectionIdentity';
import type { ExplorerReveal } from '../explorer/DatabaseExplorer';
import {
  definitionDeclarations,
  definitionKey,
  definitionSymbol,
  definitionTarget,
} from '../editor/definitionNavigation';
import type { EditorHandle } from '../editor/Editor';
import type { SqlSymbol } from '../editor/sqlNavigation';
import {
  findSqlUsages,
  findSqlUsagesAsync,
  mergeSqlUsageDocuments,
  relocateSqlUsage,
  sqlFileTabName,
  type SqlUsage,
  type SqlUsageDocument,
  type SqlUsageResult,
} from '../editor/sqlUsages';
import { newTab, type WorkspaceTab as Tab } from './workspaceTab';

type NavigationOrigin = {
  tabId: string;
  sql: string;
  sourceId: string | null;
  schemaName: string | null;
  sourceTarget: string;
  generation: number;
  from: number;
  to: number;
};
type UsagePopup = {
  symbol: SqlSymbol;
  owner: NavigationOrigin;
  projectId: string;
  documents: SqlUsageDocument[];
  result: SqlUsageResult;
  catalog?: ObjectUsages;
  loading: boolean;
  error?: string;
  diskLoading: boolean;
  diskProgress?: number;
  diskError?: string;
  diskWarnings: string[];
  roots: string[];
  aliases: Record<string, string>;
  diskTruncated: boolean;
  navigating?: boolean;
  searchId: number;
};
type CatalogRequest = { kind: 'definition' | 'usages'; symbol: SqlSymbol; owner: NavigationOrigin };

interface NavigationOptions {
  projectId?: string;
  projectGeneration: RefObject<number>;
  closingRef: RefObject<boolean>;
  active: Tab | null;
  tabsRef: RefObject<Tab[]>;
  currentId: RefObject<string>;
  editor: RefObject<EditorHandle | null>;
  navigationInteraction: RefObject<number>;
  profilesRef: RefObject<ImportedSource[]>;
  sourceMetadata: Record<string, SchemaInfo>;
  selectedMetadata: SchemaInfo | null;
  explorerSourceId: string | null;
  symbolNavigationBlocked: boolean;
  fileBusy: boolean;
  setFileBusy(busy: boolean): void;
  selectTab(id: string, preserveSelection?: boolean): void;
  publishTabs(update: (tabs: Tab[]) => Tab[]): void;
  forgetEditor(tabId: string): void;
  nextTabNumber(): number;
  revealExplorer(): void;
  ensureCredentials(source: ImportedSource): Promise<boolean>;
  sourceConfig(source: ImportedSource): ConnectionConfig;
  reviewSourceSettings(
    source: ImportedSource,
    request: { sourceId: string; kind: CatalogRequest['kind'] },
  ): void;
  navigationFailure(error: AppError, source: ImportedSource, kind: CatalogRequest['kind']): void;
  setStatusError(message: string): void;
}

export function useWorkspaceNavigation({
  projectId,
  projectGeneration,
  closingRef,
  active,
  tabsRef,
  currentId,
  editor,
  navigationInteraction,
  profilesRef,
  sourceMetadata,
  selectedMetadata,
  explorerSourceId,
  symbolNavigationBlocked,
  fileBusy,
  setFileBusy,
  selectTab,
  publishTabs,
  forgetEditor,
  nextTabNumber,
  revealExplorer,
  ensureCredentials,
  sourceConfig,
  reviewSourceSettings,
  navigationFailure,
  setStatusError,
}: NavigationOptions) {
  const selectedSourceId = active?.dataSourceId ?? null;
  const [symbolPopup, setSymbolPopup] = useState<{
    symbols: SqlSymbol[];
    mode: 'documentation' | 'declaration' | 'usages';
    selectIn: boolean;
  } | null>(null);
  const [usagesPopup, setUsagesPopup] = useState<UsagePopup | null>(null);
  const usageSequence = useRef(0);
  const usageAbort = useRef<AbortController | null>(null);
  const usageNavigationBusy = useRef(false);
  const usageNavigationSequence = useRef(0);
  const [projectFiles, setProjectFiles] = useState<ProjectSqlFiles | null>(null);
  const [projectFilesLoading, setProjectFilesLoading] = useState(false);
  const [projectFilesError, setProjectFilesError] = useState('');
  const projectFilesSequence = useRef(0);
  const [definitionLoading, setDefinitionLoading] = useState(false);
  const catalogSequence = useRef(0);
  const pendingCatalogRequest = useRef<CatalogRequest | null>(null);
  const [navigationHistory, setNavigationHistory] = useState<{
    back: NavigationOrigin[];
    forward: NavigationOrigin[];
  }>({ back: [], forward: [] });
  const [editorSelection, setEditorSelection] = useState<{
    tabId: string;
    from: number;
    to: number;
    id: number;
  } | null>(null);
  const editorSelectionSequence = useRef(0);
  const [explorerReveal, setExplorerReveal] = useState<ExplorerReveal | null>(null);
  const revealSequence = useRef(0);

  useEffect(
    () => () => {
      usageAbort.current?.abort();
    },
    [],
  );

  function resetNavigation() {
    invalidateCatalog();
    projectFilesSequence.current++;
    setProjectFiles(null);
    setProjectFilesError('');
    setProjectFilesLoading(false);
    setUsagesPopup(null);
    setSymbolPopup(null);
    setNavigationHistory({ back: [], forward: [] });
    setEditorSelection(null);
    setExplorerReveal(null);
  }

  function navigationOrigin(): NavigationOrigin | null {
    if (!active) return null;
    const source = profilesRef.current.find((source) => source.id === active.dataSourceId);
    return {
      tabId: active.id,
      sql: active.sql,
      sourceId: active.dataSourceId ?? null,
      schemaName: active.schemaName ?? null,
      sourceTarget: source ? sessionIdentity(source.config) : '',
      generation: projectGeneration.current,
      ...(editor.current?.location() ?? { from: 0, to: 0 }),
    };
  }
  function navigationOwnerCurrent(owner: NavigationOrigin, requireActive = true) {
    const tab = tabsRef.current.find((tab) => tab.id === owner.tabId);
    const source = profilesRef.current.find((source) => source.id === owner.sourceId);
    return (
      !closingRef.current &&
      owner.generation === projectGeneration.current &&
      (!requireActive || currentId.current === owner.tabId) &&
      tab?.sql === owner.sql &&
      (tab?.dataSourceId ?? null) === owner.sourceId &&
      (tab?.schemaName ?? null) === owner.schemaName &&
      (source ? sessionIdentity(source.config) : '') === owner.sourceTarget &&
      (!tab?.definition || tab.definition.sourceTarget === owner.sourceTarget)
    );
  }
  function rememberNavigation(owner: NavigationOrigin) {
    setNavigationHistory((previous) => ({
      back: [...previous.back, owner].slice(-100),
      forward: [],
    }));
  }
  function selectNavigation(owner: NavigationOrigin) {
    if (!navigationOwnerCurrent(owner, false)) {
      setStatusError('This navigation location changed or was closed.');
      return;
    }
    setEditorSelection({
      tabId: owner.tabId,
      from: owner.from,
      to: owner.to,
      id: ++editorSelectionSequence.current,
    });
    selectTab(owner.tabId, true);
  }
  function navigateHistory(direction: 'back' | 'forward') {
    invalidateCatalog();
    const destination = navigationHistory[direction].at(-1);
    const current = navigationOrigin();
    if (!destination || !current) return;
    const other = direction === 'back' ? 'forward' : 'back';
    setNavigationHistory((previous) => ({
      ...previous,
      [direction]: previous[direction].slice(0, -1),
      [other]: [...previous[other], current].slice(-100),
    }));
    selectNavigation(destination);
  }
  function cancelCatalogRequest() {
    catalogSequence.current++;
    pendingCatalogRequest.current = null;
    setDefinitionLoading(false);
  }

  async function retryCatalog(request: CatalogRequest, config?: ConnectionConfig) {
    if (request.kind === 'usages') findUsages(request.symbol, request.owner, false);
    return loadCatalog(request, config);
  }

  function invalidateCatalog() {
    usageAbort.current?.abort();
    usageSequence.current++;
    usageNavigationSequence.current++;
    usageNavigationBusy.current = false;
    cancelCatalogRequest();
  }
  async function loadCatalog(request: CatalogRequest, supplied?: ConnectionConfig) {
    const { owner, symbol, kind } = request;
    const target = definitionTarget(symbol);
    const source = profilesRef.current.find((source) => source.id === owner.sourceId);
    if (!target || !source || !navigationOwnerCurrent(owner)) return false;
    pendingCatalogRequest.current = request;
    if (sourceSettingsBlocked(source)) {
      setUsagesPopup(null);
      reviewSourceSettings(source, { sourceId: source.id, kind });
      return false;
    }
    const sequence = ++catalogSequence.current;
    if (kind === 'definition') setDefinitionLoading(true);
    try {
      if (
        (!supplied && !(await ensureCredentials(source))) ||
        sequence !== catalogSequence.current ||
        !navigationOwnerCurrent(owner)
      )
        return false;
      const config = supplied ?? sourceConfig(source);
      const response =
        kind === 'definition'
          ? await api.objectDefinition(config, target)
          : await api.objectUsages(config, target);
      if (sequence !== catalogSequence.current || !navigationOwnerCurrent(owner)) return false;
      if (!response.ok) {
        const message = connectionErrorText(response.error, config);
        if (
          ['28P01', 'SSH_AUTH_FAILED', 'SSH_HOST_KEY_UNKNOWN'].includes(response.error.code ?? '')
        ) {
          setUsagesPopup(null);
          navigationFailure(response.error, source, kind);
        } else {
          pendingCatalogRequest.current = null;
          if (kind === 'usages')
            setUsagesPopup((previous) =>
              previous ? { ...previous, loading: false, error: message } : null,
            );
          else setStatusError(message);
        }
        return false;
      }
      pendingCatalogRequest.current = null;
      if (kind === 'usages') {
        setUsagesPopup((previous) =>
          previous?.owner === owner
            ? { ...previous, loading: false, catalog: response.value as ObjectUsages }
            : previous,
        );
        return true;
      }
      const definition = response.value as ObjectDefinition;
      const key = definitionKey(owner.sourceTarget, definition.target);
      const previous = tabsRef.current.find(
        (tab) =>
          tab.definition &&
          definitionKey(tab.definition.sourceTarget, tab.definition.target) === key,
      );
      const tab: Tab = {
        ...newTab(0, definition.sql),
        id: previous?.sql === definition.sql ? previous.id : crypto.randomUUID(),
        name: definition.title,
        savedSql: definition.sql,
        dataSourceId: source.id,
        schemaName: target.schema,
        definition: { ...definition, sourceTarget: owner.sourceTarget },
      };
      rememberNavigation(owner);
      if (previous && previous.sql !== definition.sql) forgetEditor(previous.id);
      publishTabs((tabs) => [
        ...tabs.filter((item) => item.id !== tab.id && item.id !== previous?.id),
        tab,
      ]);
      setEditorSelection({
        tabId: tab.id,
        from: definition.range?.from ?? 0,
        to: definition.range?.to ?? 0,
        id: ++editorSelectionSequence.current,
      });
      selectTab(tab.id, true);
      setStatusError('');
      return true;
    } catch {
      if (sequence === catalogSequence.current && navigationOwnerCurrent(owner)) {
        const message = 'The database definition service could not be reached. Try again.';
        if (kind === 'usages')
          setUsagesPopup((previous) =>
            previous ? { ...previous, loading: false, error: message } : null,
          );
        else setStatusError(message);
      }
      return false;
    } finally {
      if (sequence === catalogSequence.current) setDefinitionLoading(false);
    }
  }
  function openUsageDocuments(owner: NavigationOrigin): SqlUsageDocument[] {
    return tabsRef.current
      .filter((tab) => !tab.definition || tab.definition.sourceTarget === owner.sourceTarget)
      .map((tab) => {
        const metadata = tab.dataSourceId ? (sourceMetadata[tab.dataSourceId] ?? null) : null;
        return {
          id: tab.id,
          name: `${tab.name}.sql`,
          path: tab.path ?? undefined,
          sourceId: tab.dataSourceId ?? null,
          sql: tab.sql,
          kind: tab.definition ? 'ddl' : tab.path ? 'file' : 'console',
          declarations: tab.definition?.declarations,
          metadata:
            metadata && tab.schemaName ? { ...metadata, searchPath: [tab.schemaName] } : metadata,
        };
      });
  }
  async function refreshProjectFiles() {
    const generation = projectGeneration.current,
      sequence = ++projectFilesSequence.current;
    if (!projectId) return null;
    setProjectFilesLoading(true);
    setProjectFilesError('');
    const response = await api.projectSqlFiles(
      tabsRef.current.flatMap((tab) => (tab.path ? [tab.path] : [])),
    );
    if (generation !== projectGeneration.current || sequence !== projectFilesSequence.current)
      return null;
    setProjectFilesLoading(false);
    if (!response.ok) {
      setProjectFilesError(response.error.message);
      return null;
    }
    if (!response.value || response.value.projectId !== projectId) {
      setProjectFilesError('The SQL folder response does not belong to this project.');
      return null;
    }
    setProjectFiles(response.value);
    return response.value;
  }
  async function changeProjectFolder(remove?: string) {
    if (fileBusy || !projectId) return;
    const generation = projectGeneration.current,
      popup = usagesPopup;
    projectFilesSequence.current++;
    setFileBusy(true);
    setProjectFilesLoading(false);
    setProjectFilesError('');
    try {
      const response = remove
        ? await api.removeProjectSqlFolder(remove)
        : await api.addProjectSqlFolder();
      if (generation !== projectGeneration.current) return;
      if (!response.ok) {
        setProjectFilesError(response.error.message);
        if (popup)
          setUsagesPopup((previous) =>
            previous?.owner === popup.owner
              ? { ...previous, diskError: response.error.message }
              : previous,
          );
        return;
      }
      if (response.value.projectId !== projectId) {
        setProjectFilesError('The SQL folder response does not belong to this project.');
        return;
      }
      setProjectFiles(response.value);
      if (
        popup &&
        popup.searchId === usageSequence.current &&
        navigationOwnerCurrent(popup.owner)
      ) {
        void loadUsageFiles(popup.symbol, popup.owner, projectId, popup.searchId);
      } else await refreshProjectFiles();
    } finally {
      if (generation === projectGeneration.current) setFileBusy(false);
    }
  }
  async function openProjectFile(path: string) {
    if (fileBusy || !projectId) return;
    const generation = projectGeneration.current,
      ticket = navigationInteraction.current,
      owner = navigationOrigin();
    const existing = tabsRef.current.find(
      (tab) => tab.path && (projectFiles?.aliases[tab.path] ?? tab.path) === path,
    );
    if (existing) {
      selectTab(existing.id);
      return;
    }
    setFileBusy(true);
    setProjectFilesError('');
    try {
      const response = await api.readProjectSqlFile(path);
      if (
        generation !== projectGeneration.current ||
        ticket !== navigationInteraction.current ||
        (owner ? !navigationOwnerCurrent(owner) : !!currentId.current)
      )
        return;
      if (!response.ok) {
        setProjectFilesError(response.error.message);
        return;
      }
      if (response.value.projectId !== projectId || response.value.path !== path) {
        setProjectFilesError('The SQL file identity changed. Refresh the project folders.');
        return;
      }
      const opened = tabsRef.current.find(
        (tab) => tab.path && (projectFiles?.aliases[tab.path] ?? tab.path) === response.value.path,
      );
      if (opened) {
        selectTab(opened.id);
        return;
      }
      const sql = response.value.sql.replace(/\r\n?/g, '\n');
      const tab: Tab = {
        ...newTab(nextTabNumber(), sql),
        name: sqlFileTabName(response.value.name),
        path: response.value.path,
        dataSourceId: selectedSourceId,
        schemaName: active?.schemaName ?? null,
      };
      publishTabs((previous) => [...previous, tab]);
      selectTab(tab.id);
    } finally {
      if (generation === projectGeneration.current) setFileBusy(false);
    }
  }
  async function loadUsageFiles(
    symbol: SqlSymbol,
    owner: NavigationOrigin,
    projectId: string,
    searchId: number,
    preserveError = '',
  ) {
    if (searchId !== usageSequence.current || !navigationOwnerCurrent(owner)) return;
    setUsagesPopup((previous) =>
      previous?.owner === owner
        ? { ...previous, diskLoading: true, diskError: preserveError || undefined }
        : previous,
    );
    const controller = new AbortController();
    usageAbort.current?.abort();
    usageAbort.current = controller;
    const valid = () =>
      !controller.signal.aborted &&
      searchId === usageSequence.current &&
      navigationOwnerCurrent(owner);
    try {
      const response = await api.projectSqlFiles(
        tabsRef.current.flatMap((tab) => (tab.path ? [tab.path] : [])),
      );
      if (!valid()) return;
      if (!response.ok || !response.value || response.value.projectId !== projectId) {
        const error = response.ok
          ? 'The SQL folder response does not belong to this project.'
          : response.error.message;
        setUsagesPopup((previous) =>
          previous?.owner === owner
            ? { ...previous, diskLoading: false, diskError: error }
            : previous,
        );
        return;
      }
      const snapshot = response.value;
      setProjectFiles(snapshot);
      const metadata = owner.sourceId ? (sourceMetadata[owner.sourceId] ?? null) : null;
      const boundMetadata =
        metadata && owner.schemaName ? { ...metadata, searchPath: [owner.schemaName] } : metadata;
      const documents = mergeSqlUsageDocuments(
        openUsageDocuments(owner),
        snapshot.files,
        snapshot.aliases,
        owner.sourceId,
        boundMetadata,
      );
      const result = await findSqlUsagesAsync(
        { documentId: owner.tabId, sourceId: owner.sourceId, symbol },
        documents,
        {
          signal: controller.signal,
          onProgress: (result) => {
            if (valid())
              setUsagesPopup((previous) =>
                previous?.owner === owner
                  ? {
                      ...previous,
                      diskProgress: result.searchedDocuments,
                      documents,
                      roots: snapshot.roots,
                      aliases: snapshot.aliases,
                      diskWarnings: snapshot.warnings,
                      diskTruncated: snapshot.truncated,
                    }
                  : previous,
              );
          },
        },
      );
      if (valid())
        setUsagesPopup((previous) =>
          previous?.owner === owner
            ? {
                ...previous,
                result,
                documents,
                diskLoading: false,
                diskError: preserveError || undefined,
                roots: snapshot.roots,
                aliases: snapshot.aliases,
                diskWarnings: snapshot.warnings,
                diskTruncated: snapshot.truncated,
              }
            : previous,
        );
    } catch (error) {
      if (valid())
        setUsagesPopup((previous) =>
          previous?.owner === owner
            ? {
                ...previous,
                diskLoading: false,
                diskError:
                  error instanceof Error
                    ? error.message
                    : 'Project SQL files could not be searched.',
              }
            : previous,
        );
    }
  }
  function findUsages(symbol: SqlSymbol, owner = navigationOrigin(), load = true) {
    if (!owner || !navigationOwnerCurrent(owner) || !projectId) return;
    invalidateCatalog();
    const searchId = usageSequence.current;
    const documents = openUsageDocuments(owner);
    const result = findSqlUsages(
      { documentId: owner.tabId, sourceId: owner.sourceId, symbol },
      documents,
      { maxDocuments: 100, maxBytes: 2_097_152, maxIdentifiers: 10_000 },
    );
    const catalog = !symbol.range && !!definitionTarget(symbol) && !!owner.sourceId;
    setSymbolPopup(null);
    setStatusError('');
    setUsagesPopup({
      symbol,
      owner,
      projectId,
      documents,
      result,
      loading: catalog,
      diskLoading: !symbol.range || result.truncated,
      diskProgress: 0,
      diskWarnings: [],
      roots: [],
      aliases: {},
      diskTruncated: false,
      searchId,
    });
    if (!symbol.range) void loadUsageFiles(symbol, owner, projectId, searchId);
    else if (result.truncated) {
      const controller = new AbortController();
      usageAbort.current = controller;
      void findSqlUsagesAsync(
        { documentId: owner.tabId, sourceId: owner.sourceId, symbol },
        documents,
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (
              !controller.signal.aborted &&
              searchId === usageSequence.current &&
              navigationOwnerCurrent(owner)
            )
              setUsagesPopup((previous) =>
                previous?.owner === owner
                  ? { ...previous, diskProgress: progress.searchedDocuments }
                  : previous,
              );
          },
        },
      )
        .then((result) => {
          if (
            !controller.signal.aborted &&
            searchId === usageSequence.current &&
            navigationOwnerCurrent(owner)
          )
            setUsagesPopup((previous) =>
              previous?.owner === owner ? { ...previous, result, diskLoading: false } : previous,
            );
        })
        .catch(() => {});
    }
    if (catalog && load) void loadCatalog({ kind: 'usages', symbol, owner });
  }
  async function navigateUsage(usage: SqlUsage) {
    const popup = usagesPopup,
      document = popup?.documents.find((document) => document.id === usage.documentId);
    if (!popup || !document || usageNavigationBusy.current || !navigationOwnerCurrent(popup.owner))
      return;
    const navigationTicket = ++usageNavigationSequence.current;
    const valid = () =>
      navigationTicket === usageNavigationSequence.current &&
      popup.searchId === usageSequence.current &&
      navigationOwnerCurrent(popup.owner);
    const fail = (message: string) => {
      if (valid()) {
        setUsagesPopup((previous) =>
          previous?.owner === popup.owner
            ? { ...previous, navigating: false, diskError: message }
            : previous,
        );
        if (document.path)
          void loadUsageFiles(popup.symbol, popup.owner, popup.projectId, popup.searchId, message);
      }
    };
    usageNavigationBusy.current = true;
    setUsagesPopup((previous) =>
      previous?.owner === popup.owner ? { ...previous, navigating: true } : previous,
    );
    try {
      let latest = tabsRef.current.find(
        (tab) =>
          tab.id === document.id ||
          (document.path && tab.path && (popup.aliases[tab.path] ?? tab.path) === document.path),
      );
      let currentSql = latest?.sql ?? document.sql;
      if (!latest && document.path) {
        const response = await api.readProjectSqlFile(document.path);
        if (!valid()) return;
        if (!response.ok) {
          fail(response.error.message);
          return;
        }
        if (response.value.projectId !== popup.projectId || response.value.path !== document.path) {
          fail('The SQL file identity changed. Refresh Find Usages.');
          return;
        }
        currentSql = response.value.sql;
        latest = tabsRef.current.find(
          (tab) => tab.path && (popup.aliases[tab.path] ?? tab.path) === document.path,
        );
        if (latest) currentSql = latest.sql;
      }
      if (!valid()) return;
      if (
        latest &&
        (latest.dataSourceId ?? (latest.path ? popup.owner.sourceId : null)) !== usage.sourceId
      ) {
        fail('This file now uses another data source. Refresh Find Usages.');
        return;
      }
      const moved = relocateSqlUsage(
        { documentId: popup.owner.tabId, sourceId: popup.owner.sourceId, symbol: popup.symbol },
        document,
        usage,
        currentSql,
      );
      if (!moved) {
        fail(
          'This SQL file changed and the reference is no longer uniquely identifiable. Refresh Find Usages.',
        );
        return;
      }
      if (!latest) {
        if (!document.path) {
          fail('This SQL document was closed. Refresh Find Usages.');
          return;
        }
        const sql = currentSql.replace(/\r\n?/g, '\n');
        latest = {
          ...newTab(nextTabNumber(), sql),
          name: sqlFileTabName(document.name),
          path: document.path,
          dataSourceId: popup.owner.sourceId,
          schemaName: popup.owner.schemaName,
        };
        const created = latest;
        publishTabs((previous) => [...previous, created]);
      }
      rememberNavigation(popup.owner);
      setUsagesPopup(null);
      invalidateCatalog();
      const destinationSource = profilesRef.current.find(
        (source) => source.id === latest!.dataSourceId,
      );
      selectNavigation({
        ...popup.owner,
        tabId: latest.id,
        sql: latest.sql,
        sourceId: latest.dataSourceId ?? null,
        sourceTarget: destinationSource ? sessionIdentity(destinationSource.config) : '',
        schemaName: latest.schemaName ?? null,
        from: moved.from,
        to: moved.to,
      });
    } finally {
      if (navigationTicket === usageNavigationSequence.current) usageNavigationBusy.current = false;
      if (valid())
        setUsagesPopup((previous) =>
          previous?.owner === popup.owner ? { ...previous, navigating: false } : previous,
        );
    }
  }
  function navigateCatalogUsage(usage: ObjectUsage) {
    const owner = usagesPopup?.owner;
    if (!owner || !navigationOwnerCurrent(owner)) return;
    setUsagesPopup(null);
    invalidateCatalog();
    void loadCatalog({
      kind: 'definition',
      symbol: definitionSymbol(usage.target, selectedMetadata),
      owner,
    });
  }
  function navigateSymbol(symbol: SqlSymbol, selectIn = false) {
    invalidateCatalog();
    setSymbolPopup(null);
    const owner = navigationOrigin();
    if (!owner) return;
    if (symbol.range && !selectIn) {
      if (owner.from >= symbol.range.from && owner.to <= symbol.range.to) {
        findUsages(symbol, owner);
        return;
      }
      rememberNavigation(owner);
      setEditorSelection({
        tabId: owner.tabId,
        from: symbol.range.from,
        to: symbol.range.to,
        id: ++editorSelectionSequence.current,
      });
      return;
    }
    if (!selectIn) {
      const location = editor.current?.location();
      if (
        active?.definition &&
        location &&
        definitionDeclarations(active.definition, selectedMetadata).some(
          (item) => location.from >= item.from && location.to <= item.to,
        )
      ) {
        findUsages(symbol, owner);
        return;
      }
      if (!definitionTarget(symbol) || !owner.sourceId) {
        setStatusError('This symbol has no database definition.');
        return;
      }
      void loadCatalog({ kind: 'definition', symbol, owner });
      return;
    }
    const sourceId = explorerSourceId;
    if (
      !sourceId ||
      !symbol.schema ||
      !['table', 'column', 'routine', 'type'].includes(symbol.kind)
    ) {
      setStatusError('This symbol has no cached database declaration.');
      requestAnimationFrame(() => editor.current?.focus());
      return;
    }
    revealExplorer();
    setStatusError('');
    setExplorerReveal({
      requestId: ++revealSequence.current,
      sourceId,
      schema: symbol.tableInfo?.schema ?? symbol.schema,
      table:
        symbol.kind === 'column'
          ? (symbol.tableInfo?.name ?? symbol.table)
          : symbol.kind === 'table'
            ? (symbol.tableInfo?.name ?? symbol.name)
            : undefined,
      column: symbol.kind === 'column' ? (symbol.columnInfo?.name ?? symbol.name) : undefined,
      routine: symbol.routineInfo
        ? { name: symbol.routineInfo.name, arguments: symbol.routineInfo.arguments }
        : undefined,
      type: symbol.kind === 'type' ? symbol.name : undefined,
    });
  }
  function showSqlSymbol(
    mode: 'documentation' | 'declaration' | 'usages',
    selectIn: boolean,
    focus: Element | null | undefined,
  ) {
    if (!active || !focus?.closest('.cm-editor') || symbolNavigationBlocked) return;
    invalidateCatalog();
    const symbols = (editor.current?.symbols() ?? []).flatMap((symbol) => {
      if (!selectIn) return [symbol];
      if (symbol.kind === 'alias' && symbol.tableInfo)
        return [
          {
            ...symbol,
            kind: 'table' as const,
            name: symbol.tableInfo.name,
            schema: symbol.tableInfo.schema,
            range: undefined,
          },
        ];
      return ['table', 'column', 'routine', 'type'].includes(symbol.kind) && symbol.schema
        ? [symbol]
        : [];
    });
    if (!symbols.length) {
      setStatusError('No cached SQL declaration was found at the caret.');
      return;
    }
    setStatusError('');
    if (mode === 'usages' && symbols.length === 1) findUsages(symbols[0]);
    else if (mode === 'declaration' && symbols.length === 1) navigateSymbol(symbols[0], selectIn);
    else setSymbolPopup({ symbols, mode, selectIn });
  }

  return {
    resetNavigation,
    editorSelection,
    setEditorSelection,
    explorerReveal,
    definitionLoading,
    navigationHistory,
    symbolPopup,
    setSymbolPopup,
    usagesPopup,
    setUsagesPopup,
    pendingCatalogRequest,
    projectFiles,
    projectFilesLoading,
    projectFilesError,
    refreshProjectFiles,
    changeProjectFolder,
    openProjectFile,
    navigationOrigin,
    navigationOwnerCurrent,
    rememberNavigation,
    navigateHistory,
    invalidateCatalog,
    cancelCatalogRequest,
    retryCatalog,
    loadCatalog,
    findUsages,
    navigateUsage,
    navigateCatalogUsage,
    navigateSymbol,
    showSqlSymbol,
  };
}
