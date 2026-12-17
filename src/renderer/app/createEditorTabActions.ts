import { formatDatabaseError } from './workbenchActions';
import type { PinnedResultRecipe } from '../../shared/types';
import { api, sessionApi, closeDatabaseSession } from '../api';
import { consoleSessionKey, sessionHasWork } from './consoleSessions';
import type { WorkspaceTab as Tab } from './workspaceTab';
import { serverIdentity } from '../connections/connectionIdentity';
import { sqlFileTabName } from '../editor/sqlUsages';
import {
  resultTabTitle,
  resultSelectionAfterClose,
  type ResultTabAction,
} from '../grid/ResultTabs';
import { coldPinnedResults, orderedPinnedRecipes } from '../grid/pinnedResults';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { ResultActions } from './createResultActions';

export function createEditorTabActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'tools' | 'layout' | 'dialogs'
  >,
  projectScope: Pick<
    WorkbenchProject,
    'projects' | 'currentProject' | 'addTab' | 'navigation' | 'queryActions'
  >,
  resultActions: Pick<
    ResultActions,
    'gridResultIds' | 'releaseGridResults' | 'gridResultId' | 'manageGridResults'
  >,
) {
  const {
    publishTabs,
    publishClosedTabs,
    tabsRef,
    currentId,
    setCloseSaveError,
    setPendingClose,
    setUnsavedTab,
    closedTabs,
    active,
    keyboardQueryTab,
    setActiveId,
    editor,
    fileBusy,
    setFileBusy,
    unsavedTab,
    pendingClose,
    tabs,
  } = workspace.editor;
  const {
    databaseSessionId,
    databaseSessions,
    tabRunning,
    setSessionExecution,
    pendingExecution,
    running,
    connecting,
    refreshing,
    sessionTarget,
    databaseApi,
    gridDrafts,
  } = workspace.sessions;
  const { profilesRef } = workspace.sources;
  const {
    gridOperation,
    coldSessionTab,
    resultSelections,
    foregroundResultExports,
    setServiceOutput,
    setStatementIndex,
    gridOperationOwner,
    setGridBusy,
    statementIndex,
  } = workspace.results;
  const { closingRef, setClosing, projectGeneration } = workspace.projects;
  const { setServerMonitor } = workspace.tools;
  const { layout } = workspace.layout;
  const { setStatusError, setSourceMenu, setResultMenu, setRenameDialog } = workspace.dialogs;
  const { projects, currentProject, addTab } = projectScope;
  const { setEditorSelection } = projectScope.navigation;
  const { closeChooser } = projectScope.queryActions;
  const { gridResultIds, releaseGridResults, gridResultId, manageGridResults } = resultActions;

  async function closeTabs(ids: string[], confirmedId?: string, savedTab?: Tab) {
    if (closingRef.current) return;
    if (
      tabs.some(
        (tab) =>
          ids.includes(tab.id) && databaseSessions.current.get(consoleSessionKey(tab))?.exporting,
      )
    ) {
      setStatusError('Finish or cancel this session’s export before closing its query tab.');
      return;
    }
    if (
      gridOperation.current ||
      tabs.some(
        (tab) =>
          ids.includes(tab.id) &&
          tab.result?.statements.some(
            (item) =>
              item.edit &&
              databaseSessions.current
                .get(consoleSessionKey(tab))
                ?.drafts.current.has(item.edit.token),
          ),
      )
    ) {
      setStatusError('Submit or revert this result’s pending grid edits before closing its tab.');
      return;
    }
    const closingIds: string[] = [];
    let remainder: string[] = [];
    let prompt: string | null = null;
    for (const [index, id] of ids.entries()) {
      const tab = tabs.find((item) => item.id === id);
      if (!tab || tabRunning(tab)) continue;
      if (tab.sql !== tab.savedSql && id !== confirmedId) {
        prompt = id;
        remainder = ids.slice(index);
        break;
      }
      closingIds.push(id);
    }
    if (closingIds.length) {
      const remaining = tabs.filter((tab) => !closingIds.includes(tab.id));
      const closingTabs = tabs.filter((tab) => closingIds.includes(tab.id));
      const owners = [...new Set(closingTabs.map(consoleSessionKey))];
      for (const owner of owners) {
        const state = databaseSessions.current.get(owner);
        if (
          !remaining.some((tab) => consoleSessionKey(tab) === owner) &&
          state &&
          sessionHasWork(state)
        ) {
          setStatusError(
            state.transactionUnverified
              ? 'Check the transaction before closing this session’s last console.'
              : 'Commit or roll back this session before closing its last console.',
          );
          return;
        }
        if (
          owner &&
          !remaining.some((tab) => consoleSessionKey(tab) === owner) &&
          state?.connection &&
          state.busy
        ) {
          setStatusError(
            'Wait for this session’s connection check to finish before closing its last console.',
          );
          return;
        }
      }
      closingRef.current = true;
      setClosing(true);
      const generation = projectGeneration.current;
      try {
        for (const owner of owners) {
          const ids = gridResultIds(closingTabs, undefined, owner);
          if (owner && !remaining.some((tab) => consoleSessionKey(tab) === owner)) {
            if (databaseSessions.current.get(owner)?.busy) continue;
            const reply = await closeDatabaseSession(owner);
            if (generation !== projectGeneration.current) return;
            if (!reply.ok) {
              setStatusError(formatDatabaseError(reply.error));
              return;
            }
            databaseSessions.current.delete(owner);
            publishTabs((items) =>
              items.map((tab) =>
                consoleSessionKey(tab) === owner ? coldSessionTab(tab, true) : tab,
              ),
            );
          } else if (owner === databaseSessionId) releaseGridResults(ids);
          else if (ids.length) {
            const reply = await sessionApi(owner || null).manageGridResults([], ids);
            if (generation !== projectGeneration.current) return;
            if (!reply.ok) {
              setStatusError(formatDatabaseError(reply.error));
              return;
            }
          }
        }
        const openTabs = tabsRef.current;
        publishClosedTabs((previous) =>
          [
            ...previous,
            ...openTabs
              .filter((tab) => closingIds.includes(tab.id))
              .map((tab) => ({
                ...(tab.id === savedTab?.id ? savedTab : tab),
                result: null,
                error: null,
                pinnedResultRecipes: orderedPinnedRecipes(tab),
                resultIds: [],
                retainedResults: [],
              })),
          ].slice(-20),
        );
        publishTabs((items) => items.filter((tab) => !closingIds.includes(tab.id)));
        if (closingIds.includes(currentId.current)) {
          const index = openTabs.findIndex((tab) => tab.id === currentId.current);
          const neighbor =
            openTabs
              .slice(0, index)
              .reverse()
              .find((tab) => !closingIds.includes(tab.id)) ?? tabsRef.current[0];
          selectTab(neighbor?.id ?? '');
        }
      } finally {
        closingRef.current = false;
        setClosing(false);
      }
    }
    setCloseSaveError('');
    setPendingClose(remainder);
    setUnsavedTab(prompt);
  }
  function closeTab(id: string) {
    closeTabs([id]);
  }
  function reopenTab() {
    const tab = closedTabs.at(-1);
    if (!tab) return;
    publishClosedTabs((previous) => previous.slice(0, -1));
    const restored = {
      ...tab,
      id: crypto.randomUUID(),
      databaseSessionId: tab.databaseSessionId ? crypto.randomUUID() : null,
      ...coldPinnedResults(tab.pinnedResultRecipes),
      error: null,
    };
    const selection = resultSelections.current.get(tab.id);
    const recipeId = tab.resultRecipeIds?.[selection?.index ?? 0];
    resultSelections.current.set(restored.id, {
      index: Math.max(0, restored.resultRecipeIds.indexOf(recipeId ?? '')),
      output: selection?.output ?? false,
    });
    resultSelections.current.delete(tab.id);
    publishTabs((items) => [...items, restored]);
    selectTab(restored.id);
  }
  function closeTabGroup(action: string, id = active?.id) {
    const index = tabs.findIndex((tab) => tab.id === id);
    closeTabs(
      tabs
        .filter(
          (tab, position) =>
            action === 'all' ||
            (action === 'unpinned' && !tab.pinned) ||
            (action === 'other' && tab.id !== id) ||
            (action === 'unmodified' && tab.sql === tab.savedSql) ||
            (action === 'left' && position < index) ||
            (action === 'right' && position > index),
        )
        .map((tab) => tab.id),
    );
  }
  function pinTab(id = active?.id) {
    if (id)
      publishTabs((previous) =>
        previous.map((tab) => (tab.id === id ? { ...tab, pinned: !tab.pinned } : tab)),
      );
  }
  function selectTab(id: string, preserveSelection = false, focusTab = false) {
    if (foregroundResultExports.current.size) return;
    keyboardQueryTab.current = focusTab ? id : null;
    setSessionExecution(null);
    if (!preserveSelection) setEditorSelection(null);
    const selection = resultSelections.current.get(id);
    setServiceOutput(selection?.output ?? false);
    pendingExecution.current = null;
    closeChooser();
    setSourceMenu(false);
    setResultMenu(null);
    setActiveId(id);
    setStatementIndex(selection?.index ?? 0);
  }
  function resultTabAction(action: ResultTabAction, tabId: string, index: number) {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const result = tab?.result?.statements[index];
    if (!tab?.result || !result || tab.hiddenResults?.includes(index)) return;
    if (
      closingRef.current ||
      gridOperation.current ||
      running ||
      connecting ||
      refreshing ||
      projects.switching ||
      projects.lockedRef.current ||
      !projects.ready
    )
      return;
    if (action === 'result.pin') {
      if (tab.pinnedResults?.includes(index)) {
        publishTabs((previous) =>
          previous.map((item) =>
            item.id === tabId
              ? {
                  ...item,
                  pinnedResults: item.pinnedResults?.filter((position) => position !== index),
                }
              : item,
          ),
        );
        return;
      }
      const savedRecipe = tab.pinnedResultRecipes?.find(
        (recipe) => recipe.id === tab.resultRecipeIds?.[index],
      );
      if (savedRecipe && tab.coldResultRecipes?.includes(savedRecipe.id)) {
        publishTabs((previous) =>
          previous.map((item) =>
            item.id === tabId
              ? {
                  ...item,
                  pinnedResults: [...(item.pinnedResults ?? []), index],
                }
              : item,
          ),
        );
        return;
      }
      const resultId = gridResultId(tab, index);
      const generation = projectGeneration.current;
      const target = sessionTarget.current;
      gridOperation.current = true;
      gridOperationOwner.current = { sessionId: databaseSessionId };
      setGridBusy(true);
      void (async () => {
        const response = await manageGridResults(resultId ? [resultId] : []);
        if (!response.ok) {
          setStatusError(formatDatabaseError(response.error));
          return;
        }
        const described = resultId ? await databaseApi.describeGridResult(resultId) : null;
        const current = tabsRef.current.find((item) => item.id === tabId);
        if (
          generation !== projectGeneration.current ||
          target !== sessionTarget.current ||
          current?.result?.statements[index] !== result ||
          current.hiddenResults?.includes(index)
        )
          return;
        const source = profilesRef.current.find((profile) => profile.id === current.dataSourceId);
        const recipe: PinnedResultRecipe = {
          id: crypto.randomUUID(),
          sourceId: current.dataSourceId ?? null,
          sourceTarget: source ? serverIdentity(source.config) : null,
          schemaName: current.schemaName ?? null,
          title: current.resultTitles?.[index],
          caption: resultTabTitle(result, index, current.resultCaptions?.[index]),
          originalSql: current.resultSqls?.[index] || undefined,
          sql: described?.ok
            ? described.value.sql
            : (current.resultSqls?.[index] ?? current.resultSql ?? ''),
          spec: described?.ok ? described.value : null,
          restoreReason: described?.ok
            ? null
            : described
              ? formatDatabaseError(described.error)
              : 'This result cannot be restored automatically. Open its original SQL to run it manually.',
        };
        publishTabs((previous) =>
          previous.map((item) =>
            item.id === tabId
              ? {
                  ...item,
                  pinnedResults: [...(item.pinnedResults ?? []), index],
                  pinnedResultRecipes: [
                    ...(item.pinnedResultRecipes ?? []).filter(
                      (value) => value.id !== item.resultRecipeIds?.[index],
                    ),
                    recipe,
                  ],
                  resultRecipeIds: item.result!.statements.map((_, position) =>
                    position === index ? recipe.id : (item.resultRecipeIds?.[position] ?? null),
                  ),
                }
              : item,
          ),
        );
      })()
        .catch(() => setStatusError('The pinned result could not be saved. Try pinning it again.'))
        .finally(() => {
          gridOperation.current = false;
          gridOperationOwner.current = null;
          setGridBusy(false);
        });
      return;
    }
    if (action === 'result.rename') {
      setRenameDialog({
        kind: 'result',
        id: tab.id,
        index,
        name: resultTabTitle(
          result,
          index,
          tab.resultTitles?.[index] ?? tab.resultCaptions?.[index],
        ),
      });
      return;
    }
    const visible = tab.result.statements
      .map((_, position) => position)
      .filter((position) => !tab.hiddenResults?.includes(position));
    const closing = visible.filter(
      (position) =>
        action === 'result.closeAll' ||
        (action === 'result.closeOther'
          ? position !== index
          : action === 'result.closeUnpinned'
            ? !tab.pinnedResults?.includes(position)
            : position === index),
    );
    if (
      closing.some((position) => {
        const item = tab.result!.statements[position];
        return item.edit && gridDrafts.current.has(item.edit.token);
      })
    ) {
      setStatusError('Submit or revert pending grid edits before closing this result.');
      return;
    }
    const current =
      tabId === currentId.current
        ? statementIndex
        : (resultSelections.current.get(tabId)?.index ?? 0);
    const next = resultSelectionAfterClose(visible, current, closing);
    const hiddenResults = [...new Set([...(tab.hiddenResults ?? []), ...closing])];
    releaseGridResults(
      closing.flatMap((position) => {
        const resultId = gridResultId(tab, position);
        return resultId ? [resultId] : [];
      }),
    );
    publishTabs((previous) =>
      previous.map((item) =>
        item.id === tab.id
          ? {
              ...item,
              hiddenResults,
              pinnedResultRecipes: item.pinnedResultRecipes?.filter(
                (recipe) =>
                  !closing.some((position) => item.resultRecipeIds?.[position] === recipe.id),
              ),
            }
          : item,
      ),
    );
    if (tabId === currentId.current) {
      setStatementIndex(next ?? 0);
      if (next === null) setServiceOutput(true);
      document.getElementById(`result-tab-${tabId}-${next ?? 'output'}`)?.focus();
    } else
      resultSelections.current.set(tabId, {
        index: next ?? 0,
        output: next === null || !!resultSelections.current.get(tabId)?.output,
      });
  }
  function chooseServicesVisibility(visible: boolean | null) {
    layout.chooseServicesVisibility(visible, currentProject?.id);
    setServerMonitor((current) =>
      current?.opensDock ? { ...current, opensDock: false } : current,
    );
  }

  function maximizeEditor() {
    layout.toggleMaximized();
    editor.current?.focus();
  }

  async function openSqlFile() {
    if (fileBusy) return;
    const generation = projectGeneration.current;
    setFileBusy(true);
    try {
      const response = await api.openSqlFile();
      if (generation !== projectGeneration.current) return;
      if (!response.ok) {
        setStatusError(response.error.message);
        return;
      }
      if (!response.value) return;
      const file = response.value;
      const existing = tabsRef.current.find((tab) => tab.path === file.path);
      if (existing) {
        selectTab(existing.id);
        return;
      }
      const tab = addTab(file.sql);
      if (!tab) return;
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === tab.id ? { ...item, name: sqlFileTabName(file.name), path: file.path } : item,
        ),
      );
    } finally {
      setFileBusy(false);
    }
  }
  async function saveSqlFile(id = active?.id ?? '', saveAs = false) {
    const tab = tabsRef.current.find((item) => item.id === id);
    if (!tab || fileBusy) return false;
    if (tab.definition) {
      setStatusError('Copy the read-only definition to a SQL file to save a separate script.');
      return false;
    }
    const generation = projectGeneration.current;
    setStatusError('');
    setFileBusy(true);
    try {
      const response = await api.saveSqlFile(
        saveAs ? null : tab.path,
        tab.sql,
        tab.path ? { path: tab.path, sql: tab.savedSql } : null,
      );
      if (generation !== projectGeneration.current) return false;
      if (!response.ok) {
        if (id === unsavedTab) setCloseSaveError(response.error.message);
        else setStatusError(response.error.message);
        return false;
      }
      if (!response.value) return false;
      const saved = {
        path: response.value.path,
        name: sqlFileTabName(response.value.name),
        savedSql: tab.sql,
      };
      publishTabs((previous) =>
        previous.map((item) => (item.id === id ? { ...item, ...saved } : item)),
      );
      const latest = tabsRef.current.find((item) => item.id === id) ?? tab;
      return { ...latest, ...saved };
    } finally {
      setFileBusy(false);
    }
  }
  async function saveClosingTab(saveAs = false) {
    if (!unsavedTab) return;
    const saved = await saveSqlFile(unsavedTab, saveAs);
    if (!saved) return;
    setCloseSaveError('');
    if (tabsRef.current.find((tab) => tab.id === unsavedTab)?.sql === saved.savedSql) {
      await closeTabs(pendingClose, unsavedTab, saved);
    }
  }

  return {
    closeTabs,
    closeTab,
    reopenTab,
    closeTabGroup,
    pinTab,
    selectTab,
    resultTabAction,
    chooseServicesVisibility,
    maximizeEditor,
    openSqlFile,
    saveSqlFile,
    saveClosingTab,
  };
}

export type EditorTabActions = ReturnType<typeof createEditorTabActions>;
