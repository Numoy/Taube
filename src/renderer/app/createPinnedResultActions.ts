import { formatDatabaseError } from './workbenchActions';
import type { Reply } from '../../shared/types';
import type { WorkspaceTab as Tab } from './workspaceTab';
import { serverIdentity } from '../connections/connectionIdentity';
import { pinnedRecipesAfterPage } from '../grid/pinnedResults';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { WorkbenchActionHandlers } from './workbenchActions';

interface PinnedResultLifecycle {
  gridResultIds(items: Tab[], executingId?: string, owner?: string): string[];
  manageGridResults(retain?: string[]): Promise<Reply<void>>;
  releaseGridResults(ids: string[], flush?: boolean): void;
  syncTransaction(): Promise<unknown>;
}

export function createPinnedResultActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'projects'>,
  handlers: Pick<WorkbenchActionHandlers, 'runExecution'>,
  lifecycle: PinnedResultLifecycle,
) {
  const { tabsRef, currentId, publishTabs } = workspace.editor;
  const {
    transactionRef,
    sessionTarget,
    gridDrafts,
    databaseApi,
    databaseSession,
    executionOperation,
    running,
    setRunning,
    databaseSessionId,
  } = workspace.sessions;
  const { profilesRef, modal, sourceCredentials } = workspace.sources;
  const { gridOperation, gridOperationOwner, setStatementIndex, setServiceOutput, coldSessionTab } =
    workspace.results;
  const { projectDialog, projectGeneration } = workspace.projects;
  const { setStatusError } = workspace.dialogs;
  const { projects } = projectScope;
  const { runExecution } = handlers;
  const { gridResultIds, manageGridResults, releaseGridResults, syncTransaction } = lifecycle;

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
      if (generation !== projectGeneration.current || target !== sessionTarget.current)
        return false;
      const tab = tabsRef.current.find((item) => item.id === tabId);
      return (
        !!tab &&
        tab.result?.statements[index] === original &&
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
    gridOperationOwner.current = { sessionId: databaseSessionId };
    const stop = new AbortController();
    databaseSession.set('preparing', { tabId, startedAt: Date.now(), stop });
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
      if (stop.signal.aborted) {
        fail('Canceled before loading the pinned result.');
        return;
      }
      databaseSession.set('preparing', null);
      const response = await databaseApi.restoreGridResult(recipe.spec);
      databaseSession.set('settlingPin', true);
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
      if (databaseSession.preparing?.stop === stop) databaseSession.set('preparing', null);
      try {
        if (generation === projectGeneration.current && target === sessionTarget.current) {
          await syncTransaction();
          await manageGridResults();
        }
      } finally {
        gridOperation.current = false;
        gridOperationOwner.current = null;
        databaseSession.set('settlingPin', false);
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
    selectResult,
    loadPinnedResult,
    restorePinnedResult,
    describePinnedPage,
  };
}
