import { useEffect, useMemo, type MutableRefObject } from 'react';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type {
  ConnectionConfig,
  ImportedSource,
  ProjectHistoryEntry,
  ProjectSchemaCache,
  ProjectSnippet,
  SchemaInfo,
} from '../../shared/types';
import { matchesSessionIdentity, serverIdentity } from '../connections/connectionIdentity';
import { sqlOutline } from '../editor/sqlStatements';
import { buildProjectSnapshot, type ResultTabSelection } from './workbenchSnapshot';
import type { ConsoleSession } from './consoleSessions';
import type { WorkspaceTab as Tab } from './workspaceTab';

export function useWorkbenchDerivedState({
  active,
  tabs,
  profiles,
  schemaCache,
  profileId,
  connection,
  metadata,
  currentSessionConfig,
  rightPanel,
  statementIndex,
  serviceOutput,
  resultSelections,
  databaseSessions,
  gridRevision,
  databaseRevision,
  history,
  snippets,
  sidebarWidth,
}: {
  active: Tab | null;
  tabs: Tab[];
  profiles: ImportedSource[];
  schemaCache: Record<string, ProjectSchemaCache>;
  profileId: string | null;
  connection: { readOnly?: boolean } | null;
  metadata: SchemaInfo | null;
  currentSessionConfig: ConnectionConfig | null | undefined;
  rightPanel: 'ai' | 'files' | 'structure' | null;
  statementIndex: number;
  serviceOutput: boolean;
  resultSelections: MutableRefObject<Map<string, ResultTabSelection>>;
  databaseSessions: MutableRefObject<Map<string, ConsoleSession>>;
  gridRevision: number;
  databaseRevision: number;
  history: ProjectHistoryEntry[];
  snippets: ProjectSnippet[];
  sidebarWidth: number;
}) {
  const selectedSourceId = active?.dataSourceId ?? null;
  const selectedConnectionConfig = profiles.find(
    (source) => source.id === selectedSourceId,
  )?.config;
  const schemaTargetLabel =
    active?.schemaName ?? (selectedConnectionConfig?.searchPath?.trim() || 'Connection default');
  const contextConnectionConfig = selectedConnectionConfig
    ? {
        ...selectedConnectionConfig,
        readOnly:
          connection && profileId === selectedSourceId
            ? (connection.readOnly ?? false)
            : selectedConnectionConfig.readOnly,
      }
    : undefined;
  const sourceMetadata = useMemo(
    () =>
      Object.fromEntries(
        profiles.flatMap((profile) => {
          const cached = schemaCache[profile.id];
          return matchesSessionIdentity(cached?.target, profile.config)
            ? [[profile.id, cached.schema]]
            : [];
        }),
      ),
    [profiles, schemaCache],
  );
  const savedSessionSource = profiles.find((profile) => profile.id === profileId);
  const validSessionSource =
    !!savedSessionSource &&
    !!currentSessionConfig &&
    serverIdentity(savedSessionSource.config) === serverIdentity(currentSessionConfig);
  const displayProfileId = validSessionSource ? profileId : null;
  const cachedMetadata = selectedSourceId ? (sourceMetadata[selectedSourceId] ?? null) : null;
  const selectedBaseMetadata =
    cachedMetadata ??
    (connection && validSessionSource && profileId === selectedSourceId ? metadata : null);
  const selectedMetadata = useMemo(
    () =>
      selectedBaseMetadata
        ? {
            ...selectedBaseMetadata,
            searchPath: active?.schemaName
              ? [active.schemaName]
              : connection && validSessionSource && profileId === selectedSourceId
                ? (metadata?.searchPath ?? selectedBaseMetadata.searchPath)
                : selectedBaseMetadata.searchPath,
          }
        : null,
    [
      selectedBaseMetadata,
      active?.schemaName,
      connection,
      validSessionSource,
      profileId,
      selectedSourceId,
      metadata?.searchPath,
    ],
  );
  const activeOutlineSql = rightPanel === 'structure' && active ? active.sql : null;
  const outline = useMemo(
    () =>
      activeOutlineSql !== null
        ? sqlOutline(
            EditorState.create({
              doc: activeOutlineSql,
              extensions: [sql({ dialect: PostgreSQL })],
            }),
          )
        : [],
    [activeOutlineSql],
  );
  const visibleResults =
    active?.result?.statements
      .map((result, index) => ({ result, index }))
      .filter((item) => !active.hiddenResults?.includes(item.index)) ?? [];
  const selectedResult =
    visibleResults.find((item) => item.index === statementIndex) ?? visibleResults[0];
  const statement = selectedResult?.result;
  const selectedRecipe = active?.pinnedResultRecipes?.find(
    (recipe) => recipe.id === active.resultRecipeIds?.[selectedResult?.index ?? -1],
  );
  const selectedColdRecipe =
    selectedRecipe && active?.coldResultRecipes?.includes(selectedRecipe.id)
      ? selectedRecipe
      : null;
  const outputSelected = serviceOutput || !selectedResult;
  useEffect(() => {
    if (active)
      resultSelections.current.set(active.id, { output: serviceOutput, index: statementIndex });
  }, [active, resultSelections, serviceOutput, statementIndex]);
  const projectSnapshot = useMemo(() => {
    void gridRevision;
    void databaseRevision;
    return buildProjectSnapshot({
      profiles,
      tabs,
      active,
      serviceOutput,
      statementIndex,
      resultSelections: resultSelections.current,
      databaseSessions: databaseSessions.current,
      history,
      snippets,
      sidebarWidth,
      schemaCache,
    });
  }, [
    profiles,
    tabs,
    active,
    history,
    snippets,
    sidebarWidth,
    schemaCache,
    serviceOutput,
    statementIndex,
    gridRevision,
    databaseRevision,
    resultSelections,
    databaseSessions,
  ]);

  return {
    selectedSourceId,
    selectedConnectionConfig,
    schemaTargetLabel,
    contextConnectionConfig,
    sourceMetadata,
    validSessionSource,
    displayProfileId,
    selectedMetadata,
    outline,
    visibleResults,
    selectedResult,
    statement,
    selectedColdRecipe,
    outputSelected,
    projectSnapshot,
  };
}
