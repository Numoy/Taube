import { formatDatabaseError } from './workbenchActions';
import { loadSchemaStructure, loadTableRows } from '../tools/schemaDesignApi';
import type { SchemaSnapshot } from '../../shared/schemaDesign';
import type { BackgroundJobKind } from './backgroundJobs';
import type { BulkImportOptions, ConnectionConfig, Reply } from '../../shared/types';
import type {
  DdlScope,
  DdlExportOptions,
  DdlExportResult,
  BackupOptions,
  RestoreOptions,
  RestoreResult,
} from '../../shared/types';
import { api } from '../api';
import { connectionErrorText, sourceSettingsBlocked } from '../connections/connection';
import { sessionIdentity } from '../connections/connectionIdentity';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { DataSourceActions } from './useDataSourceActions';
import type { ResultActions } from './createResultActions';
import type { EditorTabActions } from './createEditorTabActions';

export function createDatabaseTools(
  workspace: Pick<
    WorkbenchState,
    | 'editor'
    | 'sessions'
    | 'sources'
    | 'results'
    | 'projects'
    | 'jobs'
    | 'tools'
    | 'layout'
    | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'ddlExportBusy' | 'addTab'>,
  dataSources: Pick<DataSourceActions, 'disconnect'>,
  resultActions: Pick<ResultActions, 'jobOrigin' | 'syncTransaction'>,
  editorTabs: Pick<EditorTabActions, 'maximizeEditor'>,
) {
  const { active, editor } = workspace.editor;
  const { anySessionHasWork, connection, transactionRef, databaseApi } = workspace.sessions;
  const { selectedMetadata, profilesRef, ensureCredentials, sourceConfig, setSchemaCache } =
    workspace.sources;
  const { setShowMonitor } = workspace.results;
  const { projectGeneration } = workspace.projects;
  const { activity } = workspace.jobs;
  const {
    setSchemaTools,
    setServerMonitor,
    schemaTools,
    setDdlExport,
    ddlExport,
    setPgTool,
    pgTool,
    bulkImport,
    setBulkImport,
  } = workspace.tools;
  const { layout } = workspace.layout;
  const { setStatusError } = workspace.dialogs;
  const { ddlExportBusy, addTab } = projectScope;
  const { disconnect } = dataSources;
  const { jobOrigin, syncTransaction } = resultActions;
  const { maximizeEditor } = editorTabs;

  function openSchemaTools(
    kind: 'design' | 'compare' | 'diagram',
    sourceId: string | null,
    schema = active?.schemaName ?? selectedMetadata?.searchPath[0] ?? 'public',
    table?: string,
    createNew?: boolean,
  ) {
    if (ddlExportBusy || !sourceId || !profilesRef.current.some((source) => source.id === sourceId))
      return;
    setSchemaTools({
      kind,
      generation: projectGeneration.current,
      sources: structuredClone(profilesRef.current),
      sourceId,
      schema,
      table,
      createNew,
    });
  }
  function openServerMonitor(sourceId: string | null) {
    const source = profilesRef.current.find((item) => item.id === sourceId);
    if (!source || ddlExportBusy) return;
    if (layout.maximized) maximizeEditor();
    setServerMonitor({
      opensDock: true,
      sourceId: source.id,
      name: source.config.name,
      readOnly: !!source.config.readOnly,
      generation: projectGeneration.current,
      identity: sessionIdentity(source.config),
    });
    setShowMonitor(true);
  }
  function closeServerMonitor() {
    setServerMonitor(null);
    setShowMonitor(false);
    requestAnimationFrame(() => editor.current?.focus());
  }
  function openBulkImport(sourceId: string | null, schema?: string, table?: string) {
    const source = profilesRef.current.find((item) => item.id === sourceId);
    if (!source || ddlExportBusy) return;
    setBulkImport({
      sourceId: source.id,
      schema: schema ?? active?.schemaName ?? selectedMetadata?.searchPath[0] ?? 'public',
      table,
      generation: projectGeneration.current,
      identity: sessionIdentity(source.config),
    });
  }
  async function withToolSource<T>(
    sourceId: string,
    action: (config: ConnectionConfig) => Promise<Reply<T>>,
    monitor?: Pick<
      NonNullable<WorkbenchState['tools']['serverMonitor']>,
      'generation' | 'identity'
    >,
    lifetime?: AbortSignal,
  ): Promise<Reply<T>> {
    const captured = schemaTools?.sources.find((source) => source.id === sourceId);
    const identity = monitor?.identity ?? (captured && sessionIdentity(captured.config));
    const generation = monitor?.generation ?? schemaTools?.generation;
    const source = profilesRef.current.find((item) => item.id === sourceId);
    const current = () =>
      !lifetime?.aborted &&
      generation === projectGeneration.current &&
      profilesRef.current.some(
        (item) => item.id === sourceId && sessionIdentity(item.config) === identity,
      );
    if (!source || !current())
      return {
        ok: false,
        error: { message: 'The project or data source changed. Reopen the tool.' },
      };
    if (sourceSettingsBlocked(source))
      return {
        ok: false,
        error: {
          message: 'Review the imported connection in Data Sources before reading from it.',
        },
      };
    if (!(await ensureCredentials(source)))
      return {
        ok: false,
        error: {
          message: 'Saved credentials could not be loaded. Check Keychain access and retry.',
        },
      };
    if (!current())
      return {
        ok: false,
        error: { message: 'The data source changed while loading credentials.' },
      };
    const result = await action(sourceConfig(source));
    if (!current())
      return { ok: false, error: { message: 'The data source changed. Reopen the tool.' } };
    return result;
  }
  const loadToolSchema = (sourceId: string, schema: string): Promise<Reply<SchemaSnapshot>> =>
    withToolSource(sourceId, (config) => loadSchemaStructure(config, schema));
  const loadToolRows = (sourceId: string, schema: string, table: string) =>
    withToolSource(sourceId, (config) => loadTableRows(config, schema, table));
  function openSchemaSql(sql: string, sourceId: string, schema: string) {
    const context = schemaTools;
    const captured = context?.sources.find((source) => source.id === sourceId);
    const source = profilesRef.current.find((source) => source.id === sourceId);
    if (
      !context ||
      context.generation !== projectGeneration.current ||
      !source ||
      !captured ||
      sessionIdentity(source.config) !== sessionIdentity(captured.config) ||
      source.config.readOnly
    ) {
      setStatusError('The target data source changed or is read-only. Reopen the schema tool.');
      return;
    }
    if (addTab(sql, sourceId, schema, true)) {
      setSchemaTools(null);
      requestAnimationFrame(() => editor.current?.focus());
    }
  }
  function openDdlExport(sourceId: string | null, scope: DdlScope = { kind: 'database' }) {
    if (ddlExportBusy || !sourceId) return;
    const source = profilesRef.current.find((item) => item.id === sourceId);
    if (!source) return;
    setDdlExport({
      sourceId,
      scope,
      generation: projectGeneration.current,
      target: sessionIdentity(source.config),
    });
  }
  async function trackDatabaseJob<T>(
    id: string,
    kind: BackgroundJobKind,
    sourceId: string,
    operation: () => Promise<Reply<T>>,
    cancel?: () => Promise<boolean | void>,
  ): Promise<Reply<T>> {
    const label =
      kind === 'ddl' ? 'Export DDL' : kind === 'backup' ? 'Back up database' : 'Restore database';
    activity.begin({ id, kind, label, origin: jobOrigin(sourceId), cancel });
    try {
      const response = await operation();
      if (!response.ok) activity.fail(id, formatDatabaseError(response.error));
      else if (response.value === null) activity.canceled(id, 'No destination was selected.');
      else {
        const result = response.value as { path?: string; bytes?: number; warnings?: string };
        if (typeof result?.bytes === 'number') activity.update(id, { bytes: result.bytes });
        activity.finish(id, { path: result?.path, detail: result?.warnings });
      }
      return response;
    } catch {
      const message = `${label} could not be completed. Check the connection and retry.`;
      activity.fail(id, message);
      return { ok: false, error: { message } };
    }
  }
  async function exportDdl(options: DdlExportOptions): Promise<Reply<DdlExportResult | null>> {
    const request = ddlExport;
    const source = profilesRef.current.find((item) => item.id === request?.sourceId);
    const current = () =>
      !!request &&
      request.generation === projectGeneration.current &&
      profilesRef.current.some(
        (item) => item.id === request.sourceId && sessionIdentity(item.config) === request.target,
      );
    if (!source || !current())
      return {
        ok: false,
        error: { message: 'The selected data source changed. Close and reopen Export DDL.' },
      };
    return trackDatabaseJob(crypto.randomUUID(), 'ddl', source.id, async () => {
      if (sourceSettingsBlocked(source))
        return {
          ok: false,
          error: {
            message: 'Review this imported connection in Data Sources before exporting DDL.',
          },
        };
      if (!(await ensureCredentials(source)))
        return {
          ok: false,
          error: {
            message:
              'Saved credentials could not be loaded. Check macOS Keychain access and retry.',
          },
        };
      if (!current())
        return {
          ok: false,
          error: { message: 'The selected data source changed. Close and reopen Export DDL.' },
        };
      const response = await api.exportDdl(sourceConfig(source), options);
      return response.ok
        ? response
        : {
            ok: false,
            error: {
              ...response.error,
              message: connectionErrorText(response.error, source.config),
            },
          };
    });
  }
  function openPgTool(
    mode: 'backup' | 'restore',
    sourceId: string | null,
    scope: DdlScope = { kind: 'database' },
  ) {
    if (ddlExportBusy || !sourceId) return;
    if (mode === 'restore' && (anySessionHasWork() || activity.hasActive())) {
      setStatusError(
        'Finish background activity and commit, roll back, or revert pending changes before restoring a database.',
      );
      return;
    }
    const source = profilesRef.current.find((item) => item.id === sourceId);
    if (mode === 'restore' && source?.config.readOnly) {
      setStatusError(
        'This data source is read only. Use a writable data source to restore a database.',
      );
      return;
    }
    if (source)
      setPgTool({
        mode,
        sourceId,
        scope,
        generation: projectGeneration.current,
        target: sessionIdentity(source.config),
      });
  }
  async function runPgTool<T>(
    requestId: string,
    execute: (config: ConnectionConfig) => Promise<Reply<T>>,
    restore: boolean,
  ): Promise<Reply<T>> {
    const request = pgTool;
    const source = profilesRef.current.find((item) => item.id === request?.sourceId);
    const current = () =>
      !!request &&
      request.generation === projectGeneration.current &&
      profilesRef.current.some(
        (item) => item.id === request.sourceId && sessionIdentity(item.config) === request.target,
      );
    if (!source || !current())
      return {
        ok: false,
        error: { message: 'The selected data source changed. Reopen PostgreSQL tools.' },
      };
    if (restore && source.config.readOnly)
      return {
        ok: false,
        error: {
          message:
            'This data source is read only. Use a writable data source to restore a database.',
        },
      };
    return trackDatabaseJob(
      requestId,
      restore ? 'restore' : 'backup',
      source.id,
      async () => {
        if (sourceSettingsBlocked(source))
          return {
            ok: false,
            error: {
              message: 'Review this imported connection in Data Sources before continuing.',
            },
          };
        if (!(await ensureCredentials(source)))
          return {
            ok: false,
            error: {
              message:
                'Saved credentials could not be loaded. Check macOS Keychain access and retry.',
            },
          };
        if (!current())
          return {
            ok: false,
            error: { message: 'The selected data source changed. Reopen PostgreSQL tools.' },
          };
        if (restore) {
          if (anySessionHasWork())
            return {
              ok: false,
              error: {
                message:
                  'Commit, roll back, or revert pending changes in every console before restoring.',
              },
            };
          if (connection) {
            const status = await syncTransaction();
            if (!status.ok || transactionRef.current.state !== 'idle')
              return {
                ok: false,
                error: {
                  message: 'The current transaction must be checked and finished before restoring.',
                },
              };
          }
          if (connection && !(await disconnect(false, true)))
            return {
              ok: false,
              error: {
                message:
                  'The current session could not be safely disconnected. Finish its pending work before restoring.',
              },
            };
        }
        const response = await execute(sourceConfig(source));
        if (restore && current())
          setSchemaCache((previous) =>
            Object.fromEntries(Object.entries(previous).filter(([id]) => id !== source.id)),
          );
        return response.ok
          ? response
          : {
              ok: false,
              error: {
                ...response.error,
                message: connectionErrorText(response.error, source.config),
              },
            };
      },
      async () => {
        const response = await api.cancelDatabaseTool(requestId);
        if (!response.ok) throw new Error(formatDatabaseError(response.error));
        return response.value;
      },
    );
  }
  const backupDatabase = (requestId: string, options: BackupOptions) =>
    runPgTool(requestId, (config) => api.backupDatabase(requestId, config, options), false);
  const restoreDatabase = (
    requestId: string,
    options: RestoreOptions,
  ): Promise<Reply<RestoreResult>> =>
    runPgTool(requestId, (config) => databaseApi.restoreDatabase(requestId, config, options), true);
  const runBulkImport = (options: BulkImportOptions) =>
    bulkImport
      ? withToolSource(
          bulkImport.sourceId,
          (config) => api.bulkImportTable(config, options),
          bulkImport,
        )
      : Promise.resolve<Reply<import('../../shared/types').BulkImportResult>>({
          ok: false,
          error: { message: 'Reopen Bulk Import and select a data source.' },
        });

  return {
    openSchemaTools,
    openServerMonitor,
    closeServerMonitor,
    openBulkImport,
    runBulkImport,
    withToolSource,
    loadToolSchema,
    loadToolRows,
    openSchemaSql,
    openDdlExport,
    exportDdl,
    openPgTool,
    backupDatabase,
    restoreDatabase,
  };
}

export type DatabaseTools = ReturnType<typeof createDatabaseTools>;
