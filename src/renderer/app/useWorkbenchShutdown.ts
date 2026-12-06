import { useEffect, useRef, type RefObject } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { api, databaseSessionStatuses } from '../api';
import type { BackgroundJobsStore } from './backgroundJobs';
import type { CompletionLearningStore } from '../editor/completionLearning';

function hasPendingBackendStatus(status: Awaited<ReturnType<typeof databaseSessionStatuses>>) {
  return (
    !status.ok ||
    !Array.isArray(status.value) ||
    status.value.some(
      (item) =>
        item.error ||
        (item.transaction?.state && item.transaction.state !== 'idle') ||
        item.transaction?.gridPending,
    )
  );
}

export function useWorkbenchShutdown(params: {
  closingRef: RefObject<boolean>;
  setClosing: (closing: boolean) => void;
  setStatusError: (message: string) => void;
  showActivity: () => void;
  setResultsVisible: (visible: boolean) => void;
  activity: BackgroundJobsStore;
  anySessionHasWork: () => boolean;
  anySessionBusy: () => boolean;
  gridOperation: RefObject<boolean>;
  pageBusy: boolean;
  running: string | null;
  executionOperation: RefObject<boolean>;
  refreshing: boolean;
  completionLearning: CompletionLearningStore;
  projects: {
    ready: boolean;
    switching: boolean;
    flush: () => Promise<boolean>;
  };
  hasBlockingDialogOrUiWork: (includeUpdates?: boolean) => boolean;
}) {
  const {
    closingRef,
    setClosing,
    setStatusError,
    showActivity,
    setResultsVisible,
    activity,
    anySessionHasWork,
    anySessionBusy,
    gridOperation,
    pageBusy,
    running,
    executionOperation,
    refreshing,
    completionLearning,
    projects,
    hasBlockingDialogOrUiWork,
  } = params;

  const closeWindow = useRef<() => Promise<void>>(async () => {});
  closeWindow.current = async () => {
    if (closingRef.current) return;
    if (activity.hasActive()) {
      setStatusError(
        'Wait for background activity to finish or cancel it in Services before closing.',
      );
      showActivity();
      return;
    }
    if (anySessionHasWork() || gridOperation.current) {
      setStatusError(
        'Commit, roll back, or revert pending changes in every console before closing this project.',
      );
      setResultsVisible(true);
      return;
    }
    if (projects.switching || anySessionBusy() || pageBusy) {
      setStatusError('Wait for the current operation to finish before closing.');
      return;
    }
    if (hasBlockingDialogOrUiWork()) {
      setStatusError('Finish the current dialog before closing.');
      return;
    }
    closingRef.current = true;
    setClosing(true);
    try {
      const status = await databaseSessionStatuses();
      if (hasPendingBackendStatus(status)) {
        setStatusError(
          'A database session is busy or has an unfinished transaction. Finish it before closing this project.',
        );
        return;
      }
      await completionLearning.flush();
      if (!projects.ready || (await projects.flush())) await getCurrentWindow().destroy();
    } catch {
      setStatusError('The window could not be closed. Your project remains open.');
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((event) => {
        event.preventDefault();
        void closeWindow.current();
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => setStatusError('The window close handler could not be connected.'));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [setStatusError]);

  const quitWindow = useRef<(requestId?: number, forUpdate?: boolean) => Promise<void>>(
    async () => {},
  );
  quitWindow.current = async (requestId, forUpdate = false) => {
    if (
      closingRef.current ||
      activity.hasActive() ||
      anySessionHasWork() ||
      gridOperation.current ||
      anySessionBusy() ||
      pageBusy ||
      projects.switching ||
      hasBlockingDialogOrUiWork(false) ||
      (forUpdate && (running || executionOperation.current || refreshing || pageBusy))
    ) {
      await api.quitReady(false, requestId);
      setStatusError(
        forUpdate
          ? 'Commit, roll back, or revert pending changes and finish open operations before installing an update.'
          : 'Commit, roll back, or revert pending changes and finish open dialogs before quitting.',
      );
      return;
    }
    closingRef.current = true;
    setClosing(true);
    try {
      const status = await databaseSessionStatuses();
      if (hasPendingBackendStatus(status)) {
        await api.quitReady(false, requestId);
        closingRef.current = false;
        setClosing(false);
        setStatusError(
          forUpdate
            ? 'A database session is busy or has an unfinished transaction. Finish it before installing an update.'
            : 'A database session is busy or has an unfinished transaction. Finish it before quitting.',
        );
        return;
      }
      await completionLearning.flush();
      const saved = !projects.ready || (await projects.flush());
      const response = await api.quitReady(saved, requestId);
      if (!saved || !response.ok) {
        closingRef.current = false;
        setClosing(false);
        if (!response.ok) setStatusError(response.error.message);
      }
    } catch {
      closingRef.current = false;
      setClosing(false);
      setStatusError('Your project could not be saved. BirdSQL remains open.');
      await api.quitReady(false, requestId).catch(() => undefined);
    }
  };

  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    for (const [event, handler] of [
      [
        'workspace-quit',
        (event: import('@tauri-apps/api/event').Event<{ requestId?: number }>) => {
          void quitWindow.current(event.payload?.requestId);
        },
      ],
      [
        'workspace-update',
        (event: import('@tauri-apps/api/event').Event<{ requestId?: number }>) => {
          void quitWindow.current(event.payload?.requestId, true);
        },
      ],
      [
        'workspace-quit-cancelled',
        () => {
          closingRef.current = false;
          setClosing(false);
          setStatusError(
            'Quit canceled. Finish open dialogs and save all projects before trying again.',
          );
        },
      ],
    ] as const) {
      void listen(event, handler)
        .then((stop) => {
          if (disposed) stop();
          else stops.push(stop);
        })
        .catch(() => setStatusError('Quit coordination could not be connected.'));
    }
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, [closingRef, setClosing, setStatusError]);
}
