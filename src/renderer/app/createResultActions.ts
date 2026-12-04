import { formatDatabaseError } from './workbenchActions';
import type { JobOrigin } from './backgroundJobs';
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
import { serverIdentity } from '../connections/connectionIdentity';
import { gridChanges, type GridDraft } from '../grid/gridDrafts';
import { replaceResultTabs } from '../grid/ResultTabs';
import { pinnedRecipesAfterPage } from '../grid/pinnedResults';
import { recoverGridEdits } from '../grid/gridRecovery';
import type { ResultExportRequest, ResultExportResult } from '../../shared/types';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { DataSourceActions } from './useDataSourceActions';
import type { WorkbenchActionHandlers } from './workbenchActions';

export function createResultActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'jobs' | 'layout' | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'currentProject' | 'projectName' | 'projects'>,
  dataSources: Pick<DataSourceActions, 'refreshSchema'>,
  handlers: Pick<WorkbenchActionHandlers, 'runExecution'>,
) {
  const { tabsRef, active, currentId, publishTabs } = workspace.editor;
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
    setRunning,
    databaseSessionId,
  } = workspace.sessions;
  const { profilesRef, modal, sourceCredentials } = workspace.sources;
  const {
    gridOperation,
    setShowMonitor,
    resultExportOwners,
    foregroundResultExports,
    setExportProgress,
    gridOperationOwner,
    setPageBusy,
    setGridBusy,
    setGridRevision,
    setStatementIndex,
    setServiceOutput,
    resultSelections,
    coldSessionTab,
  } = workspace.results;
  const { projectDialog, projectGeneration } = workspace.projects;
  const { setActivityViewRequest, activity } = workspace.jobs;
  const { layout } = workspace.layout;
  const { setStatusError } = workspace.dialogs;
  const { currentProject, projectName, projects } = projectScope;
  const { refreshSchema } = dataSources;
  const { runExecution } = handlers;

  function applyTransaction(status: TransactionStatus) {
    const interrupted = transactionRef.current.state !== 'idle';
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
  function jobOrigin(sourceId: string | null): JobOrigin {
    return {
      projectId: currentProject?.id ?? 'default',
      projectName,
      sourceId,
      sourceName: profilesRef.current.find((source) => source.id === sourceId)?.config.name ?? null,
    };
  }
  function showActivity() {
    setShowMonitor(false);
    layout.setResultsVisible(true);
    layout.setServicesTreeVisible(true);
    setActivityViewRequest((value) => value + 1);
  }
  function backgroundResultExport() {
    for (const [id, owner] of resultExportOwners.current)
      if (owner === databaseSession) foregroundResultExports.current.delete(id);
    showActivity();
  }
  async function exportResult(request: ResultExportRequest): Promise<ResultExportResult | null> {
    const owner = databaseSession;
    if (owner.busy || gridOperation.current)
      throw new Error('Wait for this session’s current operation to finish before exporting.');
    const cancel = async () => {
      const response = await owner.api.cancelResultExport(request.exportId);
      if (!response.ok) throw new Error(formatDatabaseError(response.error));
      return response.value;
    };
    activity.begin({
      id: request.exportId,
      kind: 'export',
      label: 'Export query results',
      origin: jobOrigin(active?.dataSourceId ?? owner.profileId),
      cancel,
    });
    owner.set('exporting', true);
    resultExportOwners.current.set(request.exportId, owner);
    foregroundResultExports.current.add(request.exportId);
    setExportProgress(null);
    try {
      const response = await owner.api.exportResult(request);
      if (!response.ok) throw new Error(formatDatabaseError(response.error));
      if (response.value) {
        activity.update(request.exportId, {
          rows: response.value.rows,
          bytes: response.value.bytes,
        });
        activity.finish(request.exportId, { path: response.value.path });
      } else activity.canceled(request.exportId, 'No export destination was selected.');
      return response.value;
    } catch (error) {
      activity.fail(request.exportId, error);
      throw error;
    } finally {
      resultExportOwners.current.delete(request.exportId);
      foregroundResultExports.current.delete(request.exportId);
      owner.set('exporting', false);
      setExportProgress((previous) => (previous?.exportId === request.exportId ? null : previous));
    }
  }
  async function cancelResultExport(exportId: string) {
    await activity.cancel(exportId);
    const job = activity.jobs.find((job) => job.id === exportId);
    if (job?.state === 'running' && job.detail) throw new Error(job.detail);
  }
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
    gridOperationOwner.current = databaseSessionId;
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
      await describePinnedPage(id, resultId);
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
    gridOperationOwner.current = databaseSessionId;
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
    gridOperationOwner.current = databaseSessionId;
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
  function selectResult(tabId: string, index: number | null) {
    setServiceOutput(index === null);
    if (index === null) return;
    setStatementIndex(index);
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const recipeId = tab?.resultRecipeIds?.[index];
    if (recipeId && tab?.coldResultRecipes?.includes(recipeId)) loadPinnedResult(tabId, recipeId);
  }
  function loadPinnedResult(tabId: string, recipeId: string) {
    if (
      running ||
      executionOperation.current ||
      gridOperation.current ||
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle' ||
      modal ||
      sourceCredentials ||
      projectDialog ||
      projects.switching ||
      projects.lockedRef.current ||
      !projects.ready
    )
      return;
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const recipe = tab?.pinnedResultRecipes?.find((item) => item.id === recipeId);
    if (!tab || !recipe) return;
    const source = profilesRef.current.find((item) => item.id === recipe.sourceId);
    const failure = !recipe.spec
      ? (recipe.restoreReason ?? 'This result must be run manually from its original SQL.')
      : !source
        ? 'The original data source is no longer available. Restore it before loading this pinned result.'
        : recipe.sourceTarget !== serverIdentity(source.config)
          ? 'The original data source connection settings have changed. Open the original SQL and verify the target before running it.'
          : null;
    if (failure) {
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === tabId
            ? { ...item, restoreErrors: { ...item.restoreErrors, [recipeId]: failure } }
            : item,
        ),
      );
      return;
    }
    if (
      (tab.dataSourceId ?? null) !== recipe.sourceId ||
      (tab.schemaName ?? null) !== recipe.schemaName
    ) {
      releaseGridResults(gridResultIds([tab]));
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === tabId
            ? {
                ...coldSessionTab(item),
                dataSourceId: recipe.sourceId,
                schemaName: recipe.schemaName,
              }
            : item,
        ),
      );
    }
    void runExecution({
      execution: { sql: recipe.sql, offset: 0 },
      tabId,
      sourceId: recipe.sourceId,
      schemaName: recipe.schemaName,
      recipeId,
    });
  }
  async function restorePinnedResult(tabId: string, recipeId: string) {
    const origin = tabsRef.current.find((item) => item.id === tabId);
    const recipe = origin?.pinnedResultRecipes?.find((item) => item.id === recipeId);
    const index = origin?.resultRecipeIds?.indexOf(recipeId) ?? -1;
    const original = origin?.result?.statements[index];
    const source = profilesRef.current.find((item) => item.id === recipe?.sourceId);
    if (
      !origin ||
      !recipe?.spec ||
      !original ||
      !source ||
      recipe.sourceTarget !== serverIdentity(source.config) ||
      gridOperation.current ||
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle'
    )
      return;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      return (
        generation === projectGeneration.current &&
        target === sessionTarget.current &&
        tab?.result?.statements[index] === original &&
        tab.resultRecipeIds?.[index] === recipeId &&
        tab.pinnedResultRecipes?.some((item) => item.id === recipeId) &&
        !tab.hiddenResults?.includes(index) &&
        (tab.dataSourceId ?? null) === recipe.sourceId &&
        (tab.schemaName ?? null) === recipe.schemaName
      );
    };
    const fail = (message: string) =>
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === tabId
            ? { ...item, restoreErrors: { ...item.restoreErrors, [recipeId]: message } }
            : item,
        ),
      );
    gridOperation.current = true;
    gridOperationOwner.current = databaseSessionId;
    setRunning(tabId);
    setStatusError('');
    if (currentId.current === tabId) {
      setStatementIndex(index);
      setServiceOutput(false);
    }
    try {
      const retained = await manageGridResults(gridResultIds(tabsRef.current));
      if (!current()) return;
      if (!retained.ok) {
        fail(formatDatabaseError(retained.error));
        return;
      }
      const response = await databaseApi.restoreGridResult(recipe.spec);
      if (!current()) {
        if (
          response.ok &&
          generation === projectGeneration.current &&
          target === sessionTarget.current
        )
          releaseGridResults(
            response.value.statements.flatMap((result) =>
              result.edit?.resultId ? [result.edit.resultId] : [],
            ),
            false,
          );
        return;
      }
      if (!response.ok) {
        fail(formatDatabaseError(response.error));
        return;
      }
      const replacement = response.value.statements[0];
      const resultId = replacement?.edit?.resultId;
      if (!replacement?.page || !resultId || response.value.statements.length !== 1) {
        fail('The database returned an invalid restored result. The pinned tab is preserved.');
        return;
      }
      const held = await manageGridResults([...gridResultIds(tabsRef.current), resultId]);
      if (!current()) {
        releaseGridResults([resultId], false);
        return;
      }
      if (!held.ok) {
        releaseGridResults([resultId], false);
        fail(formatDatabaseError(held.error));
        return;
      }
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === tabId && item.result?.statements[index] === original
            ? {
                ...item,
                result: {
                  ...item.result,
                  statements: item.result.statements.map((value, position) =>
                    position === index ? replacement : value,
                  ),
                },
                resultIds: item.resultIds?.map((value, position) =>
                  position === index ? resultId : value,
                ),
                pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement),
                coldResultRecipes: item.coldResultRecipes?.filter((id) => id !== recipeId),
                restoreErrors: { ...item.restoreErrors, [recipeId]: '' },
              }
            : item,
        ),
      );
    } catch {
      if (current())
        fail(
          'Could not restore this pinned result. Its original SQL and page settings are preserved.',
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
        setRunning(null);
      }
    }
  }
  async function describePinnedPage(tabId: string, resultId: string) {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const index = tab?.resultIds?.indexOf(resultId) ?? -1;
    const recipeId = tab?.resultRecipeIds?.[index];
    if (!recipeId) return;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const response = await databaseApi.describeGridResult(resultId);
    if (
      generation !== projectGeneration.current ||
      target !== sessionTarget.current ||
      !response.ok
    )
      return;
    publishTabs((previous) =>
      previous.map((item) =>
        item.id === tabId && item.resultIds?.includes(resultId)
          ? {
              ...item,
              pinnedResultRecipes: item.pinnedResultRecipes?.map((recipe) =>
                recipe.id === recipeId
                  ? {
                      ...recipe,
                      spec: response.value,
                      sql: response.value.sql,
                      restoreReason: null,
                    }
                  : recipe,
              ),
            }
          : item,
      ),
    );
  }

  return {
    applyTransaction,
    syncTransaction,
    gridResultId,
    gridResultIds,
    manageGridResults,
    releaseGridResults,
    releaseReplacedResults,
    jobOrigin,
    showActivity,
    backgroundResultExport,
    exportResult,
    cancelResultExport,
    requestGridPage,
    submitGridDraft,
    refreshGridTabs,
    finishGridTransaction,
    queryFailed,
    selectResult,
    loadPinnedResult,
    restorePinnedResult,
  };
}

export type ResultActions = ReturnType<typeof createResultActions>;
