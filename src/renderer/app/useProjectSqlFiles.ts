import { useRef, useState, type RefObject } from 'react';
import type { ProjectSqlFiles } from '../../shared/types';
import { api } from '../api';
import { sqlFileTabName } from '../editor/sqlUsages';
import { newTab, type WorkspaceTab as Tab } from './workspaceTab';

interface UseProjectSqlFilesInput {
  projectId?: string;
  projectGeneration: RefObject<number>;
  tabsRef: RefObject<Tab[]>;
  active: Tab | null;
  navigationInteraction: RefObject<number>;
  navigationOrigin(): NavigationOriginLike | null;
  navigationOwnerCurrent(owner: NavigationOriginLike, requireActive?: boolean): boolean;
  currentId: RefObject<string>;
  fileBusy: boolean;
  setFileBusy(busy: boolean): void;
  selectTab(id: string, preserveSelection?: boolean): void;
  publishTabs(update: (tabs: Tab[]) => Tab[]): void;
  nextTabNumber(): number;
  onFolderChanged?: (projectId: string) => boolean;
  onFolderChangeError?: (message: string) => void;
}

export interface NavigationOriginLike {
  tabId: string;
  sql: string;
  sourceId: string | null;
  schemaName: string | null;
  sourceTarget: string;
  generation: number;
  from: number;
  to: number;
}

export function useProjectSqlFiles({
  projectId,
  projectGeneration,
  tabsRef,
  active,
  navigationInteraction,
  navigationOrigin,
  navigationOwnerCurrent,
  currentId,
  fileBusy,
  setFileBusy,
  selectTab,
  publishTabs,
  nextTabNumber,
  onFolderChanged,
  onFolderChangeError,
}: UseProjectSqlFilesInput) {
  const selectedSourceId = active?.dataSourceId ?? null;
  const [projectFiles, setProjectFiles] = useState<ProjectSqlFiles | null>(null);
  const [projectFilesLoading, setProjectFilesLoading] = useState(false);
  const [projectFilesError, setProjectFilesError] = useState('');
  const projectFilesSequence = useRef(0);

  function resetProjectFiles() {
    projectFilesSequence.current++;
    setProjectFiles(null);
    setProjectFilesError('');
    setProjectFilesLoading(false);
  }

  async function refreshProjectFiles() {
    const generation = projectGeneration.current,
      sequence = ++projectFilesSequence.current;
    if (!projectId) return null;
    setProjectFilesLoading(true);
    setProjectFilesError('');
    const response = await api.projectSqlFiles(
      tabsRef.current.flatMap((tab) => (tab.path ? [tab.path] : [])),
    );
    if (generation !== projectGeneration.current || sequence !== projectFilesSequence.current)
      return null;
    setProjectFilesLoading(false);
    if (!response.ok) {
      setProjectFilesError(response.error.message);
      return null;
    }
    if (!response.value || response.value.projectId !== projectId) {
      setProjectFilesError('The SQL folder response does not belong to this project.');
      return null;
    }
    setProjectFiles(response.value);
    return response.value;
  }

  async function changeProjectFolder(remove?: string) {
    if (fileBusy || !projectId) return;
    const generation = projectGeneration.current;
    projectFilesSequence.current++;
    setFileBusy(true);
    setProjectFilesLoading(false);
    setProjectFilesError('');
    try {
      const response = remove
        ? await api.removeProjectSqlFolder(remove)
        : await api.addProjectSqlFolder();
      if (generation !== projectGeneration.current) return;
      if (!response.ok) {
        setProjectFilesError(response.error.message);
        onFolderChangeError?.(response.error.message);
        return;
      }
      if (response.value.projectId !== projectId) {
        setProjectFilesError('The SQL folder response does not belong to this project.');
        return;
      }
      setProjectFiles(response.value);
      if (!onFolderChanged?.(projectId)) await refreshProjectFiles();
    } finally {
      if (generation === projectGeneration.current) setFileBusy(false);
    }
  }

  async function openProjectFile(path: string) {
    if (fileBusy || !projectId) return;
    const generation = projectGeneration.current,
      ticket = navigationInteraction.current,
      owner = navigationOrigin();
    const existing = tabsRef.current.find(
      (tab) => tab.path && (projectFiles?.aliases[tab.path] ?? tab.path) === path,
    );
    if (existing) {
      selectTab(existing.id);
      return;
    }
    setFileBusy(true);
    setProjectFilesError('');
    try {
      const response = await api.readProjectSqlFile(path);
      if (
        generation !== projectGeneration.current ||
        ticket !== navigationInteraction.current ||
        (owner ? !navigationOwnerCurrent(owner) : !!currentId.current)
      )
        return;
      if (!response.ok) {
        setProjectFilesError(response.error.message);
        return;
      }
      if (response.value.projectId !== projectId || response.value.path !== path) {
        setProjectFilesError('The SQL file identity changed. Refresh the project folders.');
        return;
      }
      const opened = tabsRef.current.find(
        (tab) => tab.path && (projectFiles?.aliases[tab.path] ?? tab.path) === response.value.path,
      );
      if (opened) {
        selectTab(opened.id);
        return;
      }
      const sql = response.value.sql.replace(/\r\n?/g, '\n');
      const tab: Tab = {
        ...newTab(nextTabNumber(), sql),
        name: sqlFileTabName(response.value.name),
        path: response.value.path,
        dataSourceId: selectedSourceId,
        schemaName: active?.schemaName ?? null,
      };
      publishTabs((previous) => [...previous, tab]);
      selectTab(tab.id);
    } finally {
      if (generation === projectGeneration.current) setFileBusy(false);
    }
  }

  return {
    projectFiles,
    setProjectFiles,
    projectFilesLoading,
    projectFilesError,
    refreshProjectFiles,
    changeProjectFolder,
    openProjectFile,
    resetProjectFiles,
  };
}
