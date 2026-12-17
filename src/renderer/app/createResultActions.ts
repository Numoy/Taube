import { formatDatabaseError } from './workbenchActions';
import type {
  AppError,
  QueryResult,
  TransactionStatus,
  StatementResult,
  GridPageRequest,
  Reply,
} from '../../shared/types';
import { consoleSessionKey } from './consoleSessions';
import type { WorkspaceTab as Tab } from './workspaceTab';
import { gridChanges, type GridDraft } from '../grid/gridDrafts';
import { replaceResultTabs } from '../grid/ResultTabs';
import { pinnedRecipesAfterPage } from '../grid/pinnedResults';
import { recoverGridEdits } from '../grid/gridRecovery';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { DataSourceActions } from './useDataSourceActions';
import type { WorkbenchActionHandlers } from './workbenchActions';
import { createResultExportActions } from './createResultExportActions';
import { createPinnedResultActions } from './createPinnedResultActions';

export function createResultActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'jobs' | 'layout' | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'currentProject' | 'projectName' | 'projects'>,
  dataSources: Pick<DataSourceActions, 'refreshSchema'>,
  handlers: Pick<WorkbenchActionHandlers, 'runExecution'>,
) {
  const { tabsRef, currentId, publishTabs } = workspace.editor;
  const {
    transactionRef,
    setTransaction,
    sessionTarget,
    gridReleases,
    profileIdRef,
    setConnection,
    setTunnel,
    setProfileId,
    setMetadata,
    gridDrafts,
    databaseApi,
    databaseSession,
    executionOperation,
    connection,
    running,
    refreshing,
    databaseSessionId,
  } = workspace.sessions;
  const {
    gridOperation,
    gridOperationOwner,
    setPageBusy,
    setGridBusy,
    setGridRevision,
    setStatementIndex,
    setServiceOutput,
    resultSelections,
  } = workspace.results;
  const { projectGeneration } = workspace.projects;
  const { setStatusError } = workspace.dialogs;
  const { refreshSchema } = dataSources;

  function applyTransaction(status: TransactionStatus) {
    const interrupted =
      databaseSession.transactionUnverified ||
      transactionRef.current.state !== 'idle' ||
      transactionRef.current.gridPending;
    transactionRef.current = status;
    setTransaction(status);
    if (status.connectionLost) {
      sessionTarget.current = null;
      gridReleases.current.clear();
      profileIdRef.current = null;
      setConnection(null);
      setTunnel(null);
      setProfileId(null);
      setMetadata(null);
      publishTabs((previous) =>
        previous.map((tab) =>
          consoleSessionKey(tab) !== databaseSessionId
            ? tab
            : {
                ...tab,
                transactionInterrupted: tab.transactionInterrupted || interrupted,
                recoveredEdits: [
                  ...(tab.recoveredEdits ?? []),
                  ...(tab.result?.statements.flatMap((result, index) => {
                    const draft = result.edit && gridDrafts.current.get(result.edit.token);
                    const recovered = draft
                      ? recoverGridEdits(
                          result,
                          draft,
                          tab.resultSqls?.[index] ?? tab.resultSql ?? tab.sql,
                        )
                      : null;
                    return recovered ? [recovered] : [];
                  }) ?? []),
                ],
                result: tab.result
                  ? {
                      ...tab.result,
                      statements: tab.result.statements.map((result) => ({
                        ...result,
                        edit: null,
                        page: null,
                        detached: true,
                        exportToken: null,
                        exportUnavailableReason: 'This result belongs to a previous connection.',
                        readOnlyReason:
                          'The connection was lost. Reconnect and rerun the query before editing.',
                      })),
                    }
                  : null,
              },
        ),
      );
      setStatusError(
        'The database connection was lost. Revert remaining local edits before reconnecting. If the connection was lost during Commit, verify the saved rows after reconnecting.',
      );
    }
  }
  async function syncTransaction() {
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const response = await databaseApi.transactionStatus();
    if (
      generation === projectGeneration.current &&
      target === sessionTarget.current &&
      response.ok &&
      response.value
    )
      applyTransaction(response.value);
    return response;
  }

  async function checkTransaction() {
    if (databaseSession.busy || gridOperation.current || !databaseSession.connection) return;
    const generation = projectGeneration.current;
    databaseSession.set('checkingTransaction', true);
    try {
      const response = await syncTransaction();
      if (generation !== projectGeneration.current) return;
      if (!response.ok) setStatusError(formatDatabaseError(response.error));
      else if (response.value && !response.value.connectionLost) setStatusError('');
    } finally {
      databaseSession.set('checkingTransaction', false);
    }
  }
  function gridResultId(tab: Tab, index: number) {
    const id = tab.resultIds?.[index] ?? tab.result?.statements[index]?.edit?.resultId;
    return id && !id.startsWith('local:') ? id : null;
  }
  function gridResultIds(items: Tab[], executingId?: string, owner = databaseSessionId) {
    return [
      ...new Set(
        items
          .filter((tab) => consoleSessionKey(tab) === owner)
          .flatMap(
            (tab) =>
              tab.result?.statements.flatMap((_, index) => {
                if (
                  tab.hiddenResults?.includes(index) ||
                  (tab.id === executingId &&
                    !tab.pinnedResults?.includes(index) &&
                    !tab.resultTitles?.[index])
                )
                  return [];
                const id = gridResultId(tab, index);
                return id ? [id] : [];
              }) ?? [],
          ),
      ),
    ];
  }
  function manageGridResults(retain: string[] = []): Promise<Reply<void>> {
    const generation = projectGeneration.current;
    return databaseSession.manageResults(retain, () => generation === projectGeneration.current);
  }
  function releaseGridResults(ids: string[], flush = true) {
    ids.forEach((id) => gridReleases.current.add(id));
    if (
      flush &&
      ids.length &&
      sessionTarget.current &&
      !gridOperation.current &&
      !executionOperation.current
    )
      void manageGridResults();
  }
  function releaseReplacedResults(previous: Tab, nextIds: string[]) {
    const retained = new Set(nextIds);
    releaseGridResults(gridResultIds([previous]).filter((id) => !retained.has(id)));
  }
  function replaceGridResult(id: string, result: QueryResult, original: StatementResult) {
    const replacement = result.statements[0];
    const tab = tabsRef.current.find((item) => item.id === id);
    const index = tab?.result?.statements.indexOf(original) ?? -1;
    const resultId = tab && index >= 0 ? gridResultId(tab, index) : null;
    if (!replacement || !resultId || replacement.edit?.resultId !== resultId) {
      setStatusError(
        'The database returned a different result. Submitted changes remain uncommitted. Roll Back before continuing.',
      );
      return false;
    }
    publishTabs((previous) =>
      previous.map((item) =>
        item.id === id && item.result?.statements.includes(original)
          ? {
              ...item,
              pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement),
              result: {
                ...item.result,
                durationMs: item.retainedResults?.includes(index)
                  ? item.result.durationMs
                  : result.durationMs,
                statements: item.result.statements.map((statement) =>
                  statement === original ? replacement : statement,
                ),
              },
            }
          : item,
      ),
    );
    return true;
  }
  const exportActions = createResultExportActions(workspace, projectScope);
  const pinnedActions = createPinnedResultActions(workspace, projectScope, handlers, {
    gridResultIds,
    manageGridResults,
    releaseGridResults,
    syncTransaction,
  });
  async function requestGridPage(id: string, result: StatementResult, request: GridPageRequest) {
    if (
      !result.page ||
      !connection ||
      gridOperation.current ||
      running ||
      refreshing ||
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle' ||
      transactionRef.current.gridPending
    )
      throw new Error(
        'Commit, roll back, or revert pending changes before sorting, paging, counting, or reloading results.',
      );
    const tab = tabsRef.current.find((item) => item.id === id);
    const index = tab?.result?.statements.indexOf(result) ?? -1;
    const resultId = tab && index >= 0 ? gridResultId(tab, index) : null;
    if (
      !tab ||
      index < 0 ||
      !resultId ||
      tab.hiddenResults?.includes(index) ||
      tab.dataSourceId !== profileIdRef.current
    )
      throw new Error(
        'This result belongs to another data source. Execute its console again before browsing.',
      );
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const latest = tabsRef.current.find((item) => item.id === id);
      return (
        generation === projectGeneration.current &&
        target === sessionTarget.current &&
        latest?.dataSourceId === tab.dataSourceId &&
        latest?.schemaName === tab.schemaName &&
        latest?.result?.statements[index] === result &&
        gridResultId(latest, index) === resultId &&
        !latest.hiddenResults?.includes(index)
      );
    };
    gridOperation.current = true;
    gridOperationOwner.current = { sessionId: databaseSessionId };
    setPageBusy(true);
    setStatusError('');
    try {
      const retained = await manageGridResults(gridResultIds(tabsRef.current));
      if (!current()) return;
      if (!retained.ok) throw new Error(formatDatabaseError(retained.error));
      const response = await databaseApi.gridPage(
        result.page.token,
        request.offset,
        request.limit,
        request.sort,
        request.filters,
      );
      if (!current()) return;
      if (!response.ok) {
        const message = formatDatabaseError(response.error);
        setStatusError(message);
        throw new Error(message);
      }
      const replacement = response.value.statements[0];
      if (
        !replacement?.page ||
        replacement.page.token !== result.page.token ||
        replacement.edit?.resultId !== resultId
      )
        throw new Error(
          'The database returned an invalid result page. The previous page is preserved.',
        );
      await pinnedActions.describePinnedPage(id, resultId);
      if (!current()) return;
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === id && item.result?.statements[index] === result
            ? {
                ...item,
                pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement),
                result: {
                  ...item.result,
                  durationMs: item.retainedResults?.includes(index)
                    ? item.result.durationMs
                    : response.value.durationMs,
                  statements: item.result.statements.map((value, position) =>
                    position === index ? replacement : value,
                  ),
                },
              }
            : item,
        ),
      );
    } finally {
      try {
        if (generation === projectGeneration.current && target === sessionTarget.current) {
          await syncTransaction();
          await manageGridResults();
        }
      } finally {
        gridOperation.current = false;
        gridOperationOwner.current = null;
        setPageBusy(false);
      }
    }
  }
  async function submitGridDraft(id: string, result: StatementResult, draft: GridDraft) {
    if (!result.edit || gridOperation.current || running || refreshing) return false;
    const tab = tabsRef.current.find((item) => item.id === id);
    const index = tab?.result?.statements.indexOf(result) ?? -1;
    const resultId = tab && index >= 0 ? gridResultId(tab, index) : null;
    if (
      !tab ||
      index < 0 ||
      !resultId ||
      tab.hiddenResults?.includes(index) ||
      tab.dataSourceId !== profileIdRef.current
    )
      return false;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const latest = tabsRef.current.find((item) => item.id === id);
      return (
        generation === projectGeneration.current &&
        target === sessionTarget.current &&
        latest?.dataSourceId === tab.dataSourceId &&
        latest?.schemaName === tab.schemaName &&
        latest?.result?.statements[index] === result &&
        gridResultId(latest, index) === resultId &&
        !latest.hiddenResults?.includes(index)
      );
    };
    gridOperation.current = true;
    gridOperationOwner.current = { sessionId: databaseSessionId };
    setGridBusy(true);
    setStatusError('');
    try {
      const retained = await manageGridResults(gridResultIds(tabsRef.current));
      if (!current()) return false;
      if (!retained.ok) {
        setStatusError(formatDatabaseError(retained.error));
        return false;
      }
      const response = await databaseApi.submitGrid(result.edit.token, gridChanges(draft));
      if (!current()) return false;
      if (!response.ok) {
        setStatusError(formatDatabaseError(response.error));
        return false;
      }
      if (!replaceGridResult(id, response.value, result)) return false;
      gridDrafts.current.delete(result.edit.token);
      setGridRevision((value) => value + 1);
      return true;
    } finally {
      try {
        if (generation === projectGeneration.current && target === sessionTarget.current) {
          await syncTransaction();
          await manageGridResults();
        }
      } finally {
        gridOperation.current = false;
        gridOperationOwner.current = null;
        setGridBusy(false);
      }
    }
  }
  async function refreshGridTabs(items: Tab[]) {
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    for (const tab of items) {
      for (const [oldIndex] of (tab.result?.statements ?? []).entries()) {
        const resultId = gridResultId(tab, oldIndex);
        if (!resultId || tab.hiddenResults?.includes(oldIndex)) continue;
        const latest = tabsRef.current.find((item) => item.id === tab.id);
        const index =
          latest?.result?.statements.findIndex(
            (_, position) =>
              gridResultId(latest, position) === resultId &&
              !latest.hiddenResults?.includes(position),
          ) ?? -1;
        const result = latest?.result?.statements[index];
        if (
          !latest ||
          index < 0 ||
          !result ||
          latest.dataSourceId !== tab.dataSourceId ||
          latest.schemaName !== tab.schemaName
        )
          continue;
        const current = () => {
          const item = tabsRef.current.find((value) => value.id === tab.id);
          return (
            generation === projectGeneration.current &&
            target === sessionTarget.current &&
            item?.dataSourceId === tab.dataSourceId &&
            item?.schemaName === tab.schemaName &&
            item?.result?.statements[index] === result &&
            gridResultId(item, index) === resultId &&
            !item.hiddenResults?.includes(index)
          );
        };
        const refreshed = await databaseApi.refreshGridResult(resultId);
        if (!current()) continue;
        const replacement = refreshed.ok ? refreshed.value.statements[0] : null;
        if (refreshed.ok && replacement?.edit?.resultId === resultId) {
          publishTabs((previous) =>
            previous.map((item) =>
              item.id === tab.id && item.result?.statements[index] === result
                ? {
                    ...item,
                    pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement),
                    result: {
                      ...item.result,
                      durationMs: item.retainedResults?.includes(index)
                        ? item.result.durationMs
                        : refreshed.value.durationMs,
                      statements: item.result.statements.map((value, position) =>
                        position === index ? replacement : value,
                      ),
                    },
                  }
                : item,
            ),
          );
        } else {
          const failure = refreshed.ok
            ? { message: 'The database returned a different or empty result.' }
            : refreshed.error;
          publishTabs((previous) =>
            previous.map((item) =>
              item.id === tab.id && item.result?.statements[index] === result
                ? {
                    ...item,
                    result: {
                      ...item.result,
                      statements: item.result.statements.map((value, position) =>
                        position === index
                          ? {
                              ...value,
                              edit: null,
                              page: null,
                              detached: true,
                              exportToken: null,
                              exportUnavailableReason:
                                'This result belongs to a previous connection.',
                              readOnlyReason: `This result could not be refreshed safely: ${formatDatabaseError(failure)}`,
                            }
                          : value,
                      ),
                    },
                  }
                : item,
            ),
          );
          setStatusError(
            `The transaction finished, but a result could not be refreshed: ${formatDatabaseError(failure)}`,
          );
        }
      }
    }
  }
  async function finishGridTransaction(commit: boolean) {
    if (gridOperation.current || running || refreshing || !connection) return false;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const items = tabsRef.current.filter((tab) => gridResultIds([tab]).length);
    gridOperation.current = true;
    gridOperationOwner.current = { sessionId: databaseSessionId };
    setGridBusy(true);
    setStatusError('');
    try {
      if (commit) {
        const retained = await manageGridResults(gridResultIds(items));
        if (generation !== projectGeneration.current || target !== sessionTarget.current)
          return false;
        if (!retained.ok) {
          setStatusError(formatDatabaseError(retained.error));
          return false;
        }
        if (transactionRef.current.state === 'failed') {
          setStatusError('Roll back the failed transaction before committing.');
          return false;
        }
        for (const tab of items)
          for (const [index, result] of tab.result!.statements.entries()) {
            if (tab.hiddenResults?.includes(index)) continue;
            const draft = result.edit && gridDrafts.current.get(result.edit.token);
            if (!draft || !result.edit) continue;
            const resultId = gridResultId(tab, index);
            const current = () => {
              const item = tabsRef.current.find((value) => value.id === tab.id);
              return (
                generation === projectGeneration.current &&
                target === sessionTarget.current &&
                item?.dataSourceId === tab.dataSourceId &&
                item?.schemaName === tab.schemaName &&
                item?.result?.statements[index] === result &&
                gridResultId(item, index) === resultId &&
                !item.hiddenResults?.includes(index)
              );
            };
            if (!current()) return false;
            const response = await databaseApi.submitGrid(result.edit.token, gridChanges(draft));
            if (!current()) return false;
            if (!response.ok) {
              setStatusError(
                `${formatDatabaseError(response.error)} Submitted changes remain uncommitted; fix the pending edit or Roll Back.`,
              );
              return false;
            }
            if (!replaceGridResult(tab.id, response.value, result)) return false;
            gridDrafts.current.delete(result.edit.token);
            setGridRevision((value) => value + 1);
          }
      }
      const response = await databaseApi.finishTransaction(commit);
      if (generation !== projectGeneration.current || target !== sessionTarget.current)
        return false;
      if (!response.ok) {
        setStatusError(formatDatabaseError(response.error));
        const status = await syncTransaction();
        if (status.ok && status.value?.state === 'idle' && !status.value.connectionLost) {
          gridDrafts.current.clear();
          setGridRevision((value) => value + 1);
          await refreshGridTabs(items);
        }
        return false;
      }
      applyTransaction(response.value);
      if (response.value.connectionLost) return false;
      gridDrafts.current.clear();
      setGridRevision((value) => value + 1);
      await refreshGridTabs(items);
      if (databaseSession.catalogDirty) {
        databaseSession.catalogDirty = false;
        await refreshSchema(profileIdRef.current);
      }
      return true;
    } finally {
      try {
        if (generation === projectGeneration.current && target === sessionTarget.current) {
          await syncTransaction();
          await manageGridResults();
        }
      } finally {
        gridOperation.current = false;
        gridOperationOwner.current = null;
        setGridBusy(false);
      }
    }
  }
  function queryFailed(id: string, error: AppError, sql: string) {
    const previous = tabsRef.current.find((tab) => tab.id === id);
    if (previous)
      releaseReplacedResults(
        previous,
        replaceResultTabs({ statements: [], durationMs: 0, notices: [] }, previous).resultIds,
      );
    publishTabs((previous) =>
      previous.map((tab) => {
        if (tab.id !== id) return tab;
        const retained = replaceResultTabs({ statements: [], durationMs: 0, notices: [] }, tab);
        return {
          ...tab,
          result: retained.result.statements.length ? retained.result : null,
          resultTitles: retained.resultTitles,
          resultCaptions: retained.resultCaptions,
          resultSequence: retained.resultSequence,
          pinnedResults: retained.pinnedResults,
          retainedResults: retained.retainedResults,
          resultIds: retained.resultIds,
          resultRecipeIds: retained.resultRecipeIds,
          resultSqls: retained.resultSqls,
          hiddenResults: retained.hiddenResults,
          resultSql: sql,
          error,
        };
      }),
    );
    if (currentId.current === id) {
      setStatementIndex(0);
      setServiceOutput(true);
    } else resultSelections.current.set(id, { index: 0, output: true });
  }
  return {
    applyTransaction,
    checkTransaction,
    syncTransaction,
    gridResultId,
    gridResultIds,
    manageGridResults,
    releaseGridResults,
    releaseReplacedResults,
    ...exportActions,
    requestGridPage,
    submitGridDraft,
    refreshGridTabs,
    finishGridTransaction,
    queryFailed,
    selectResult: pinnedActions.selectResult,
    loadPinnedResult: pinnedActions.loadPinnedResult,
    restorePinnedResult: pinnedActions.restorePinnedResult,
  };
}

export type ResultActions = ReturnType<typeof createResultActions>;
