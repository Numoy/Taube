import { formatDatabaseError } from './workbenchActions';
import type { ExecutionRequest } from './useQueryActions';
import { relatedQuerySql, type RelatedRecordRequest } from '../grid/relatedRecords';
import { useEffect, useRef } from 'react';
import type { ConnectionConfig, TableInfo, StatementResult } from '../../shared/types';
import { staleCatalog } from '../explorer/catalogCache';
import { sessionApi, closeDatabaseSession } from '../api';
import { consoleSessionKey, sessionHasWork } from './consoleSessions';
import { connectionErrorText, sourceSettingsBlocked } from '../connections/connection';
import { serverIdentity } from '../connections/connectionIdentity';
import { quoteIdentifier } from '../editor/completion';
import { replaceResultTabs } from '../grid/ResultTabs';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { WorkbenchAssistant } from './useWorkbenchAssistant';
import type { DataSourceActions } from './useDataSourceActions';
import type { ResultActions } from './createResultActions';

export function useConsoleExecution(
  workspace: Pick<
    WorkbenchState,
    | 'editor'
    | 'sessions'
    | 'sources'
    | 'results'
    | 'projects'
    | 'assistant'
    | 'layout'
    | 'preferences'
    | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'projects' | 'addTab' | 'navigation'>,
  sqlAssistant: Pick<WorkbenchAssistant, 'connectAssistantSource'>,
  dataSources: Pick<
    DataSourceActions,
    | 'refreshSchema'
    | 'manage'
    | 'reviewSourceSettings'
    | 'connect'
    | 'introspectSource'
    | 'refreshObject'
    | 'connectSource'
  >,
  resultActions: Pick<
    ResultActions,
    | 'restorePinnedResult'
    | 'gridResultIds'
    | 'releaseReplacedResults'
    | 'queryFailed'
    | 'applyTransaction'
    | 'refreshGridTabs'
    | 'releaseGridResults'
    | 'syncTransaction'
  >,
) {
  const { tabs, tabsRef, currentId, setHistory, editor, active, publishTabs, setActiveId } =
    workspace.editor;
  const {
    gridDrafts,
    transactionRef,
    sessionTarget,
    databaseSession,
    setMetadata,
    profileIdRef,
    executionOperation,
    running,
    connecting,
    refreshing,
    pendingExecution,
    sessionExecution,
    setSessionExecution,
    retiringSessions,
    databaseSessions,
    setSessionCleanupRevision,
    sessionCleanupRevision,
    connection,
    lastConnectFailure,
    finishExecutionOperation,
    profileId,
    databaseSessionId,
  } = workspace.sessions;
  const {
    setSchemaCache,
    profilesRef,
    ensureCredentials,
    sourceConfig,
    setSourceCredentials,
    setSourceErrors,
    pendingSourceRequest,
    setModal,
  } = workspace.sources;
  const {
    gridOperation,
    setServiceOutput,
    setStatementIndex,
    resultSelections,
    coldSessionTab,
    gridBusy,
    pageBusy,
    gridOperationOwner,
  } = workspace.results;
  const { closing, closingRef, projectGeneration } = workspace.projects;
  const { aiSessionCleanup } = workspace.assistant;
  const { layout } = workspace.layout;
  const { preferences } = workspace.preferences;
  const { setStatusError, setSourceMenu } = workspace.dialogs;
  const { projects, addTab } = projectScope;
  const { pendingCatalogRequest, retryCatalog, navigationOrigin, rememberNavigation } =
    projectScope.navigation;
  const { connectAssistantSource } = sqlAssistant;
  const {
    refreshSchema,
    manage,
    reviewSourceSettings,
    connect,
    introspectSource,
    refreshObject,
    connectSource,
  } = dataSources;
  const {
    restorePinnedResult,
    gridResultIds,
    releaseReplacedResults,
    queryFailed,
    applyTransaction,
    refreshGridTabs,
    releaseGridResults,
    syncTransaction,
  } = resultActions;

  async function execute(
    sql: string,
    id: string,
    offset = 0,
    table?: { schema: string; name: string; related?: RelatedRecordRequest },
    recipeId?: string,
  ) {
    if (recipeId) {
      await restorePinnedResult(id, recipeId);
      return;
    }
    if (gridOperation.current || gridDrafts.current.size) {
      setStatusError('Submit or revert pending grid edits before running another query.');
      return;
    }
    const previousTransaction = transactionRef.current;
    const priorResults = tabsRef.current.filter((tab) => gridResultIds([tab]).length);
    const origin = tabsRef.current.find((tab) => tab.id === id);
    if (!origin) return;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const tab = tabsRef.current.find((item) => item.id === id);
      return (
        generation === projectGeneration.current &&
        target === sessionTarget.current &&
        !!tab &&
        consoleSessionKey(tab) === databaseSessionId &&
        (tab.dataSourceId ?? null) === (origin.dataSourceId ?? null) &&
        (tab.schemaName ?? null) === (origin.schemaName ?? null)
      );
    };
    const retainedIds = gridResultIds(tabsRef.current, id);
    await databaseSession.query({
      tabId: id,
      sql,
      table,
      initialPageSize: preferences.defaultPageSize,
      retain: retainedIds,
      release: gridResultIds([origin]).filter((resultId) => !retainedIds.includes(resultId)),
      isCurrent: current,
      isSessionCurrent: () => generation === projectGeneration.current,
      onStart: () => {
        if (currentId.current === id) setServiceOutput(false);
        setStatusError('');
      },
      onError: (error) => setStatusError(formatDatabaseError(error)),
      onResult: (response) => {
        if (response.ok) {
          if (
            response.value.statements.some((statement) =>
              /^(CREATE|ALTER|DROP|COMMENT|GRANT|REVOKE)\b/i.test(statement.command),
            )
          ) {
            databaseSession.catalogDirty = true;
            if (databaseSession.metadata) setMetadata(staleCatalog(databaseSession.metadata));
            const source = profileIdRef.current;
            if (source)
              setSchemaCache((previous) =>
                previous[source]
                  ? {
                      ...previous,
                      [source]: {
                        ...previous[source],
                        schema: staleCatalog(previous[source].schema),
                      },
                    }
                  : previous,
              );
          }
          const previous = tabsRef.current.find((tab) => tab.id === id) ?? origin;
          const replacement = replaceResultTabs(response.value, previous, sql);
          releaseReplacedResults(previous, replacement.resultIds);
          publishTabs((items) =>
            items.map((tab) =>
              tab.id === id
                ? {
                    ...tab,
                    result: replacement.result,
                    resultTitles: replacement.resultTitles,
                    resultCaptions: replacement.resultCaptions,
                    resultSequence: replacement.resultSequence,
                    pinnedResults: replacement.pinnedResults,
                    retainedResults: replacement.retainedResults,
                    resultIds: replacement.resultIds,
                    resultRecipeIds: replacement.resultRecipeIds,
                    resultSqls: replacement.resultSqls,
                    hiddenResults: replacement.hiddenResults,
                    resultSql: sql,
                    error: null,
                  }
                : tab,
            ),
          );
          setHistory((previous) =>
            [
              {
                sql,
                time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                duration: response.value.durationMs,
              },
              ...previous,
            ].slice(0, 30),
          );
          if (currentId.current === id) setStatementIndex(replacement.selectedIndex);
          else
            resultSelections.current.set(id, { index: replacement.selectedIndex, output: false });
        } else {
          queryFailed(id, response.error, sql);
          if (response.error.position && currentId.current === id)
            editor.current?.focusExecutionError({ sql, offset }, response.error.position);
        }
      },
      onSettled: async (status) => {
        if (generation !== projectGeneration.current) return;
        if (status.ok && status.value) applyTransaction(status.value);
        if (
          status.ok &&
          status.value &&
          !status.value.connectionLost &&
          ((previousTransaction.state !== 'idle' && status.value.state === 'idle') ||
            (previousTransaction.gridPending && !status.value.gridPending))
        )
          await refreshGridTabs(priorResults);
        if (
          status.ok &&
          status.value?.state === 'idle' &&
          !status.value.connectionLost &&
          databaseSession.catalogDirty
        ) {
          databaseSession.catalogDirty = false;
          await refreshSchema(profileIdRef.current);
        }
      },
    });
  }

  function selectSource(id: string | null, schemaName: string | null = null) {
    setSourceMenu(false);
    if (
      !active ||
      active.definition ||
      executionOperation.current ||
      running ||
      connecting ||
      refreshing
    )
      return;
    if (
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle' ||
      gridOperation.current
    ) {
      setStatusError(
        'Commit, roll back, or revert pending changes before changing the console data source or schema.',
      );
      pendingExecution.current = null;
      return;
    }
    releaseGridResults(gridResultIds([active]));
    publishTabs((previous) =>
      previous.map((tab) =>
        tab.id === active.id ? { ...coldSessionTab(tab), dataSourceId: id, schemaName } : tab,
      ),
    );
    const pending = pendingExecution.current;
    pendingExecution.current = null;
    if (pending && pending.tabId === active.id && id)
      void runExecution({ ...pending, sourceId: id, schemaName });
  }
  const runExecutionRef = useRef(runExecution);
  runExecutionRef.current = runExecution;

  useEffect(() => {
    if (
      !sessionExecution ||
      executionOperation.current ||
      databaseSession.exporting ||
      running ||
      connecting ||
      refreshing ||
      gridBusy ||
      pageBusy ||
      closing ||
      projects.switching ||
      !projects.ready
    )
      return;
    const tab = tabsRef.current.find((item) => item.id === sessionExecution.tabId);
    if (!tab) {
      setSessionExecution(null);
      return;
    }
    if (consoleSessionKey(tab) !== databaseSessionId) return;
    setSessionExecution(null);
    void runExecutionRef.current(sessionExecution);
  }, [
    sessionExecution,
    databaseSessionId,
    databaseSession,
    running,
    connecting,
    refreshing,
    gridBusy,
    pageBusy,
    closing,
    projects.switching,
    projects.ready,
    sessionCleanupRevision,
    executionOperation,
    setSessionExecution,
    tabsRef,
  ]);

  const cleanupTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (cleanupTimer.current !== null) {
        window.clearTimeout(cleanupTimer.current);
        cleanupTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (
      retiringSessions.current ||
      closing ||
      executionOperation.current ||
      connecting ||
      refreshing ||
      running ||
      gridBusy ||
      pageBusy ||
      sessionExecution ||
      projects.switching
    )
      return;
    const generation = projectGeneration.current;
    const unused = [...databaseSessions.current.entries()]
      .filter(
        ([key, state]) =>
          key &&
          !tabsRef.current.some((tab) => consoleSessionKey(tab) === key) &&
          !sessionHasWork(state) &&
          !state.busy,
      )
      .sort(
        ([left], [right]) =>
          Number((aiSessionCleanup.current.get(right) ?? 0) > 0) -
          Number((aiSessionCleanup.current.get(left) ?? 0) > 0),
      );
    if (!unused.length) return;
    retiringSessions.current = true;
    void (async () => {
      for (const [key, state] of unused) {
        if (
          generation !== projectGeneration.current ||
          closingRef.current ||
          executionOperation.current ||
          gridOperation.current
        )
          break;
        if (
          databaseSessions.current.get(key) !== state ||
          tabsRef.current.some((tab) => consoleSessionKey(tab) === key) ||
          sessionHasWork(state) ||
          state.busy
        )
          continue;
        const response = await closeDatabaseSession(key);
        if (generation !== projectGeneration.current || databaseSessions.current.get(key) !== state)
          break;
        if (!response.ok) {
          const retries = aiSessionCleanup.current.get(key);
          if (retries) aiSessionCleanup.current.set(key, retries - 1);
          if (!retries || retries === 1) setStatusError(formatDatabaseError(response.error));
          break;
        }
        databaseSessions.current.delete(key);
        aiSessionCleanup.current.delete(key);
      }
    })().finally(() => {
      retiringSessions.current = false;
      if (
        generation === projectGeneration.current &&
        [...aiSessionCleanup.current.values()].some((retries) => retries > 0)
      ) {
        if (cleanupTimer.current !== null) window.clearTimeout(cleanupTimer.current);
        cleanupTimer.current = window.setTimeout(() => {
          cleanupTimer.current = null;
          if (generation === projectGeneration.current && !closingRef.current)
            setSessionCleanupRevision((value) => value + 1);
        }, 500);
      }
    });
  }, [
    tabs,
    closing,
    connecting,
    refreshing,
    running,
    gridBusy,
    pageBusy,
    sessionExecution,
    sessionCleanupRevision,
    projects.switching,
    databaseSessions,
    aiSessionCleanup,
    closingRef,
    executionOperation,
    gridOperation,
    projectGeneration,
    retiringSessions,
    setSessionCleanupRevision,
    setStatusError,
    tabsRef,
  ]);

  async function runExecution(request: ExecutionRequest) {
    if (
      databaseSession.exporting ||
      executionOperation.current ||
      running ||
      refreshing ||
      projects.switching ||
      !projects.ready ||
      !request.execution.sql.trim()
    )
      return;
    const originTab = tabsRef.current.find((tab) => tab.id === request.tabId && !tab.definition);
    if (!originTab) return;
    const generation = projectGeneration.current;
    const requestedSource = profilesRef.current.find((source) => source.id === request.sourceId);
    const requestedTarget = requestedSource && serverIdentity(requestedSource.config);
    const requestCurrent = () => {
      const tab = tabsRef.current.find((item) => item.id === request.tabId);
      if (
        generation !== projectGeneration.current ||
        !tab ||
        tab.definition ||
        consoleSessionKey(tab) !== databaseSessionId
      )
        return false;
      if (
        (tab.dataSourceId ?? null) !== request.sourceId ||
        (tab.schemaName ?? null) !== request.schemaName
      )
        return false;
      if (!requestedTarget) return true;
      const source = profilesRef.current.find((item) => item.id === request.sourceId);
      return !!source && serverIdentity(source.config) === requestedTarget;
    };
    if (consoleSessionKey(originTab) !== databaseSessionId) {
      setSessionExecution(request);
      setActiveId(request.tabId);
      return;
    }
    const connectedTarget = databaseSession.targetConfig();
    if (
      connection &&
      requestedTarget &&
      connectedTarget &&
      serverIdentity(connectedTarget) !== requestedTarget
    ) {
      const ownDrafts = originTab.result?.statements.some(
        (result) => result.edit && gridDrafts.current.has(result.edit.token),
      );
      const otherOwners = tabsRef.current.some(
        (tab) => tab.id !== originTab.id && consoleSessionKey(tab) === databaseSessionId,
      );
      if (ownDrafts || (!otherOwners && transactionRef.current.state !== 'idle')) {
        setStatusError(
          'Finish the current console’s pending changes before changing its data source.',
        );
        return;
      }
      if (otherOwners) {
        publishTabs((items) =>
          items.map((tab) =>
            tab.id === request.tabId
              ? { ...coldSessionTab(tab, true), databaseSessionId: crypto.randomUUID() }
              : tab,
          ),
        );
        setSessionExecution(request);
        setActiveId(request.tabId);
        return;
      }
    }
    if (gridDrafts.current.size || gridOperation.current) {
      setStatusError('Submit or revert pending grid edits before running another query.');
      return;
    }
    executionOperation.current = true;
    try {
      if (connection) {
        const previous = transactionRef.current;
        const health = await syncTransaction();
        if (!requestCurrent()) return;
        if (!health.ok) {
          setStatusError(
            `The connection could not be checked. SQL was not executed. ${formatDatabaseError(health.error)}`,
          );
          return;
        }
        if (health.value?.connectionLost) {
          if (previous.state !== 'idle' || previous.gridPending) {
            setStatusError(
              'This console lost its transaction. SQL was not executed. Verify any uncertain commit before running it again.',
            );
            return;
          }
          setSessionExecution(request);
          return;
        }
      }
      if (!request.sourceId) {
        pendingExecution.current = request;
        if (profilesRef.current.length) setSourceMenu(true);
        else {
          setSourceMenu(false);
          void manage();
        }
        return;
      }
      const source = profilesRef.current.find((profile) => profile.id === request.sourceId);
      if (!source) {
        setStatusError(
          'This console’s data source is no longer available. Choose a data source before executing.',
        );
        return;
      }
      if (sourceSettingsBlocked(source)) {
        pendingExecution.current = request;
        reviewSourceSettings(source);
        return;
      }
      const credentialsReady = await ensureCredentials(source);
      if (!credentialsReady || !requestCurrent()) return;
      const nextConfig = sourceConfig(source, request.schemaName);
      const preparation = await databaseSession.prepareQueryTarget(
        source.id,
        nextConfig,
        request.origin === 'table',
      );
      if (!requestCurrent()) return;
      if (!preparation.ok) {
        setStatusError(formatDatabaseError(preparation.error));
        return;
      }
      if (preparation.value === 'stale') return;
      if (preparation.value === 'connect') {
        if (
          nextConfig.ssh?.enabled &&
          nextConfig.ssh.auth === 'password' &&
          !nextConfig.ssh.password &&
          !nextConfig.credentialSources?.sshPassword
        ) {
          pendingExecution.current = request;
          void manage(source);
          return;
        }
        const connected = await connect(nextConfig, source.id, true);
        if (!requestCurrent()) return;
        if (!connected) {
          pendingExecution.current = request;
          if (
            request.origin === 'table' &&
            lastConnectFailure.current?.code === '28P01' &&
            !nextConfig.credentialSources?.databasePassword
          )
            setSourceCredentials({
              sourceId: source.id,
              kind: 'execute',
              error: connectionErrorText(lastConnectFailure.current, nextConfig),
            });
          else if (
            request.origin === 'table' &&
            lastConnectFailure.current &&
            !['CREDENTIAL_PROVIDER', '28P01', 'SSH_AUTH_FAILED', 'SSH_HOST_KEY_UNKNOWN'].includes(
              lastConnectFailure.current.code ?? '',
            )
          ) {
            const failure = lastConnectFailure.current;
            pendingExecution.current = null;
            publishTabs((previous) =>
              previous.map((tab) =>
                tab.id === request.tabId ? { ...tab, result: null, error: failure } : tab,
              ),
            );
            const message = connectionErrorText(failure, nextConfig);
            setStatusError(message);
            setSourceErrors((previous) => ({ ...previous, [source.id]: message }));
          } else void manage(source, true);
          return;
        }
      }
      await execute(
        request.execution.sql,
        request.tabId,
        request.execution.offset,
        request.table,
        request.recipeId,
      );
    } finally {
      finishExecutionOperation();
    }
  }
  async function managerConnect(nextConfig: ConnectionConfig, id: string | null) {
    if (executionOperation.current) return false;
    const generation = projectGeneration.current;
    const sourceRequest = pendingSourceRequest.current;
    if (sourceRequest && sourceRequest.sourceId !== id) pendingSourceRequest.current = null;
    if (sourceRequest && sourceRequest.sourceId === id) {
      if (sourceRequest.kind === 'assistant') {
        const reply = await connectAssistantSource(nextConfig);
        if (generation !== projectGeneration.current) return false;
        if (reply.ok) {
          pendingSourceRequest.current = null;
          setSourceCredentials(null);
          setModal(false);
        }
        return reply.ok;
      }
      const catalog = pendingCatalogRequest.current;
      if ((sourceRequest.kind === 'definition' || sourceRequest.kind === 'usages') && catalog) {
        const success = await retryCatalog(catalog, nextConfig);
        if (generation !== projectGeneration.current) return false;
        if (success) {
          pendingSourceRequest.current = null;
          setSourceCredentials(null);
          setModal(false);
        }
        return success;
      }
      const success =
        sourceRequest.kind === 'introspect'
          ? await introspectSource(sourceRequest.sourceId, true, nextConfig)
          : sourceRequest.kind === 'object' && sourceRequest.table
            ? await refreshObject(sourceRequest.table, sourceRequest.sourceId, nextConfig)
            : await connectSource(sourceRequest.sourceId, nextConfig);
      if (generation !== projectGeneration.current) return false;
      if (success) {
        pendingSourceRequest.current = null;
        setSourceCredentials(null);
        setModal(false);
      }
      return success;
    }
    const pending = pendingExecution.current;
    const resume =
      pending && (!pending.sourceId || pending.sourceId === id)
        ? { ...pending, sourceId: id }
        : null;
    const targetConfig = resume?.schemaName
      ? { ...nextConfig, searchPath: quoteIdentifier(resume.schemaName) }
      : nextConfig;
    executionOperation.current = true;
    try {
      if (!(await connect(targetConfig, id)) || generation !== projectGeneration.current)
        return false;
      pendingExecution.current = null;
      const bindId = resume?.tabId ?? currentId.current;
      publishTabs((previous) =>
        previous.map((tab) =>
          tab.id === bindId
            ? { ...tab, dataSourceId: id, schemaName: resume?.schemaName ?? null }
            : tab,
        ),
      );
      if (resume && tabsRef.current.some((tab) => tab.id === resume.tabId)) {
        await execute(
          resume.execution.sql,
          resume.tabId,
          resume.execution.offset,
          resume.table,
          resume.recipeId,
        );
      }
      return generation === projectGeneration.current;
    } finally {
      finishExecutionOperation();
    }
  }
  function openPlanTab(
    sql: string,
    sourceId: string | null,
    schemaName: string | null,
    analyze: boolean,
  ) {
    const tab = addTab(sql, sourceId, schemaName, analyze);
    if (!tab) return;
    const named = { ...tab, name: analyze ? 'Analyze' : 'Explain' };
    publishTabs((previous) => [...previous.filter((item) => item.id !== tab.id), named]);
    return tab.id;
  }

  async function cancel() {
    const owner = tabsRef.current.find((tab) => tab.id === running);
    const response = await sessionApi(
      (owner ? consoleSessionKey(owner) : (gridOperationOwner.current ?? databaseSessionId)) ||
        null,
    ).cancel();
    if (!response.ok) setStatusError(response.error.message);
  }

  async function navigateRelated(
    tabId: string,
    statement: StatementResult,
    request: RelatedRecordRequest,
  ) {
    const origin = tabsRef.current.find((tab) => tab.id === tabId);
    if (
      !origin ||
      currentId.current !== tabId ||
      !origin.result?.statements.includes(statement) ||
      !request.originSessionId.startsWith(`${tabId}:`)
    )
      throw new Error('The original result changed. Select the record again.');
    if (
      !connection ||
      gridOperation.current ||
      databaseSession.busy ||
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle'
    )
      throw new Error('Finish this session’s pending work before opening related records.');
    const location = navigationOrigin();
    const sql = relatedQuerySql(request);
    const tab = addTab(sql, origin.dataSourceId ?? null, origin.schemaName ?? null);
    if (!tab) throw new Error('The workspace is busy. Try again.');
    const named = { ...tab, name: request.target.table };
    publishTabs((previous) => previous.map((item) => (item.id === tab.id ? named : item)));
    if (location) rememberNavigation(location);
    layout.setResultsVisible(true);
    await runExecution({
      execution: { sql, offset: 0 },
      tabId: tab.id,
      sourceId: origin.dataSourceId ?? null,
      schemaName: origin.schemaName ?? null,
      origin: 'table',
      table: { schema: request.target.schema, name: request.target.table, related: request },
    });
  }
  function previewTable(table: TableInfo, sourceId = profileId ?? undefined) {
    if (gridOperation.current || gridDrafts.current.size) {
      setStatusError('Submit or revert pending grid edits before opening another table.');
      return;
    }
    if (!sourceId || running || refreshing || connecting || executionOperation.current) return;
    const tab = addTab(
      `SELECT *\nFROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)};\n`,
      sourceId,
      table.schema,
    );
    if (!tab) return;
    publishTabs((previous) =>
      previous.map((item) => (item.id === tab.id ? { ...item, name: table.name } : item)),
    );
    void runExecution({
      execution: { sql: tab.sql, offset: 0 },
      tabId: tab.id,
      sourceId,
      schemaName: table.schema,
      origin: 'table',
      table: { schema: table.schema, name: table.name },
    });
  }

  return {
    selectSource,
    runExecution,
    managerConnect,
    openPlanTab,
    cancel,
    navigateRelated,
    previewTable,
  };
}

export type ConsoleExecution = ReturnType<typeof useConsoleExecution>;
