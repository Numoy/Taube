import { formatDatabaseError, defaultConnection, idleTransaction } from './workbenchActions';
import type { ImportedSource } from '../../shared/types';
import { api, sessionApi, databaseSessionStatuses } from '../api';
import { consoleSessionKey, sessionHasWork } from './consoleSessions';
import { matchesSessionIdentity, serverIdentity } from '../connections/connectionIdentity';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { WorkbenchActionHandlers } from './workbenchActions';

export function useDataSourceProfiles(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'dialogs'
  >,
  projectScope: Pick<WorkbenchProject, 'projects'>,
  handlers: Pick<WorkbenchActionHandlers, 'gridResultIds'>,
) {
  const { tabsRef, publishTabs } = workspace.editor;
  const { databaseSessions, pendingExecution } = workspace.sessions;
  const {
    setManagerInitialTab,
    setManagerId,
    setConfig,
    setConnectError,
    setSshHostKey,
    setModal,
    sourceMutation,
    profilesRef,
    selectedSourceId,
    managerRequest,
    ensureCredentials,
    savedProfileConfig,
    setProfiles,
    importProfileCredentials,
    storeCredentials,
    rememberedCredentials,
    invalidateCredentials,
    setSourceSaving,
    setSchemaCache,
    schemaCacheRef,
  } = workspace.sources;
  const { coldSessionTab } = workspace.results;
  const { closingRef, projectGeneration } = workspace.projects;
  const { setGettingStartedOpen, setStatusError } = workspace.dialogs;
  const { projects } = projectScope;
  const { gridResultIds } = handlers;

  function openGettingStartedSource(tab: 'general' | 'import') {
    setGettingStartedOpen(false);
    setManagerInitialTab(tab);
    setManagerId(null);
    setConfig(defaultConnection);
    setConnectError('');
    setSshHostKey(null);
    setModal(true);
  }
  async function manage(profile?: ImportedSource, preserveError = false) {
    if (sourceMutation.current || closingRef.current) return;
    const chosen = profile ?? profilesRef.current.find((item) => item.id === selectedSourceId);
    const generation = projectGeneration.current;
    const request = ++managerRequest.current;
    const pending = pendingExecution.current;
    if (chosen && !(await ensureCredentials(chosen))) return;
    if (
      generation !== projectGeneration.current ||
      request !== managerRequest.current ||
      pending !== pendingExecution.current ||
      closingRef.current
    )
      return;
    setManagerInitialTab('general');
    setManagerId(chosen?.id ?? null);
    setConfig(chosen ? savedProfileConfig(chosen) : defaultConnection);
    if (!preserveError) {
      setConnectError('');
      setSshHostKey(null);
    }
    setModal(true);
  }
  async function persist(next: ImportedSource[]) {
    const response = await projects.saveProfiles(next);
    if (!response.ok) {
      setConnectError(response.error.message);
      return false;
    }
    profilesRef.current = response.value;
    setProfiles(response.value);
    return true;
  }
  async function importProfiles(incoming: ImportedSource[]) {
    const generation = projectGeneration.current;
    const next = new Map(profilesRef.current.map((profile) => [profile.id, profile]));
    const merged = incoming.map((profile) => {
      const existing = next.get(profile.id);
      return {
        ...profile,
        config: {
          ...profile.config,
          ssh:
            profile.sshImportState === 'missing' && existing?.config.ssh
              ? existing.config.ssh
              : profile.config.ssh,
        },
      };
    });
    for (const profile of merged)
      next.set(profile.id, {
        ...profile,
        config: {
          ...profile.config,
          password: '',
          ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null,
        },
      });
    if (!(await persist([...next.values()])) || generation !== projectGeneration.current)
      return false;
    for (const profile of merged) {
      if (generation !== projectGeneration.current) return false;
      if (!(await importProfileCredentials(profile)) || generation !== projectGeneration.current)
        return false;
    }
    return true;
  }
  async function saveProfile(profile: ImportedSource) {
    const original = profilesRef.current.find((source) => source.id === profile.id);
    const changedTarget =
      !!original && serverIdentity(original.config) !== serverIdentity(profile.config);
    const owners = [...databaseSessions.current.entries()].filter(
      ([, state]) => state.profileId === profile.id,
    );
    const generation = projectGeneration.current;
    if (changedTarget) {
      if (owners.some(([, state]) => sessionHasWork(state) || state.busy)) {
        setConnectError(
          'Commit, roll back, or revert pending changes in every console using this data source first.',
        );
        return false;
      }
      const statuses = await databaseSessionStatuses();
      if (generation !== projectGeneration.current) return false;
      if (!statuses.ok) {
        setConnectError(formatDatabaseError(statuses.error));
        return false;
      }
      if (
        statuses.value.some(
          (status) =>
            owners.some(([key]) => key === (status.sessionId ?? '')) &&
            (status.error || (status.transaction && status.transaction.state !== 'idle')),
        )
      ) {
        setConnectError(
          'Finish pending work in every console using this data source before changing its connection settings.',
        );
        return false;
      }
    }
    const clean = {
      ...profile,
      config: {
        ...profile.config,
        password: '',
        ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null,
      },
    };
    const next = new Map(profilesRef.current.map((source) => [source.id, source]));
    next.set(profile.id, clean);
    if (!(await persist([...next.values()])) || generation !== projectGeneration.current)
      return false;
    if (changedTarget) {
      for (const [key, state] of owners)
        gridResultIds(tabsRef.current, undefined, key).forEach((id) =>
          state.releases.current.add(id),
        );
      const affected = new Set(owners.map(([key]) => key));
      publishTabs((items) =>
        items.map((tab) =>
          affected.has(consoleSessionKey(tab)) ? coldSessionTab(tab, true) : tab,
        ),
      );
      setSchemaCache((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([key]) => key !== profile.id)),
      );
    }
    if (
      !(await storeCredentials(profile, {
        password: profile.config.password,
        sshPassword: profile.config.ssh?.password ?? '',
        sshPassphrase: profile.config.ssh?.passphrase ?? '',
      }))
    )
      return false;
    setManagerId(profile.id);
    return true;
  }
  async function disconnectSourceSessions(id: string) {
    const generation = projectGeneration.current;
    const owners = [...databaseSessions.current.entries()].filter(
      ([, state]) => state.profileId === id && state.connection,
    );
    if (owners.some(([, state]) => sessionHasWork(state) || state.busy)) {
      setConnectError(
        'Commit, roll back, or revert pending changes in every console using this data source first.',
      );
      return false;
    }
    for (const [key, state] of owners) {
      const response = await sessionApi(key || null).disconnect();
      if (generation !== projectGeneration.current) return false;
      if (!response.ok) {
        setConnectError(formatDatabaseError(response.error));
        return false;
      }
      state.set('connection', null);
      state.set('tunnel', null);
      state.set('metadata', null);
      state.set('profileId', null);
      state.profileIdRef.current = null;
      state.target.current = null;
      state.transactionRef.current = idleTransaction;
      state.set('transaction', idleTransaction);
      state.drafts.current.clear();
      state.releases.current.clear();
      publishTabs((items) =>
        items.map((tab) => (consoleSessionKey(tab) === key ? coldSessionTab(tab, true) : tab)),
      );
    }
    return true;
  }
  async function removeProfile(id: string) {
    const generation = projectGeneration.current;
    if (!(await disconnectSourceSessions(id)) || generation !== projectGeneration.current)
      return false;
    const source = profilesRef.current.find((profile) => profile.id === id);
    if (!source || !(await ensureCredentials(source)) || generation !== projectGeneration.current)
      return false;
    const remembered = rememberedCredentials(source);
    const deleted = await api.deleteCredentials(id);
    if (generation !== projectGeneration.current) return false;
    if (!deleted.ok) {
      setConnectError(deleted.error.message);
      return false;
    }
    const saved = await persist(profilesRef.current.filter((profile) => profile.id !== id));
    if (generation !== projectGeneration.current) return false;
    if (!saved) {
      await storeCredentials(source, remembered);
      return false;
    }
    setSchemaCache((previous) => {
      const next = Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id));
      schemaCacheRef.current = next;
      return next;
    });
    invalidateCredentials(id);
    publishTabs((previous) =>
      previous.map((tab) =>
        tab.dataSourceId === id ? { ...tab, dataSourceId: null, schemaName: null } : tab,
      ),
    );
    return true;
  }
  async function duplicateSource(id: string) {
    const source = profilesRef.current.find((profile) => profile.id === id);
    if (!source || sourceMutation.current) return;
    const generation = projectGeneration.current;
    sourceMutation.current = true;
    setSourceSaving(true);
    try {
      if (!(await ensureCredentials(source)) || generation !== projectGeneration.current) return;
      const duplicate = {
        ...source,
        id: `local:${crypto.randomUUID()}`,
        sourceId: null,
        config: {
          ...source.config,
          name: `${Array.from(source.config.name).slice(0, 115).join('')} copy`,
        },
      };
      if (!(await persist([...profilesRef.current, duplicate]))) {
        if (generation === projectGeneration.current)
          setStatusError('The data source could not be duplicated.');
        return;
      }
      if (generation !== projectGeneration.current) return;
      if (
        !(await storeCredentials(duplicate, rememberedCredentials(source))) ||
        generation !== projectGeneration.current
      )
        return;
      const cached = schemaCacheRef.current[id];
      if (matchesSessionIdentity(cached?.target, source.config))
        setSchemaCache((previous) => {
          const next = { ...previous, [duplicate.id]: cached };
          schemaCacheRef.current = next;
          return next;
        });
    } finally {
      sourceMutation.current = false;
      setSourceSaving(false);
    }
  }

  return {
    openGettingStartedSource,
    manage,
    importProfiles,
    saveProfile,
    disconnectSourceSessions,
    removeProfile,
    duplicateSource,
  };
}
