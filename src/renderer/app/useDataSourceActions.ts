import { useEffect, useRef } from 'react';
import type {
  AppError,
  CatalogLoadRequest,
  ConnectionConfig,
  ImportedSource,
  SchemaInfo,
  TableInfo,
} from '../../shared/types';
import {
  catalogForSql,
  mergeCatalogDetails,
  missingCatalogDetails,
} from '../explorer/catalogCache';
import { api } from '../api';
import { connectionErrorText, sourceSettingsBlocked } from '../connections/connection';
import {
  matchesSessionIdentity,
  serverIdentity,
  sessionIdentity,
} from '../connections/connectionIdentity';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import {
  idleTransaction,
  type SourceRequest,
  type WorkbenchActionHandlers,
} from './workbenchActions';
import { useDataSourceProfiles } from './useDataSourceProfiles';

export function useDataSourceActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'projects'>,
  handlers: Pick<WorkbenchActionHandlers, 'gridResultIds' | 'syncTransaction'>,
) {
  const { publishTabs, active } = workspace.editor;
  const {
    databaseSessions,
    profileId,
    sessionTarget,
    setRefreshing,
    lastSchemaFailure,
    databaseApi,
    setMetadata,
    profileIdRef,
    executionOperation,
    running,
    refreshing,
    lastConnectFailure,
    finishExecutionOperation,
    transactionRef,
    gridDrafts,
    setConnecting,
    databaseSession,
    gridReleases,
    setConnection,
    setTunnel,
    setProfileId,
    setTransaction,
  } = workspace.sessions;
  const {
    setConfig,
    setConnectError,
    setSshHostKey,
    setModal,
    profilesRef,
    selectedSourceId,
    ensureCredentials,
    catalogVersions,
    setCatalogErrors,
    catalogErrors,
    catalogRequests,
    setCatalogLoading,
    sourceConfig,
    setSourceErrors,
    pendingSourceRequest,
    setSourceCredentials,
    sourceLoads,
    sourceMetadata,
    setLoadingSources,
    selectedMetadata,
    setSchemaCache,
    schemaCacheRef,
  } = workspace.sources;
  const { gridOperation, clearSessionResults } = workspace.results;
  const { closingRef, closing, projectGeneration } = workspace.projects;
  const { setStatusError } = workspace.dialogs;
  const { projects } = projectScope;
  const { gridResultIds, syncTransaction } = handlers;
  const profiles = useDataSourceProfiles(workspace, projectScope, { gridResultIds });

  function cacheSchema(id: string | null, schema: SchemaInfo, expectedTarget?: string) {
    const source = profilesRef.current.find((profile) => profile.id === id);
    if (source && (!expectedTarget || sessionIdentity(source.config) === expectedTarget)) {
      catalogVersions.current.set(source.id, (catalogVersions.current.get(source.id) ?? 0) + 1);
      setCatalogErrors((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([key]) => !key.startsWith(`${source.id}:`)),
        ),
      );
      setSchemaCache((previous) => {
        const next = {
          ...previous,
          [source.id]: { target: sessionIdentity(source.config), schema },
        };
        schemaCacheRef.current = next;
        return next;
      });
    }
  }
  async function loadCatalogDetails(sourceId: string, request: CatalogLoadRequest, force = false) {
    if (request.mode !== 'details' || closingRef.current || projects.switching || !projects.ready)
      return;
    const source = profilesRef.current.find((profile) => profile.id === sourceId);
    const cached = schemaCacheRef.current[sourceId];
    if (
      !source ||
      sourceSettingsBlocked(source) ||
      !matchesSessionIdentity(cached?.target, source.config) ||
      cached.schema.catalog?.stale
    )
      return;
    const target = sessionIdentity(source.config);
    const version = (catalogVersions.current.get(sourceId) ?? 0) + (force ? 1 : 0);
    if (force) catalogVersions.current.set(sourceId, version);
    const generation = projectGeneration.current;
    const key = `${sourceId}:${version}:${JSON.stringify(request)}`;
    if (catalogErrors[key] && !force) return;
    if (force)
      setCatalogErrors((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([failed]) => failed !== key)),
      );
    await catalogRequests.current.enqueue(
      sourceId,
      `${target}:${version}`,
      request,
      async (active) => {
        const validOwner = () =>
          generation === projectGeneration.current &&
          version === (catalogVersions.current.get(sourceId) ?? 0) &&
          !schemaCacheRef.current[sourceId]?.schema.catalog?.stale &&
          profilesRef.current.some(
            (profile) =>
              profile.id === sourceId &&
              !sourceSettingsBlocked(profile) &&
              sessionIdentity(profile.config) === target,
          );
        const current = () => active() && validOwner();
        if (!current()) return;
        const latest = schemaCacheRef.current[sourceId]?.schema;
        const missing = force
          ? request
          : latest && missingCatalogDetails(latest, request.tables, request.schemas);
        if (!missing) return;
        setCatalogLoading((previous) => ({ ...previous, [key]: { sourceId, request: missing } }));
        try {
          if (!(await ensureCredentials(source)) || !current()) return;
          const response = await api.introspectSource(sourceConfig(source), missing);
          if (!current()) return;
          if (!response.ok) {
            setCatalogErrors((previous) => ({
              ...previous,
              [key]: { sourceId, message: response.error.message },
            }));
            return;
          }
          setSchemaCache((previous) => {
            const existing = previous[sourceId];
            if (!existing || existing.target !== target || !validOwner()) return previous;
            const next = {
              ...previous,
              [sourceId]: {
                ...existing,
                schema: mergeCatalogDetails(existing.schema, response.value),
              },
            };
            schemaCacheRef.current = next;
            return next;
          });
          for (const owner of databaseSessions.current.values()) {
            const ownerTarget = owner.targetConfig();
            if (
              owner.profileId === sourceId &&
              owner.metadata &&
              ownerTarget &&
              serverIdentity(ownerTarget) === serverIdentity(source.config)
            )
              owner.set('metadata', mergeCatalogDetails(owner.metadata, response.value));
          }
        } catch {
          if (current())
            setCatalogErrors((previous) => ({
              ...previous,
              [key]: {
                sourceId,
                message: 'Database details could not be loaded. Refresh this data source to retry.',
              },
            }));
        } finally {
          if (generation === projectGeneration.current)
            setCatalogLoading((previous) =>
              Object.fromEntries(Object.entries(previous).filter(([pending]) => pending !== key)),
            );
        }
      },
    );
  }
  const loadCatalogDetailsRef = useRef(loadCatalogDetails);
  loadCatalogDetailsRef.current = loadCatalogDetails;
  useEffect(() => {
    if (
      !active ||
      !selectedSourceId ||
      !selectedMetadata?.catalog ||
      selectedMetadata.catalog.complete ||
      closing ||
      !projects.ready
    )
      return;
    const sql = active.sql;
    const timer = setTimeout(() => {
      const request = catalogForSql(sql, selectedMetadata);
      if (request) void loadCatalogDetailsRef.current(selectedSourceId, request);
    }, 180);
    return () => clearTimeout(timer);
  }, [active, selectedSourceId, selectedMetadata, closing, projects.ready]);
  async function refreshSchema(id = profileId, complete = false) {
    const generation = projectGeneration.current;
    const targetSnapshot = sessionTarget.current;
    const source = profilesRef.current.find((profile) => profile.id === id);
    const liveTarget = databaseSession.targetConfig();
    const target =
      source && liveTarget && serverIdentity(source.config) === serverIdentity(liveTarget)
        ? sessionIdentity(source.config)
        : undefined;
    setRefreshing(true);
    setStatusError('');
    lastSchemaFailure.current = null;
    try {
      const response = await databaseApi.schema({ mode: complete ? 'full' : 'summary' });
      if (generation !== projectGeneration.current || targetSnapshot !== sessionTarget.current)
        return;
      if (response.ok) {
        setMetadata(response.value);
        if (target) cacheSchema(id, response.value, target);
      } else {
        lastSchemaFailure.current = response.error;
        setStatusError(response.error.message);
      }
    } catch {
      if (generation !== projectGeneration.current || targetSnapshot !== sessionTarget.current)
        return;
      lastSchemaFailure.current = {
        message: 'Could not reach the database service. Try reconnecting.',
      };
      setStatusError(lastSchemaFailure.current.message);
    } finally {
      if (generation === projectGeneration.current) setRefreshing(false);
      else databaseSession.refreshing = false;
    }
  }

  function navigationFailure(
    error: AppError,
    source: ImportedSource,
    kind: SourceRequest['kind'],
    table?: TableInfo,
  ) {
    const message = connectionErrorText(error, sourceConfig(source));
    setStatusError(message);
    setSourceErrors((previous) => ({ ...previous, [source.id]: message }));
    if (error.code === '28P01' && !source.config.credentialSources?.databasePassword) {
      setModal(false);
      pendingSourceRequest.current = null;
      setSourceCredentials({ sourceId: source.id, kind, table, error: message });
      return;
    }
    if (
      error.code === 'CREDENTIAL_PROVIDER' ||
      error.code === '28P01' ||
      error.code === 'SSH_AUTH_FAILED' ||
      error.code === 'SSH_HOST_KEY_UNKNOWN'
    ) {
      setSourceCredentials(null);
      pendingSourceRequest.current = { sourceId: source.id, kind, table };
      void profiles.manage(source, true);
      setConnectError(message);
      if (
        error.code === 'SSH_HOST_KEY_UNKNOWN' &&
        error.detail &&
        /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(error.detail) &&
        source.config.ssh?.enabled
      )
        setSshHostKey({
          host: source.config.ssh.host,
          port: source.config.ssh.port,
          fingerprint: error.detail,
        });
    }
  }
  function reviewSourceSettings(source: ImportedSource, request?: SourceRequest) {
    const message =
      source.warnings
        .find((warning) => warning.startsWith('Blocking:'))
        ?.replace(/^Blocking:\s*/, '') ??
      'The imported SSH configuration could not be resolved. Review this data source before connecting.';
    setStatusError(message);
    setConnectError(message);
    setSourceErrors((previous) => ({ ...previous, [source.id]: message }));
    if (request) pendingSourceRequest.current = request;
    void profiles.manage(source, true);
  }
  async function introspectSource(id: string, force = false, supplied?: ConnectionConfig) {
    const source = profilesRef.current.find((profile) => profile.id === id);
    if (
      !source ||
      sourceLoads.current.has(id) ||
      projects.switching ||
      closingRef.current ||
      !projects.ready
    )
      return false;
    if (
      [...databaseSessions.current.values()].some(
        (owner) => owner.profileId === id && owner.catalogDirty,
      )
    )
      return false;
    if (!force && sourceMetadata[id] && !sourceMetadata[id].catalog?.stale) return true;
    if (sourceSettingsBlocked(source)) {
      reviewSourceSettings(source, { sourceId: id, kind: 'introspect' });
      return false;
    }
    const generation = projectGeneration.current;
    sourceLoads.current.add(id);
    setLoadingSources([...sourceLoads.current]);
    setSourceErrors((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)),
    );
    setStatusError('');
    try {
      if (!supplied && !(await ensureCredentials(source))) return false;
      const response = await api.introspectSource(supplied ?? sourceConfig(source), {
        mode: 'summary',
      });
      if (
        generation !== projectGeneration.current ||
        !profilesRef.current.some(
          (profile) =>
            profile.id === id && sessionIdentity(profile.config) === sessionIdentity(source.config),
        )
      )
        return false;
      if (!response.ok) {
        navigationFailure(response.error, source, 'introspect');
        return false;
      }
      cacheSchema(id, response.value, sessionIdentity(source.config));
      const live = databaseSession.targetConfig();
      if (
        profileIdRef.current === id &&
        live &&
        serverIdentity(live) === serverIdentity(source.config)
      )
        setMetadata((previous) => ({
          ...response.value,
          searchPath: previous?.searchPath ?? response.value.searchPath,
        }));
      setStatusError('');
      return true;
    } finally {
      if (generation === projectGeneration.current) {
        sourceLoads.current.delete(id);
        setLoadingSources([...sourceLoads.current]);
      }
    }
  }
  async function refreshObject(table: TableInfo, id: string, supplied?: ConnectionConfig) {
    if (schemaCacheRef.current[id]?.schema.catalog) {
      await loadCatalogDetails(
        id,
        { mode: 'details', tables: [{ schema: table.schema, name: table.name }], schemas: [] },
        true,
      );
      return true;
    }
    const source = profilesRef.current.find((profile) => profile.id === id);
    if (
      !source ||
      sourceLoads.current.has(id) ||
      projects.switching ||
      closingRef.current ||
      !projects.ready
    )
      return false;
    if (sourceSettingsBlocked(source)) {
      reviewSourceSettings(source, { sourceId: id, kind: 'object', table });
      return false;
    }
    const generation = projectGeneration.current;
    sourceLoads.current.add(id);
    setLoadingSources([...sourceLoads.current]);
    try {
      if (!supplied && !(await ensureCredentials(source))) return false;
      const response = await api.introspectTable(
        supplied ?? sourceConfig(source),
        table.schema,
        table.name,
      );
      if (
        generation !== projectGeneration.current ||
        !profilesRef.current.some(
          (profile) =>
            profile.id === id && sessionIdentity(profile.config) === sessionIdentity(source.config),
        )
      )
        return false;
      if (!response.ok) {
        navigationFailure(response.error, source, 'object', table);
        return false;
      }
      setSchemaCache((previous) => {
        const cached = previous[id];
        if (!cached || !matchesSessionIdentity(cached.target, source.config)) return previous;
        const tables = cached.schema.tables.filter(
          (item) => item.schema !== table.schema || item.name !== table.name,
        );
        if (response.value) tables.push(response.value);
        const next = { ...previous, [id]: { ...cached, schema: { ...cached.schema, tables } } };
        schemaCacheRef.current = next;
        return next;
      });
      const live = databaseSession.targetConfig();
      if (
        profileIdRef.current === id &&
        live &&
        serverIdentity(live) === serverIdentity(source.config)
      )
        setMetadata((previous) =>
          previous
            ? {
                ...previous,
                tables: [
                  ...previous.tables.filter(
                    (item) => item.schema !== table.schema || item.name !== table.name,
                  ),
                  ...(response.value ? [response.value] : []),
                ],
              }
            : previous,
        );
      setSourceErrors((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)),
      );
      setStatusError('');
      return true;
    } finally {
      if (generation === projectGeneration.current) {
        sourceLoads.current.delete(id);
        setLoadingSources([...sourceLoads.current]);
      }
    }
  }
  async function connectSource(id: string, supplied?: ConnectionConfig) {
    const source = profilesRef.current.find((profile) => profile.id === id);
    if (!source || executionOperation.current || running || refreshing) return false;
    if (sourceSettingsBlocked(source)) {
      reviewSourceSettings(source, { sourceId: id, kind: 'connect' });
      return false;
    }
    executionOperation.current = true;
    try {
      if (!supplied && !(await ensureCredentials(source))) return false;
      const nextConfig = supplied ?? sourceConfig(source);
      const success = await connect(nextConfig, id);
      if (!success) {
        const failure = lastConnectFailure.current;
        if (failure) navigationFailure(failure, source, 'connect');
        else
          setStatusError(
            'Commit, roll back, or revert pending changes before changing connections.',
          );
      }
      return success;
    } finally {
      finishExecutionOperation();
    }
  }
  async function connect(
    nextConfig: ConnectionConfig,
    id: string | null,
    preserveRows = false,
    ownsDialog = () => true,
  ) {
    const generation = projectGeneration.current;
    lastConnectFailure.current = null;
    if (!gridOperation.current && transactionRef.current.state !== 'idle') await syncTransaction();
    if (generation !== projectGeneration.current) return false;
    if (
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle' ||
      gridOperation.current
    ) {
      if (ownsDialog())
        setConnectError(
          'Commit, roll back, or revert pending changes before changing connections.',
        );
      return false;
    }
    setConnecting(true);
    if (ownsDialog()) {
      setConnectError('');
      setSshHostKey(null);
    }
    try {
      const response = await databaseApi.connect(nextConfig);
      if (generation !== projectGeneration.current) return false;
      if (!response.ok) {
        lastConnectFailure.current = response.error;
        if (!ownsDialog()) return false;
        setConnectError(connectionErrorText(response.error, nextConfig));
        if (
          response.error.code === 'SSH_HOST_KEY_UNKNOWN' &&
          response.error.detail &&
          /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(response.error.detail) &&
          nextConfig.ssh?.enabled
        )
          setSshHostKey({
            host: nextConfig.ssh.host,
            port: nextConfig.ssh.port,
            fingerprint: response.error.detail,
          });
        return false;
      }
      databaseSession.catalogDirty = false;
      gridReleases.current.clear();
      sessionTarget.current = sessionIdentity(nextConfig);
      profileIdRef.current = id;
      setConnection(response.value);
      setTunnel(
        nextConfig.ssh?.enabled
          ? `${nextConfig.ssh.user}@${nextConfig.ssh.host}:${nextConfig.ssh.port}`
          : null,
      );
      setProfileId(id);
      setMetadata(null);
      if (ownsDialog()) {
        setModal(false);
        setConfig({
          ...nextConfig,
          password: '',
          ssh: nextConfig.ssh ? { ...nextConfig.ssh, password: '', passphrase: '' } : null,
        });
      }
      publishTabs((items) => clearSessionResults(items, preserveRows));
      await refreshSchema(id);
      if (generation !== projectGeneration.current) return false;
      await syncTransaction();
      return generation === projectGeneration.current;
    } catch {
      if (generation !== projectGeneration.current) return false;
      lastConnectFailure.current = {
        message: 'Could not reach the database service. Restart Taube and try again.',
      };
      if (ownsDialog()) setConnectError(lastConnectFailure.current.message);
      return false;
    } finally {
      if (generation === projectGeneration.current) setConnecting(false);
      else databaseSession.connecting = false;
    }
  }

  async function disconnect(reportConnectionError = false, preserveRows = false) {
    const generation = projectGeneration.current;
    if (!gridOperation.current && transactionRef.current.state !== 'idle') await syncTransaction();
    if (generation !== projectGeneration.current) return false;
    if (
      gridDrafts.current.size ||
      transactionRef.current.state !== 'idle' ||
      gridOperation.current
    ) {
      const message = 'Commit, roll back, or revert pending changes before disconnecting.';
      setStatusError(message);
      if (reportConnectionError) setConnectError(message);
      return false;
    }
    const response = await databaseApi.disconnect();
    if (generation !== projectGeneration.current) return false;
    if (!response.ok) {
      setStatusError(response.error.message);
      if (reportConnectionError) setConnectError(response.error.message);
      return false;
    }
    sessionTarget.current = null;
    gridReleases.current.clear();
    profileIdRef.current = null;
    setConnection(null);
    setTunnel(null);
    setProfileId(null);
    setMetadata(null);
    setStatusError('');
    transactionRef.current = idleTransaction;
    setTransaction(idleTransaction);
    gridDrafts.current.clear();
    publishTabs((items) => clearSessionResults(items, preserveRows));
    return true;
  }

  return {
    openGettingStartedSource: profiles.openGettingStartedSource,
    manage: profiles.manage,
    importProfiles: profiles.importProfiles,
    saveProfile: profiles.saveProfile,
    removeProfile: profiles.removeProfile,
    loadCatalogDetails,
    refreshSchema,
    navigationFailure,
    reviewSourceSettings,
    introspectSource,
    duplicateSource: profiles.duplicateSource,
    refreshObject,
    connectSource,
    connect,
    disconnect,
  };
}

export type DataSourceActions = ReturnType<typeof useDataSourceActions>;
