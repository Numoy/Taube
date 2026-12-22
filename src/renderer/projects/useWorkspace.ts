import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ImportedSource,
  ProjectWindowWarning,
  ProjectWorkspace,
  Reply,
  WorkspaceState,
} from '../../shared/types';
import { api } from '../api';
import { listenSafely } from '../app/listenSafely';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type ProjectSnapshot = Pick<
  ProjectWorkspace,
  'profiles' | 'tabs' | 'activeTabId' | 'history' | 'snippets' | 'sidebarWidth' | 'schemaCache'
>;

export function cleanProfiles(profiles: ImportedSource[]): ImportedSource[] {
  return profiles.map((profile) => ({
    ...profile,
    config: {
      ...profile.config,
      password: '',
      ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null,
    },
  }));
}

export function createProject(name: string): ProjectWorkspace {
  const id = crypto.randomUUID();
  const tabId = crypto.randomUUID();
  const sql = 'SELECT current_database(), current_user;\n';
  return {
    id,
    name,
    profiles: [],
    tabs: [{ id: tabId, name: 'Query 1', sql, savedSql: sql, path: null }],
    activeTabId: tabId,
    history: [],
    sidebarWidth: 300,
  };
}

export function useWorkspace(
  snapshot: ProjectSnapshot,
  restore: (project: ProjectWorkspace) => void,
  onLiveSync?: (incoming: ProjectWorkspace) => void,
) {
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [ready, setReady] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState('');
  const [windowWarning, setWindowWarning] = useState<ProjectWindowWarning | null>(null);
  const workspaceRef = useRef<WorkspaceState | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const callbacks = useRef({ restore, onLiveSync });
  callbacks.current = { restore, onLiveSync };
  const transitionRef = useRef(false);
  const reloadSequence = useRef(0);
  const reloadPending = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const enqueue = useCallback((next: WorkspaceState): Promise<Reply<WorkspaceState>> => {
    const pending = queue.current.then(() => api.saveWorkspace(next));
    queue.current = pending.catch(() => undefined);
    return pending.then((response) => {
      setError(response.ok ? '' : `Project could not be saved: ${response.error.message}`);
      return response;
    });
  }, []);

  const capture = useCallback((profiles?: ImportedSource[]) => {
    const current = workspaceRef.current;
    if (!current) return null;
    const snapshot = snapshotRef.current;
    return {
      ...current,
      projects: current.projects.map((project) =>
        project.id === current.activeProjectId
          ? { ...project, ...snapshot, profiles: cleanProfiles(profiles ?? snapshot.profiles) }
          : project,
      ),
    };
  }, []);

  const publish = useCallback((next: WorkspaceState) => {
    workspaceRef.current = next;
    setWorkspace(next);
  }, []);

  const reloadProjects = useCallback(async () => {
    reloadPending.current = true;
    if (transitionRef.current || !workspaceRef.current) return;
    const sequence = ++reloadSequence.current;
    const response = await api.loadWorkspace();
    if (sequence !== reloadSequence.current || transitionRef.current) return;
    reloadPending.current = false;
    const current = workspaceRef.current;
    if (!response.ok || response.value.activeProjectId !== current.activeProjectId) return;
    const active = current.projects.find((project) => project.id === current.activeProjectId);
    const incomingActive = response.value.projects.find(
      (project) => project.id === current.activeProjectId,
    );
    if (incomingActive && active) {
      const localTabIds = new Set(active.tabs.map((tab) => tab.id));
      const localProfileIds = new Set(active.profiles.map((profile) => profile.id));
      const hasAddedTabs = incomingActive.tabs.some((tab) => !localTabIds.has(tab.id));
      const hasAddedProfiles = incomingActive.profiles.some(
        (profile) => !localProfileIds.has(profile.id),
      );
      if (hasAddedTabs || hasAddedProfiles) {
        callbacks.current.onLiveSync?.(incomingActive);
      }
    }
    publish({
      ...response.value,
      projects: response.value.projects.map((project) =>
        project.id === active?.id ? { ...active, name: project.name } : project,
      ),
    });
  }, [publish]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const next = capture();
    if (!next) return false;
    publish(next);
    return (await enqueue(next)).ok;
  }, [capture, enqueue, publish]);

  useEffect(() => {
    let cancelled = false;
    void api.loadWorkspace().then((response) => {
      if (cancelled) return;
      if (!response.ok) {
        setError(`Projects could not be opened: ${response.error.message}`);
        return;
      }
      const project = response.value.projects.find(
        (project) => project.id === response.value.activeProjectId,
      );
      if (!project) {
        setError('The saved workspace has no active project.');
        return;
      }
      publish(response.value);
      callbacks.current.restore(project);
      setReady(true);
      if (reloadPending.current) void reloadProjects();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer.current);
    };
  }, [publish, reloadProjects]);

  useEffect(() => {
    const seq = reloadSequence;
    const stop = listenSafely('projects-changed', () => {
      void reloadProjects();
    });
    return () => {
      seq.current++;
      reloadPending.current = false;
      stop();
    };
  }, [reloadProjects]);

  useEffect(() => {
    if (!ready || transitionRef.current) return;
    const next = capture();
    if (!next) return;
    publish(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void enqueue(next);
    }, 250);
    return () => clearTimeout(timer.current);
  }, [snapshot, ready, capture, enqueue, publish]);

  const saveProfiles = useCallback(
    async (profiles: ImportedSource[]): Promise<Reply<ImportedSource[]>> => {
      if (transitionRef.current)
        return { ok: false, error: { message: 'Projects are switching. Try again.' } };
      clearTimeout(timer.current);
      const next = capture(profiles);
      if (!next) return { ok: false, error: { message: 'Projects are not available yet.' } };
      const projectId = next.activeProjectId;
      const response = await enqueue(next);
      if (!response.ok) return response;
      const saved = response.value.projects.find((project) => project.id === projectId);
      if (!saved || transitionRef.current || workspaceRef.current?.activeProjectId !== projectId)
        return {
          ok: false,
          error: { message: 'The active project changed while saving data sources.' },
        };
      const latest = workspaceRef.current;
      const snapshot = snapshotRef.current;
      publish({
        ...response.value,
        projects: response.value.projects.map((project) =>
          project.id === latest.activeProjectId
            ? { ...project, ...snapshot, profiles: saved.profiles }
            : project,
        ),
      });
      return {
        ok: true,
        value: saved.profiles,
      };
    },
    [capture, enqueue, publish],
  );

  const transition = useCallback(
    async (
      mutate: () => Promise<Reply<WorkspaceState | null>>,
      closeIfRemoved = false,
      onFailure: (message: string) => void = setError,
    ) => {
      if (!workspaceRef.current || transitionRef.current) return false;
      reloadSequence.current++;
      transitionRef.current = true;
      setSwitching(true);
      try {
        if (!(await flush())) return false;
        const previousId = workspaceRef.current!.activeProjectId;
        const response = await mutate();
        if (!response.ok) {
          onFailure(response.error.message);
          return false;
        }
        if (!response.value) {
          if (closeIfRemoved)
            await getCurrentWindow()
              .destroy()
              .catch(() => undefined);
          return true;
        }
        const next = response.value;
        setError('');
        publish(next);
        const project =
          next.projects.find((item) => item.id === next.activeProjectId) ?? next.projects[0];
        if (project && project.id !== previousId) callbacks.current.restore(project);
        return true;
      } finally {
        transitionRef.current = false;
        setSwitching(false);
        if (reloadPending.current) void reloadProjects();
      }
    },
    [flush, publish, reloadProjects],
  );

  const clearWindowWarning = useCallback(
    (id?: string) =>
      setWindowWarning((current) => (!id || current?.projectId === id ? null : current)),
    [],
  );
  const select = useCallback(
    async (id: string) => {
      const opened =
        id === workspaceRef.current?.activeProjectId ||
        (await transition(() => api.switchProject(id)));
      if (opened) clearWindowWarning(id);
      return opened;
    },
    [transition, clearWindowWarning],
  );
  const importProject = useCallback(
    (project: ProjectWorkspace, separateWindow = false) =>
      transition(async () => {
        const response = await api.createProject(project, separateWindow);
        if (!response.ok) return response;
        setWindowWarning(
          response.value.windowWarning
            ? { projectId: project.id, message: response.value.windowWarning }
            : null,
        );
        return { ok: true, value: response.value.workspace };
      }),
    [transition],
  );
  const add = useCallback(
    (name: string, separateWindow = false) => importProject(createProject(name), separateWindow),
    [importProject],
  );
  const openWindow = useCallback(
    async (id: string) => {
      const opened = await transition(
        () => api.openProjectWindow(id),
        false,
        (message) => {
          if (windowWarning?.projectId === id) setWindowWarning({ projectId: id, message });
          else setError(message);
        },
      );
      if (opened) clearWindowWarning(id);
      return opened;
    },
    [transition, clearWindowWarning, windowWarning],
  );
  const rename = useCallback(
    (name: string) => transition(() => api.renameProject(name)),
    [transition],
  );
  const remove = useCallback(() => transition(() => api.removeProject(), true), [transition]);

  return {
    workspace,
    ready,
    switching,
    lockedRef: transitionRef,
    error,
    windowWarning,
    clearWindowWarning,
    flush,
    saveProfiles,
    select,
    add,
    importProject,
    rename,
    remove,
    openWindow,
  };
}
