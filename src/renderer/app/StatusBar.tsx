import { LoaderCircle, PanelBottom, ShieldCheck } from 'lucide-react';
import { pendingGridRows } from '../grid/gridDrafts';
import { GridTransactionStatus } from '../grid/GridTransactionStatus';
import { consoleSessionKey, sessionHasWork } from './consoleSessions';
import type { AppController } from './appController';

interface StatusBarProps {
  app: AppController;
}

export function StatusBar({ app }: StatusBarProps) {
  const {
    workspace,
    projectScope,
    resultActions,
    queryExecution,
    editorTabs,
    busy,
    paneNavigationDisabled,
    command,
  } = app;
  const { active, cursor, tabs, publishTabs } = workspace.editor;
  const {
    databaseSessionId,
    databaseSession,
    gridDrafts,
    connection,
    transaction,
    databaseSessions,
    tunnel,
  } = workspace.sessions;
  const { selectedMetadata, modal, selectedSourceId, catalogLoading } = workspace.sources;
  const {
    serviceOutput,
    statement,
    gridBusy,
    pageBusy,
    showMonitor,
    setGridRevision,
    setRecoveryTabId,
  } = workspace.results;
  const { projectDialog } = workspace.projects;
  const { serverMonitor } = workspace.tools;
  const { resultsVisible, focusPaneControl } = workspace.layout;
  const { setStatusError, statusError } = workspace.dialogs;
  const { projects, hasGridDrafts, transactionPending } = projectScope;

  return (
    <>
      {[...databaseSessions.current.entries()].some(
        ([key, state]) => key !== databaseSessionId && sessionHasWork(state),
      ) && (
        <div className="transaction-session-bar">
          <span>Another session has pending changes.</span>
          {[...databaseSessions.current.entries()]
            .filter(([key, state]) => key !== databaseSessionId && sessionHasWork(state))
            .map(([key]) => {
              const owner = tabs.find((tab) => consoleSessionKey(tab) === key);
              return owner ? (
                <button
                  key={key}
                  className="subtle-button"
                  onClick={() => editorTabs.selectTab(owner.id)}
                >
                  Open {owner.name}
                </button>
              ) : null;
            })}
        </div>
      )}
      {connection && databaseSession.transactionUnverified && (
        <div className="transaction-session-bar" role="status">
          <span>Transaction status unknown. Check the session before retrying a write.</span>
          <button
            className="subtle-button"
            disabled={busy || modal || !!projectDialog}
            onClick={() => void resultActions.checkTransaction()}
          >
            {databaseSession.checkingTransaction ? 'Checking…' : 'Check transaction'}
          </button>
        </div>
      )}
      {active?.transactionInterrupted && (
        <div className="transaction-session-bar">
          <span>
            This console’s previous transaction ended with its connection. Verify any uncertain
            commit before running SQL again.
          </span>
          <button
            className="subtle-button"
            onClick={() =>
              publishTabs((items) =>
                items.map((tab) =>
                  tab.id === active.id ? { ...tab, transactionInterrupted: false } : tab,
                ),
              )
            }
          >
            Dismiss
          </button>
        </div>
      )}
      {!!active?.recoveredEdits?.length && (
        <div className="transaction-session-bar">
          <span>Recovered unsent row edits are available for review.</span>
          <button className="subtle-button" onClick={() => setRecoveryTabId(active.id)}>
            Review Recovered Edits
          </button>
        </div>
      )}
      {connection &&
        (transactionPending || hasGridDrafts) &&
        (!resultsVisible ||
          (serverMonitor && showMonitor) ||
          serviceOutput ||
          !statement?.columns.length ||
          active?.error) && (
          <div className="transaction-session-bar">
            <GridTransactionStatus
              transaction={transaction}
              pending={pendingGridRows(gridDrafts.current)}
            />
            <button
              className="subtle-button"
              disabled={busy || modal || !!projectDialog || transaction.state === 'failed'}
              onClick={() => void resultActions.finishGridTransaction(true)}
            >
              Submit and Commit
            </button>
            <button
              className="subtle-button"
              disabled={busy || modal || !!projectDialog}
              onClick={() => void resultActions.finishGridTransaction(false)}
            >
              Roll Back
            </button>
          </div>
        )}
      {(gridBusy || pageBusy) && (
        <div className="grid-operation-status" role="status">
          <LoaderCircle size={14} className="spin" />
          <span>{pageBusy ? 'Loading result page…' : 'Applying grid changes…'}</span>
          <button className="subtle-button" onClick={() => void queryExecution.cancelGrid()}>
            Cancel operation
          </button>
        </div>
      )}
      {transaction.connectionLost && hasGridDrafts && (
        <div className="transaction-session-bar">
          <span>The connection was lost. Local edits have not been submitted.</span>
          <button
            className="subtle-button"
            disabled={gridBusy}
            onClick={() => {
              gridDrafts.current.clear();
              setGridRevision((value) => value + 1);
              setStatusError('Local edits reverted. Reconnect to continue.');
            }}
          >
            Revert Local Changes
          </button>
        </div>
      )}
      {projects.error && projects.ready && (
        <div className="project-save-error" role="alert">
          <span>{projects.error}</span>
          <button onClick={() => void projects.flush()}>Retry saving project</button>
        </div>
      )}
      <footer className="statusbar">
        {!resultsVisible && (
          <button
            className="services-toggle"
            aria-label="Services"
            title="Show Services"
            aria-expanded={false}
            disabled={paneNavigationDisabled}
            onClick={() => {
              command('view.toggleResults');
              focusPaneControl('.services-heading button[aria-label="Hide Services"]');
            }}
          >
            <PanelBottom size={14} />
            Services
          </button>
        )}
        <span className={connection ? 'connection-status connected' : 'connection-status'}>
          <span />
          {connection ? `Connected to ${connection.database}` : 'Not connected'}
        </span>
        {tunnel && (
          <span className="ssh-session" title={`SSH tunnel via ${tunnel}`}>
            <ShieldCheck size={12} />
            SSH tunnel
          </span>
        )}
        {statusError ? (
          <span className="status-error" role="alert" title={statusError}>
            {statusError}
          </span>
        ) : (
          <span aria-label="Catalog metadata status">
            {selectedMetadata
              ? `${selectedMetadata.tables.length} tables / ${selectedMetadata.tables.reduce((sum, table) => sum + table.columns.length, 0)} columns${Object.values(catalogLoading).some((item) => item.sourceId === selectedSourceId) ? ' · Loading database details…' : selectedMetadata.catalog?.stale ? ' · Metadata needs refresh' : selectedMetadata.catalog && !selectedMetadata.catalog.complete ? ' · Details load as needed' : ' available for completion'}`
              : 'SQL workspace ready'}
          </span>
        )}
        <span className="cursor-position">
          Ln {cursor.line}, Col {cursor.column}
        </span>
        <span>UTF-8</span>
      </footer>
    </>
  );
}
