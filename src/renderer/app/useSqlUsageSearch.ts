import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ImportedSource, ObjectUsages, ProjectSqlFiles, SchemaInfo } from '../../shared/types';
import { api } from '../api';
import { sessionIdentity } from '../connections/connectionIdentity';
import { definitionTarget } from '../editor/definitionNavigation';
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
import type { NavigationOriginLike } from './useProjectSqlFiles';

export interface UsagePopupState {
  symbol: SqlSymbol;
  owner: NavigationOriginLike;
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
}

interface UseSqlUsageSearchInput {
  projectId?: string;
  tabsRef: RefObject<Tab[]>;
  profilesRef: RefObject<ImportedSource[]>;
  sourceMetadata: Record<string, SchemaInfo>;
  publishTabs(update: (tabs: Tab[]) => Tab[]): void;
  nextTabNumber(): number;
  setProjectFiles(files: ProjectSqlFiles | null): void;
  setStatusError(message: string): void;
  navigationOrigin(): NavigationOriginLike | null;
  navigationOwnerCurrent(owner: NavigationOriginLike, requireActive?: boolean): boolean;
  rememberNavigation(owner: NavigationOriginLike): void;
  selectNavigation(owner: NavigationOriginLike): void;
  invalidateCatalog(): void;
  closeSymbolPopup(): void;
  loadCatalogUsages(symbol: SqlSymbol, owner: NavigationOriginLike): void;
}

export function useSqlUsageSearch({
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
  closeSymbolPopup,
  loadCatalogUsages,
}: UseSqlUsageSearchInput) {
  const [usagesPopup, setUsagesPopup] = useState<UsagePopupState | null>(null);
  const usageSequence = useRef(0);
  const usageAbort = useRef<AbortController | null>(null);
  const usageNavigationBusy = useRef(false);
  const usageNavigationSequence = useRef(0);

  useEffect(
    () => () => {
      usageAbort.current?.abort();
    },
    [],
  );

  function resetUsages() {
    usageSequence.current++;
    usageAbort.current?.abort();
    usageNavigationBusy.current = false;
    setUsagesPopup(null);
  }

  function openUsageDocuments(owner: NavigationOriginLike): SqlUsageDocument[] {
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

  async function loadUsageFiles(
    symbol: SqlSymbol,
    owner: NavigationOriginLike,
    targetProjectId: string,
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
      if (!response.ok || !response.value || response.value.projectId !== targetProjectId) {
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
          onProgress: (progress) => {
            if (valid())
              setUsagesPopup((previous) =>
                previous?.owner === owner
                  ? {
                      ...previous,
                      diskProgress: progress.searchedDocuments,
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
    closeSymbolPopup();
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
        .then((next) => {
          if (
            !controller.signal.aborted &&
            searchId === usageSequence.current &&
            navigationOwnerCurrent(owner)
          )
            setUsagesPopup((previous) =>
              previous?.owner === owner
                ? { ...previous, result: next, diskLoading: false }
                : previous,
            );
        })
        .catch((error) => {
          if (
            !controller.signal.aborted &&
            searchId === usageSequence.current &&
            navigationOwnerCurrent(owner)
          ) {
            const message =
              error instanceof Error && error.message.trim()
                ? error.message.trim()
                : 'Searching project SQL files failed.';
            setUsagesPopup((previous) =>
              previous?.owner === owner
                ? { ...previous, diskLoading: false, diskError: message }
                : previous,
            );
          }
        });
    }
    if (catalog && load) loadCatalogUsages(symbol, owner);
  }

  async function navigateUsage(usage: SqlUsage) {
    const popup = usagesPopup,
      document = popup?.documents.find((item) => item.id === usage.documentId);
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

  return {
    usagesPopup,
    setUsagesPopup,
    usageSequence,
    resetUsages,
    loadUsageFiles,
    findUsages,
    navigateUsage,
  };
}
