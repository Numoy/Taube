import { formatDatabaseError } from './workbenchActions';
import type { JobOrigin } from './backgroundJobs';
import type { ResultExportRequest, ResultExportResult } from '../../shared/types';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';

export function createResultExportActions(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'jobs' | 'layout'
  >,
  projectScope: Pick<WorkbenchProject, 'currentProject' | 'projectName'>,
) {
  const { active } = workspace.editor;
  const { databaseSession } = workspace.sessions;
  const { profilesRef } = workspace.sources;
  const {
    gridOperation,
    setShowMonitor,
    resultExportOwners,
    foregroundResultExports,
    setExportProgress,
  } = workspace.results;
  const { setActivityViewRequest, activity } = workspace.jobs;
  const { layout } = workspace.layout;
  const { currentProject, projectName } = projectScope;

  function jobOrigin(sourceId: string | null): JobOrigin {
    return {
      projectId: currentProject?.id ?? 'default',
      projectName,
      sourceId,
      sourceName: profilesRef.current.find((source) => source.id === sourceId)?.config.name ?? null,
    };
  }
  function showActivity() {
    setShowMonitor(false);
    layout.setResultsVisible(true);
    layout.setServicesTreeVisible(true);
    setActivityViewRequest((value) => value + 1);
  }
  function backgroundResultExport() {
    for (const [id, owner] of resultExportOwners.current)
      if (owner === databaseSession) foregroundResultExports.current.delete(id);
    showActivity();
  }
  async function exportResult(request: ResultExportRequest): Promise<ResultExportResult | null> {
    const owner = databaseSession;
    if (owner.busy || gridOperation.current)
      throw new Error('Wait for this session’s current operation to finish before exporting.');
    const cancel = async () => {
      const response = await owner.api.cancelResultExport(request.exportId);
      if (!response.ok) throw new Error(formatDatabaseError(response.error));
      return response.value;
    };
    activity.begin({
      id: request.exportId,
      kind: 'export',
      label: 'Export query results',
      origin: jobOrigin(active?.dataSourceId ?? owner.profileId),
      cancel,
    });
    owner.set('exporting', true);
    resultExportOwners.current.set(request.exportId, owner);
    foregroundResultExports.current.add(request.exportId);
    setExportProgress(null);
    try {
      const response = await owner.api.exportResult(request);
      if (!response.ok) throw new Error(formatDatabaseError(response.error));
      if (response.value) {
        activity.update(request.exportId, {
          rows: response.value.rows,
          bytes: response.value.bytes,
        });
        activity.finish(request.exportId, { path: response.value.path });
      } else activity.canceled(request.exportId, 'No export destination was selected.');
      return response.value;
    } catch (error) {
      activity.fail(request.exportId, error);
      throw error;
    } finally {
      resultExportOwners.current.delete(request.exportId);
      foregroundResultExports.current.delete(request.exportId);
      owner.set('exporting', false);
      setExportProgress((previous) => (previous?.exportId === request.exportId ? null : previous));
    }
  }
  async function cancelResultExport(exportId: string) {
    await activity.cancel(exportId);
    const job = activity.jobs.find((job) => job.id === exportId);
    if (job?.state === 'running' && job.detail) throw new Error(job.detail);
  }

  return {
    jobOrigin,
    showActivity,
    backgroundResultExport,
    exportResult,
    cancelResultExport,
  };
}
