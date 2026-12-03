import type { WorkspaceState } from '../../shared/types';

export const gettingStartedKey = 'birdsql-getting-started';
const existingPreferenceKeys = [
  'birdsql-preferences',
  'fieldwork-theme',
  'birdsql-ai-width',
  'birdsql-ai-panel',
  'birdsql-ai-provider',
  'birdsql-local-model',
  'birdsql-ai-inline',
  'birdsql-auto-updates',
];

export function gettingStartedEligible(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return (
      storage.getItem(gettingStartedKey) === null &&
      existingPreferenceKeys.every((key) => storage.getItem(key) === null)
    );
  } catch {
    return false;
  }
}

export function pristineGettingStartedWorkspace(workspace: WorkspaceState): boolean {
  if (workspace.projects.length !== 1 || workspace.activeProjectId !== 'default') return false;
  const project = workspace.projects[0];
  if (
    project.id !== 'default' ||
    project.name !== 'Default' ||
    project.profiles.length ||
    project.history.length ||
    Object.keys(project.schemaCache ?? {}).length ||
    project.tabs.length !== 1
  )
    return false;
  const tab = project.tabs[0];
  const sql = 'SELECT current_database(), current_user;\n';
  return (
    project.activeTabId === 'default-query' &&
    tab.id === 'default-query' &&
    tab.name === 'Query 1' &&
    tab.sql === sql &&
    tab.savedSql === sql &&
    !tab.path &&
    !tab.dataSourceId &&
    !tab.databaseSessionId &&
    !tab.schemaName &&
    !tab.pinned &&
    !tab.pinnedResultRecipes?.length &&
    !tab.selectedPinnedResultId &&
    !tab.transactionInterrupted &&
    !tab.recoveredEdits?.length
  );
}

export function claimGettingStarted(
  workspace: WorkspaceState,
  eligibleAtStartup: boolean,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
): boolean {
  try {
    if (storage.getItem(gettingStartedKey) !== null) return false;
    storage.setItem(gettingStartedKey, '1');
    return eligibleAtStartup && pristineGettingStartedWorkspace(workspace);
  } catch {
    return false;
  }
}
