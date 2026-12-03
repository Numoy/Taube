import { ChevronRight, Plus, X } from 'lucide-react';
import {
  FolderIcon as FolderOpen,
  QueryConsoleIcon as FileCode2,
} from '../components/DatabaseIcons';
import { AssistantPanel } from '../assistant/AssistantPanel';
import { ClaudeTerminal } from '../assistant/ClaudeTerminal';
import type { AppController } from './appController';

interface RightToolPaneProps {
  app: AppController;
}

export function RightToolPane({ app }: RightToolPaneProps) {
  const { workspace, projectScope, sqlAssistant, editorTabs } = app;
  const { editor, fileBusy, active, outline, tabs } = workspace.editor;
  const { gridBusy } = workspace.results;
  const { closing } = workspace.projects;
  const { setAiSettingsOpen, ai, setAiChatBusy } = workspace.assistant;
  const { layout, rightPanel } = workspace.layout;
  const { projects, currentProject, projectName } = projectScope;
  const {
    changeProjectFolder,
    projectFilesLoading,
    refreshProjectFiles,
    projectFilesError,
    projectFiles,
    openProjectFile,
  } = projectScope.navigation;
  const {
    aiScopeKey,
    aiChatConnectionId,
    aiMetadataRevision,
    aiChatContext,
    getAiChatContext,
    prepareAiChatContext,
    applyAiChat,
    openAiConsole,
    revealAiReference,
    cancelInlineRequests,
  } = sqlAssistant;

  return (
    <>
      {rightPanel === 'ai' && <div className="ai-divider" {...layout.divider('ai')} />}
      <div
        className={ai.choice === 'claude' ? 'ai-panel-slot claude-panel-slot' : 'ai-panel-slot'}
        id="workspace-ai-chat"
        hidden={rightPanel !== 'ai'}
        style={{ width: layout.sizes.ai }}
      >
        <AssistantPanel
          requestScopeKey={JSON.stringify([
            aiScopeKey,
            aiChatConnectionId,
            aiMetadataRevision,
            ai.ready,
            ai.choice === 'cloud' ? ai.cloud?.revision : null,
            closing,
            projects.switching,
          ])}
          context={aiChatContext}
          getContext={getAiChatContext}
          prepareContext={prepareAiChatContext}
          provider={ai.provider}
          providerLabel={ai.providerLabel}
          recipient={ai.recipient}
          ready={ai.ready}
          unavailableReason={ai.unavailableReason}
          visible={!!ai.provider && rightPanel === 'ai'}
          onConfigure={() => setAiSettingsOpen(true)}
          onHide={layout.hideRightPane}
          onApply={applyAiChat}
          onOpenConsole={openAiConsole}
          onRevealReference={revealAiReference}
          onBeforeSend={cancelInlineRequests}
          onBusyChange={setAiChatBusy}
        />
        {ai.choice === 'claude' && (
          <ClaudeTerminal
            key={JSON.stringify([currentProject?.id, ai.grantRevision, ai.ready])}
            revision={ai.grantRevision}
            ready={ai.ready}
            unavailableReason={ai.unavailableReason}
            visible={rightPanel === 'ai'}
            onConfigure={() => setAiSettingsOpen(true)}
            onHide={layout.hideRightPane}
          />
        )}
      </div>
      {rightPanel && rightPanel !== 'ai' && (
        <aside
          className="right-tool-window"
          inert={gridBusy}
          aria-label={rightPanel === 'files' ? 'Files tool window' : 'Structure tool window'}
        >
          <div className="sidebar-heading">
            <span>{rightPanel === 'files' ? 'Files' : 'Structure'}</span>
            <button
              className="icon-button"
              aria-label="Hide right tool window"
              onClick={layout.hideRightPane}
            >
              <X size={14} />
            </button>
          </div>
          {rightPanel === 'files' ? (
            <>
              <div className="files-toolbar">
                <button className="subtle-button" onClick={() => void editorTabs.openSqlFile()}>
                  <FolderOpen size={14} />
                  Open SQL File…
                </button>
                <button
                  className="subtle-button"
                  disabled={fileBusy}
                  onClick={() => void changeProjectFolder()}
                >
                  <Plus size={14} />
                  Add SQL Folder…
                </button>
                <button
                  className="subtle-button"
                  disabled={projectFilesLoading}
                  onClick={() => void refreshProjectFiles()}
                >
                  Refresh SQL Folders
                </button>
              </div>
              <div className="file-tree">
                <div className="project-file-root">
                  <ChevronRight size={13} className="rotate" />
                  <FolderOpen size={14} />
                  {projectName}
                </div>
                {projectFilesLoading && <p role="status">Loading project SQL files…</p>}
                {projectFilesError && <p role="alert">{projectFilesError}</p>}
                {!projectFiles?.roots.length && !projectFilesLoading && (
                  <p className="tree-empty">Add a SQL folder to include unopened project files.</p>
                )}
                {projectFiles?.roots.map((root) => (
                  <div className="sql-folder-root" key={root}>
                    <FolderOpen size={14} />
                    <span title={root}>{root}</span>
                    <button
                      className="icon-button"
                      aria-label={`Remove SQL folder ${root}`}
                      disabled={fileBusy}
                      onClick={() => void changeProjectFolder(root)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
                {projectFiles?.files.map((file) => (
                  <button
                    className={
                      active?.path &&
                      (projectFiles.aliases[active.path] ?? active.path) === file.path
                        ? 'selected'
                        : ''
                    }
                    key={file.path}
                    title={file.path}
                    aria-label={`Open project SQL file ${file.path}`}
                    disabled={fileBusy}
                    onClick={() => void openProjectFile(file.path)}
                  >
                    <FileCode2 size={14} />
                    <span>{file.path}</span>
                  </button>
                ))}
                {projectFiles?.warnings.length || projectFiles?.truncated ? (
                  <details className="sql-folder-warnings">
                    <summary>Project file scan details</summary>
                    {projectFiles.truncated && (
                      <p>The folder scan reached its file or size limit.</p>
                    )}
                    {projectFiles.warnings.map((warning, at) => (
                      <p key={at}>{warning}</p>
                    ))}
                  </details>
                ) : null}
                <div className="tree-database">
                  <FolderOpen size={14} />
                  Open SQL documents
                </div>
                {tabs.map((tab) => (
                  <button
                    className={tab.id === active?.id ? 'selected' : ''}
                    key={tab.id}
                    title={tab.path ?? 'Unsaved query console'}
                    onClick={() => editorTabs.selectTab(tab.id)}
                  >
                    <FileCode2 size={14} />
                    <span>{tab.name}.sql</span>
                    {tab.sql !== tab.savedSql && <i className="unsaved-dot" />}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="sql-structure">
              <div className="tree-database">
                <FileCode2 size={14} />
                {active ? `${active.name}.sql` : 'No open file'}
              </div>
              {outline.map((item, index) => (
                <button key={item.offset} onClick={() => editor.current?.focusError(item.offset)}>
                  <span>{index + 1}</span>
                  <code>{item.label}</code>
                </button>
              ))}
              {!outline.length && <p className="tree-empty">No SQL statements.</p>}
            </div>
          )}
        </aside>
      )}
    </>
  );
}
