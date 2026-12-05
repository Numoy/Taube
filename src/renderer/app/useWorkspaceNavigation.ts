import { useRef, useState, type RefObject } from 'react';
import type {
  AppError,
  ConnectionConfig,
  ImportedSource,
  ObjectDefinition,
  ObjectUsage,
  ObjectUsages,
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
import { newTab, type WorkspaceTab as Tab } from './workspaceTab';
import { useProjectSqlFiles, type NavigationOriginLike } from './useProjectSqlFiles';
import { useSqlUsageSearch } from './useSqlUsageSearch';

type NavigationOrigin = NavigationOriginLike;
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
  const [symbolPopup, setSymbolPopup] = useState<{
    symbols: SqlSymbol[];
    mode: 'documentation' | 'declaration' | 'usages';
    selectIn: boolean;
  } | null>(null);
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
  const usagesFolderRef = useRef<{
    onChanged(projectId: string): boolean;
    onError(message: string): void;
  } | null>(null);

  const {
    projectFiles,
    setProjectFiles,
    projectFilesLoading,
    projectFilesError,
    refreshProjectFiles,
    changeProjectFolder,
    openProjectFile,
    resetProjectFiles,
  } = useProjectSqlFiles({
    projectId,
    projectGeneration,
    tabsRef,
    active,
    navigationInteraction,
    navigationOrigin,
    navigationOwnerCurrent,
    currentId,
    fileBusy,
    setFileBusy,
    selectTab,
    publishTabs,
    nextTabNumber,
    onFolderChanged: (id) => usagesFolderRef.current?.onChanged(id) ?? false,
    onFolderChangeError: (message) => usagesFolderRef.current?.onError(message),
  });

  const {
    usagesPopup,
    setUsagesPopup,
    usageSequence,
    resetUsages,
    loadUsageFiles,
    findUsages,
    navigateUsage,
  } = useSqlUsageSearch({
    projectId,
    tabsRef,
    profilesRef,
    sourceMetadata,
    publishTabs,
    nextTabNumber,
    setProjectFiles,
    setStatusError,
    navigationOrigin,
    navigationOwnerCurrent,
    rememberNavigation,
    selectNavigation,
    invalidateCatalog,
    closeSymbolPopup: () => setSymbolPopup(null),
    loadCatalogUsages: (symbol, owner) => void loadCatalog({ kind: 'usages', symbol, owner }),
  });

  usagesFolderRef.current = {
    onChanged: (targetProjectId) => {
      if (
        usagesPopup &&
        usagesPopup.searchId === usageSequence.current &&
        navigationOwnerCurrent(usagesPopup.owner)
      ) {
        void loadUsageFiles(
          usagesPopup.symbol,
          usagesPopup.owner,
          targetProjectId,
          usagesPopup.searchId,
        );
        return true;
      }
      return false;
    },
    onError: (message) => {
      if (usagesPopup)
        setUsagesPopup((previous) =>
          previous?.owner === usagesPopup.owner ? { ...previous, diskError: message } : previous,
        );
    },
  };

  function resetNavigation() {
    invalidateCatalog();
    resetProjectFiles();
    resetUsages();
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
    resetUsages();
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
