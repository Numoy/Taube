import type { ExecutionRequest } from './useQueryActions';
import { consoleSessionKey } from './consoleSessions';
import { relatedQuerySql, type RelatedRecordRequest } from '../grid/relatedRecords';
import type { ConnectionConfig, Reply, StatementResult, TableInfo } from '../../shared/types';
import { sessionApi } from '../api';
import { quoteIdentifier } from '../editor/completion';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { WorkbenchAssistant } from './useWorkbenchAssistant';
import type { DataSourceActions } from './useDataSourceActions';

export function useConsoleNavigationActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'layout' | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'addTab' | 'navigation'>,
  sqlAssistant: Pick<WorkbenchAssistant, 'connectAssistantSource'>,
  dataSources: Pick<
    DataSourceActions,
    'connect' | 'introspectSource' | 'refreshObject' | 'connectSource'
  >,
  actions: {
    execute(
      sql: string,
      id: string,
      offset?: number,
      table?: { schema: string; name: string; related?: RelatedRecordRequest },
      recipeId?: string,
    ): Promise<void>;
    runExecution(request: ExecutionRequest): Promise<void>;
  },
) {
  const { tabsRef, currentId, publishTabs } = workspace.editor;
  const {
    gridDrafts,
    transactionRef,
    databaseSession,
    executionOperation,
    running,
    connecting,
    refreshing,
    pendingExecution,
    connection,
    finishExecutionOperation,
    profileId,
  } = workspace.sessions;
  const { setSourceCredentials, pendingSourceRequest, setModal } = workspace.sources;
  const { gridOperation, gridOperationOwner } = workspace.results;
  const { projectGeneration } = workspace.projects;
  const { layout } = workspace.layout;
  const { setCancelNotice, setStatusError } = workspace.dialogs;
  const { addTab } = projectScope;
  const { pendingCatalogRequest, retryCatalog, navigationOrigin, rememberNavigation } =
    projectScope.navigation;
  const { connectAssistantSource } = sqlAssistant;
  const { connect, introspectSource, refreshObject, connectSource } = dataSources;
  const { execute, runExecution } = actions;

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
    const ownerId = pending?.tabId ?? currentId.current;
    const ownsDialog = () => {
      if (currentId.current !== ownerId || pendingExecution.current !== pending) return false;
      if (!pending) return true;
      const owner = tabsRef.current.find((tab) => tab.id === ownerId);
      return (
        !!owner &&
        consoleSessionKey(owner) === databaseSession.id &&
        (owner.dataSourceId ?? null) === pending.sourceId &&
        (owner.schemaName ?? null) === pending.schemaName
      );
    };
    if (!ownsDialog()) {
      setStatusError('The query tab changed. Review the connection and run again.');
      return false;
    }
    const resume =
      pending && (!pending.sourceId || pending.sourceId === id)
        ? { ...pending, sourceId: id }
        : null;
    const targetConfig = resume?.schemaName
      ? { ...nextConfig, searchPath: quoteIdentifier(resume.schemaName) }
      : nextConfig;
    const stop = resume ? new AbortController() : null;
    executionOperation.current = true;
    if (stop) databaseSession.set('preparing', { tabId: ownerId, startedAt: Date.now(), stop });
    try {
      if (
        !(await connect(targetConfig, id, false, ownsDialog)) ||
        generation !== projectGeneration.current
      )
        return false;
      if (stop?.signal.aborted) {
        if (pendingExecution.current === pending) pendingExecution.current = null;
        return false;
      }
      if (!ownsDialog()) {
        if (resume)
          setStatusError('The query tab changed. SQL was not sent. Run again in the original tab.');
        return false;
      }
      pendingExecution.current = null;
      publishTabs((previous) =>
        previous.map((tab) =>
          tab.id === ownerId
            ? { ...tab, dataSourceId: id, schemaName: resume?.schemaName ?? null }
            : tab,
        ),
      );
      if (resume) {
        databaseSession.set('preparing', null);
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
      if (databaseSession.preparing?.stop === stop) databaseSession.set('preparing', null);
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

  function reportCancellation(owner: object, response: Reply<boolean>) {
    if (response.ok && response.value) {
      setCancelNotice((previous) => (previous?.owner === owner ? null : previous));
      return;
    }
    const message = response.ok
      ? 'Cancellation was not confirmed. Wait for the result or try stopping again.'
      : response.error.message;
    setCancelNotice({ owner, message });
  }

  async function cancelGrid() {
    const generation = projectGeneration.current;
    const gridOwner = gridOperationOwner.current;
    if (gridOwner === null) return;
    const response = await sessionApi(gridOwner.sessionId || null).cancel();
    if (generation !== projectGeneration.current || gridOperationOwner.current !== gridOwner)
      return;
    reportCancellation(gridOwner, response);
  }

  async function cancel(disconnectId?: string) {
    const generation = projectGeneration.current;
    const owner = databaseSession.runningActivity;
    if (!owner || !running || databaseSession.running !== running) return;
    const response = await databaseSession.cancelQuery(disconnectId);
    if (generation !== projectGeneration.current || databaseSession.runningActivity !== owner)
      return;
    reportCancellation(owner, response);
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
    managerConnect,
    openPlanTab,
    cancel,
    cancelGrid,
    navigateRelated,
    previewTable,
  };
}
