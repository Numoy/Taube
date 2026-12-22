import { lazy, Suspense } from 'react';
import { Check, Download, Minus, Pin } from 'lucide-react';
import { api } from '../api';
import { ActionMenu } from '../components/Menus';
import { lazyNamed } from '../components/LazyDialog';
import { HistoryIcon as Clock3, OutputIcon, ServicesIcon } from '../components/DatabaseIcons';
import type { ExtensionHostContext } from '../extensions/types';
import { ServicesTree } from '../explorer/ServicesTree';
import { ResultTabs } from '../grid/ResultTabs';
import { parseQueryPlan } from '../editor/queryPlan';
import { pinnedOriginalSql } from '../grid/pinnedResults';
import { QueryError, QueryOutput, QueryRunning } from '../editor/QueryOutput';
import { toCsv } from '../grid/results';
import type { AppController } from './appController';

const EditableGrid = lazy(() => import('../grid/EditableGrid'));
const ServerActivity = lazyNamed(() => import('../tools/ServerActivity'), 'ServerActivity');
const QueryPlanView = lazyNamed(() => import('../editor/QueryPlanView'), 'QueryPlanView');

interface ServicesDockProps {
  app: AppController;
}

export function ServicesDock({ app }: ServicesDockProps) {
  const {
    workspace,
    projectScope,
    resultActions,
    queryExecution,
    editorTabs,
    databaseTools,
    busy,
    command,
  } = app;
  const { active, tabs } = workspace.editor;
  const { gridDrafts, running, connection, transaction, tabRunning } = workspace.sessions;
  const { selectedMetadata, profiles } = workspace.sources;
  const {
    planBaseline,
    setPlanBaseline,
    gridSessions,
    visibleResults,
    selectedResult,
    statement,
    gridBusy,
    showMonitor,
    setShowMonitor,
    outputSelected,
    selectedColdRecipe,
    setGridRevision,
    exportProgress,
  } = workspace.results;
  const { activity, activityViewRequest } = workspace.jobs;
  const { serverMonitor } = workspace.tools;
  const { layout, resultsVisible, servicesTreeVisible, focusPaneControl } = workspace.layout;
  const { preferences } = workspace.preferences;
  const { setResultMenu, setStatusError } = workspace.dialogs;
  const { currentProject, addTab, hasGridDrafts } = projectScope;
  const { run } = projectScope.queryActions;
  const { databaseSession, profileId } = workspace.sessions;
  const connectionId = connection?.sessionId;
  const transformGeometries: ExtensionHostContext['transformGeometries'] =
    connectionId && active?.dataSourceId === profileId && !statement?.detached
      ? async (geometries, targetSrid) => {
          if (
            databaseSession.connection?.sessionId !== connectionId ||
            databaseSession.profileId !== profileId
          ) {
            throw new Error('The database connection changed. Run the spatial query again.');
          }
          const reply = await databaseSession.api.transformPostgisGeometries(
            connectionId,
            geometries,
            targetSrid,
          );
          if (!reply.ok) throw new Error(reply.error.message);
          return reply.value;
        }
      : undefined;

  return (
    <>
      {resultsVisible && (
        <div
          className="panel-divider results-divider"
          inert={gridBusy}
          {...layout.divider('editor')}
        />
      )}
      <section
        className="services-dock"
        hidden={!resultsVisible}
        inert={gridBusy}
        aria-label="Services"
        id="workspace-services"
      >
        <div className="services-heading">
          <span>
            <ServicesIcon size={15} />
            Services
          </span>
          {serverMonitor && (
            <div className="monitor-view-switch" role="group" aria-label="Services view">
              <button aria-pressed={!showMonitor} onClick={() => setShowMonitor(false)}>
                Query results
              </button>
              <button aria-pressed={showMonitor} onClick={() => setShowMonitor(true)}>
                Server activity
              </button>
            </div>
          )}
          <ActionMenu
            label="Services view options"
            entries={[
              {
                id: 'view.toggleServiceTree',
                label: 'Show Services Tree',
                checked: servicesTreeVisible,
              },
              {
                id: 'view.autoResults',
                label: 'Show automatically for query results',
                checked: layout.resultsOverride === null,
              },
              { id: 'view.toggleResults', label: 'Hide Services' },
            ]}
            onAction={(id) => command(id, true)}
          />
          <button
            className="icon-button"
            aria-label="Hide Services"
            title="Hide Services"
            aria-expanded={true}
            aria-controls="workspace-services"
            onClick={() => {
              editorTabs.chooseServicesVisibility(false);
              focusPaneControl('.services-toggle');
            }}
          >
            <Minus size={16} />
          </button>
        </div>
        {serverMonitor && (
          <Suspense fallback={null}>
            <ServerActivity
              key={JSON.stringify([
                serverMonitor.sourceId,
                serverMonitor.generation,
                serverMonitor.identity,
              ])}
              visible={resultsVisible && showMonitor}
              sourceName={serverMonitor.name}
              readOnly={serverMonitor.readOnly}
              onLoad={(lifetime) =>
                databaseTools.withToolSource(
                  serverMonitor.sourceId,
                  (config) => api.serverActivity(config),
                  serverMonitor,
                  lifetime,
                )
              }
              onSignal={(signal, lifetime) =>
                databaseTools.withToolSource(
                  serverMonitor.sourceId,
                  (config) => api.signalServerBackend(config, signal),
                  serverMonitor,
                  lifetime,
                )
              }
              onLoadHealth={(lifetime) =>
                databaseTools.withToolSource(
                  serverMonitor.sourceId,
                  (config) => api.databaseHealth(config),
                  serverMonitor,
                  lifetime,
                )
              }
              onListenChannel={(channel) =>
                databaseTools.withToolSource(
                  serverMonitor.sourceId,
                  (config) => api.startChannelListener(config, channel),
                  serverMonitor,
                )
              }
              onUnlistenChannel={(channel) => api.stopChannelListener(channel)}
              onSendNotify={(channel, payload) =>
                databaseTools.withToolSource(
                  serverMonitor.sourceId,
                  (config) => api.sendChannelNotification(config, channel, payload),
                  serverMonitor,
                )
              }
              onOpenQuery={(sql) => addTab(sql, serverMonitor.sourceId)}
              onCopyText={(text) => void app.copyText(text)}
              onClose={databaseTools.closeServerMonitor}
            />
          </Suspense>
        )}
        <div className="services-body" hidden={!!serverMonitor && showMonitor}>
          {servicesTreeVisible && (
            <>
              <div className="services-tree-width" style={{ width: layout.sizes.services }}>
                <ServicesTree
                  activity={activity}
                  activityViewRequest={activityViewRequest}
                  key={currentProject?.id ?? 'default'}
                  sessions={tabs
                    .filter((tab) => tab.result || tab.error || tabRunning(tab))
                    .map((tab) => ({
                      id: tab.id,
                      name: tab.name,
                      sourceId: tab.dataSourceId ?? null,
                      sourceName:
                        profiles.find((profile) => profile.id === tab.dataSourceId)?.config.name ??
                        'No data source',
                      duration:
                        tab.error || tabRunning(tab) ? null : (tab.result?.durationMs ?? null),
                      running: tabRunning(tab),
                      error: !!tab.error,
                    }))}
                  activeId={active?.id ?? null}
                  running={!!running}
                  onSelect={editorTabs.selectTab}
                  onNew={() => addTab()}
                  onStop={() => void queryExecution.cancel()}
                />
              </div>
              <div
                className="panel-divider services-tree-divider"
                {...layout.divider('services')}
              />
            </>
          )}
          {active ? (
            <>
              {' '}
              <section className="results-panel">
                <div className="results-toolbar">
                  <ResultTabs
                    consoleId={active.id}
                    items={visibleResults}
                    titles={{ ...active.resultCaptions, ...active.resultTitles }}
                    pinned={active.pinnedResults}
                    recipeIds={active.resultRecipeIds}
                    resultIds={active.resultIds}
                    selected={outputSelected ? null : selectedResult.index}
                    busy={busy}
                    onSelect={(index) => resultActions.selectResult(active.id, index)}
                    onClose={(index) =>
                      editorTabs.resultTabAction('result.close', active.id, index)
                    }
                    onContextMenu={(x, y, index) =>
                      setResultMenu({ x, y, tabId: active.id, index })
                    }
                  />
                  {active.result && statement && !outputSelected && running !== active.id ? (
                    <div className="results-actions">
                      {!active.error && !active.retainedResults?.includes(selectedResult.index) && (
                        <span className="query-duration">
                          <Clock3 size={12} />
                          {Math.round(active.result.durationMs)} ms
                        </span>
                      )}
                      <button
                        className="subtle-button"
                        disabled={!statement.columns.length}
                        onClick={() => {
                          void api.exportCsv(toCsv(statement)).then((response) => {
                            if (!response.ok) setStatusError(response.error.message);
                          });
                        }}
                      >
                        <Download size={14} />
                        Export CSV
                      </button>
                    </div>
                  ) : null}
                </div>
                <div
                  className="service-result-content"
                  id={`query-result-${active.id}`}
                  role="tabpanel"
                  aria-labelledby={`result-tab-${active.id}-${selectedResult?.index ?? 0}`}
                  hidden={outputSelected}
                >
                  {running === active.id && !outputSelected ? (
                    <QueryRunning settling={workspace.sessions.databaseSession.settling} />
                  ) : selectedColdRecipe ? (
                    <div className="results-empty pinned-result-placeholder">
                      <Pin size={24} />
                      <h3>Pinned result</h3>
                      <p>
                        {active.restoreErrors?.[selectedColdRecipe.id] ??
                          selectedColdRecipe.restoreReason ??
                          'Select Load Result to reconnect and restore this result from its original SQL.'}
                      </p>
                      <pre>{pinnedOriginalSql(selectedColdRecipe)}</pre>
                      <div>
                        <button
                          className="primary-button"
                          disabled={busy || !selectedColdRecipe.spec}
                          onClick={() =>
                            resultActions.loadPinnedResult(active.id, selectedColdRecipe.id)
                          }
                        >
                          Load Result
                        </button>
                        <button
                          className="subtle-button"
                          disabled={busy}
                          onClick={() =>
                            addTab(
                              pinnedOriginalSql(selectedColdRecipe),
                              selectedColdRecipe.sourceId,
                              selectedColdRecipe.schemaName,
                            )
                          }
                        >
                          Open Original SQL
                        </button>
                      </div>
                    </div>
                  ) : active.error &&
                    !!selectedResult &&
                    !outputSelected &&
                    !active.retainedResults?.includes(selectedResult.index) ? (
                    <QueryError error={active.error} />
                  ) : statement ? (
                    statement.columns.length ? (
                      <>
                        {!statement.edit && parseQueryPlan(statement) ? (
                          <Suspense fallback={null}>
                            <QueryPlanView
                              key={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? selectedResult?.index}`}
                              value={statement}
                              query={
                                active.resultSqls?.[selectedResult?.index ?? 0] ??
                                active.resultSql ??
                                active.sql
                              }
                              baseline={planBaseline}
                              onBaselineChange={setPlanBaseline}
                            />
                          </Suspense>
                        ) : (
                          <Suspense fallback={null}>
                            <EditableGrid
                              key={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? statement.page?.token ?? statement.edit?.token ?? selectedResult?.index}`}
                              sessionId={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? statement.page?.token ?? statement.edit?.token ?? selectedResult?.index}`}
                              sessions={gridSessions.current}
                              statement={statement}
                              schema={selectedMetadata}
                              extensionHost={
                                {
                                  preferences,
                                  updatePreferences: (patch) =>
                                    workspace.preferences.updatePreferences(patch),
                                  transformGeometries,
                                } satisfies ExtensionHostContext
                              }
                              onNavigateRelated={(request) =>
                                queryExecution.navigateRelated(active.id, statement, request)
                              }
                              defaultPageSize={preferences.defaultPageSize}
                              rowHeight={preferences.density === 'comfortable' ? 32 : 27}
                              onPageRequest={
                                statement.page
                                  ? (request) =>
                                      resultActions.requestGridPage(active.id, statement, request)
                                  : undefined
                              }
                              drafts={gridDrafts.current}
                              disabled={busy || !connection}
                              transaction={transaction}
                              hasPendingDrafts={hasGridDrafts}
                              onDraftChange={(token, draft) => {
                                if (draft) gridDrafts.current.set(token, draft);
                                else gridDrafts.current.delete(token);
                                setGridRevision((value) => value + 1);
                              }}
                              onSubmit={(draft) =>
                                resultActions.submitGridDraft(active.id, statement, draft)
                              }
                              onCommit={() => resultActions.finishGridTransaction(true)}
                              onRollback={() => resultActions.finishGridTransaction(false)}
                              onExport={resultActions.exportResult}
                              onExportBackground={resultActions.backgroundResultExport}
                              onCancelExport={resultActions.cancelResultExport}
                              exportProgress={exportProgress}
                              onCopyText={(text) => void app.copyText(text)}
                              onReadText={app.readText}
                              onExportCsv={async (csv) => {
                                const response = await api.exportCsv(csv);
                                if (!response.ok) setStatusError(response.error.message);
                              }}
                            />
                          </Suspense>
                        )}
                      </>
                    ) : (
                      <div className="results-empty success-state">
                        <Check size={25} />
                        <h3>
                          {statement.command}
                          {statement.truncated ? '' : ' completed'}
                        </h3>
                        <p>
                          {statement.truncated ? (
                            <>
                              PostgreSQL reported {statement.rowCount.toLocaleString()} row
                              {statement.rowCount === 1 ? '' : 's'}. Some result data was not
                              displayed.
                            </>
                          ) : (
                            <>
                              {statement.rowCount} row{statement.rowCount === 1 ? '' : 's'}{' '}
                              affected.
                            </>
                          )}
                        </p>
                      </div>
                    )
                  ) : (
                    <div className="results-empty">
                      <div className="result-illustration">
                        <span />
                        <span />
                        <span />
                      </div>
                      <h3>No results</h3>
                      <p>Run a query to explore the results here.</p>
                      <span className="shortcut-note">
                        ⌘ Return runs the statement at the cursor. Select SQL to run a selection.
                      </span>
                    </div>
                  )}
                  {!active.error && running !== active.id && active.result?.notices.length ? (
                    <details className="query-notices">
                      <summary>
                        {active.result.notices.length} database notice
                        {active.result.notices.length === 1 ? '' : 's'}
                      </summary>
                      {active.result.notices.map((notice, index) => (
                        <p key={index}>{notice}</p>
                      ))}
                    </details>
                  ) : null}
                </div>
                <QueryOutput
                  tab={active}
                  selected={outputSelected}
                  running={running === active.id}
                  settling={workspace.sessions.databaseSession.settling}
                  busy={active.dataSourceId ? projectScope.queryBusy : busy}
                  onRun={() => void run()}
                  onAddSource={() => command('file.newConnection')}
                />
              </section>{' '}
            </>
          ) : (
            <div className="services-no-console">
              <OutputIcon size={20} />
              <p>No query console selected.</p>
              <button className="subtle-button" onClick={() => addTab()}>
                New Query Console
              </button>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
