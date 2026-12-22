import type { GridDraft } from '../grid/gridDrafts';
import type {
  ImportedSource,
  ProjectHistoryEntry,
  ProjectSchemaCache,
  ProjectSnippet,
} from '../../shared/types';
import { recoverGridEdits } from '../grid/gridRecovery';
import { coldPinnedResults, orderedPinnedRecipes } from '../grid/pinnedResults';
import { consoleSessionKey } from './consoleSessions';
import type { WorkspaceTab as Tab } from './workspaceTab';

export interface ResultTabSelection {
  output: boolean;
  index: number;
}

export function createColdSessionTab(
  tab: Tab,
  preserveRows: boolean,
  selection: ResultTabSelection | undefined,
): { tab: Tab; nextSelection?: ResultTabSelection } {
  const cold = coldPinnedResults(orderedPinnedRecipes(tab));
  if (preserveRows && tab.result)
    return {
      tab: {
        ...tab,
        result: {
          ...tab.result,
          statements: tab.result.statements.map((statement) => ({
            ...statement,
            edit: null,
            page: null,
            detached: true,
            exportToken: null,
            exportUnavailableReason: 'This result belongs to a previous connection.',
            readOnlyReason:
              'This result belongs to a previous connection. Run this query again to edit, sort, or page.',
          })),
        },
        resultIds: tab.result.statements.map(() => `local:${crypto.randomUUID()}`),
        retainedResults: tab.result.statements.map((_, index) => index),
        coldResultRecipes: cold.coldResultRecipes,
        error: null,
        resultSql: null,
        restoreErrors: {},
      },
    };
  const current = selection ?? { output: false, index: 0 };
  const recipeId = tab.resultRecipeIds?.[current.index];
  const nextSelection = {
    output: current.output || !cold.result,
    index: Math.max(0, cold.resultRecipeIds.indexOf(recipeId ?? '')),
  };
  return {
    tab: { ...tab, ...cold, error: null, resultSql: null, restoreErrors: {} },
    nextSelection,
  };
}

export interface SnapshotSessionOwner {
  drafts: { current: Map<string, GridDraft> };
  transactionRef: { current: { state: string } };
}

export function buildProjectSnapshot({
  profiles,
  tabs,
  active,
  serviceOutput,
  statementIndex,
  resultSelections,
  databaseSessions,
  history,
  snippets = [],
  sidebarWidth,
  schemaCache,
}: {
  profiles: ImportedSource[];
  tabs: Tab[];
  active: Tab | null;
  serviceOutput: boolean;
  statementIndex: number;
  resultSelections: Map<string, ResultTabSelection>;
  databaseSessions: Map<string, SnapshotSessionOwner>;
  history: ProjectHistoryEntry[];
  snippets?: ProjectSnippet[];
  sidebarWidth: number;
  schemaCache: Record<string, ProjectSchemaCache>;
}) {
  return {
    profiles,
    tabs: tabs
      .filter((tab) => !tab.definition)
      .map((tab) => {
        const {
          id,
          name,
          sql,
          savedSql,
          path,
          dataSourceId,
          schemaName,
          pinned,
          databaseSessionId,
          editorView,
        } = tab;
        const owner = databaseSessions.get(consoleSessionKey(tab));
        const recoveredEdits = [
          ...(tab.recoveredEdits ?? []),
          ...(tab.result?.statements.flatMap((result, index) => {
            const draft = result.edit && owner?.drafts.current.get(result.edit.token);
            const recovered = draft
              ? recoverGridEdits(result, draft, tab.resultSqls?.[index] ?? tab.resultSql ?? tab.sql)
              : null;
            return recovered ? [recovered] : [];
          }) ?? []),
        ];
        const pinnedResultRecipes = orderedPinnedRecipes(tab);
        const selection =
          tab.id === active?.id
            ? { output: serviceOutput, index: statementIndex }
            : resultSelections.get(tab.id);
        return {
          id,
          name,
          sql,
          savedSql,
          path,
          dataSourceId,
          schemaName,
          pinned,
          databaseSessionId,
          editorView,
          recoveredEdits,
          transactionInterrupted:
            tab.transactionInterrupted ||
            (owner?.transactionRef.current.state !== undefined &&
              owner.transactionRef.current.state !== 'idle'),
          pinnedResultRecipes,
          selectedPinnedResultId: selection?.output
            ? null
            : pinnedResultRecipes.find(
                (recipe) => recipe.id === tab.resultRecipeIds?.[selection?.index ?? 0],
              )?.id,
        };
      }),
    activeTabId: (active?.definition ? tabs.find((tab) => !tab.definition)?.id : active?.id) ?? '',
    history,
    snippets,
    sidebarWidth,
    schemaCache,
  };
}
