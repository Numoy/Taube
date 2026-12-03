import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  ChevronDown,
  CircleHelp,
  Download,
  Menu,
  Moon,
  PanelLeft,
  Search,
  Sparkles,
  Sun,
} from 'lucide-react';
import birdsqlMark from '../assets/birdsql-mark.svg';
import { ActionMenu, MenuBar, type MenuEntry } from '../components/Menus';
import { ProjectSwitcher } from '../projects/ProjectSwitcher';
import type { AppController } from './appController';

interface TitleBarProps {
  app: AppController;
  menuGroups: { label: string; entries: MenuEntry[] }[];
  dispatchMenu(id: string): void;
}

export function TitleBar({ app, menuGroups, dispatchMenu }: TitleBarProps) {
  const { workspace, projectScope, paneNavigationDisabled, command } = app;
  const {
    projectSnapshot,
    projectDialog,
    setProjectDialog,
    setProjectsOpen,
    setProjectWindowMode,
    projectsOpen,
    projectWindowMode,
    setProjectTransfer,
  } = workspace.projects;
  const { showSidebar, rightPanel, focusPaneControl } = workspace.layout;
  const { setTheme, theme } = workspace.preferences;
  const { setHelp, help } = workspace.dialogs;
  const { projects, updates, projectBusy, currentProject, externalDialog } = projectScope;

  return (
    <header
      className="titlebar"
      inert={externalDialog}
      onMouseDown={(event) => {
        if (
          event.button === 0 &&
          !(event.target as HTMLElement).closest('button,input,select,[role=menu],[role=menubar]')
        )
          void getCurrentWindow().startDragging();
      }}
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest('button,[role=menu],[role=menubar]'))
          void getCurrentWindow().toggleMaximize();
      }}
    >
      <div className="brand" title="BirdSQL">
        <img className="brand-mark" src={birdsqlMark} alt="BirdSQL" />
        <span>BirdSQL</span>
      </div>
      <ProjectSwitcher
        onTransfer={(mode) => {
          if (!projectBusy && currentProject)
            setProjectTransfer({ mode, project: { ...currentProject, ...projectSnapshot } });
        }}
        error={projects.error}
        windowWarning={projects.windowWarning}
        onDismissWindowWarning={projects.clearWindowWarning}
        workspace={projects.workspace}
        disabled={projectBusy}
        open={projectsOpen}
        setOpen={(open) => {
          setProjectsOpen(open);
          if (!open) setProjectWindowMode(false);
        }}
        dialog={projectDialog}
        setDialog={setProjectDialog}
        windowMode={projectWindowMode}
        onOpenWindow={(id) => (projectBusy ? Promise.resolve(false) : projects.openWindow(id))}
        onSelect={(id) => (projectBusy ? Promise.resolve(false) : projects.select(id))}
        onAdd={projects.add}
        onRename={projects.rename}
        onRemove={projects.remove}
      />
      <button
        className="pane-toggle explorer-toggle"
        aria-label="Explorer"
        title={showSidebar ? 'Hide explorer' : 'Show explorer'}
        aria-pressed={showSidebar}
        aria-controls={showSidebar ? 'workspace-explorer' : undefined}
        disabled={paneNavigationDisabled}
        onClick={() => command('view.toggleExplorer')}
      >
        <PanelLeft size={16} />
        <span>Explorer</span>
      </button>
      <div className="native-main-menu">
        <ActionMenu
          label="Main menu"
          icon={<Menu size={17} />}
          entries={menuGroups.map((group) => ({
            id: `main:${group.label}`,
            label: group.label,
            children: group.entries,
          }))}
          onAction={dispatchMenu}
        />
      </div>
      <MenuBar groups={menuGroups} onAction={dispatchMenu} />
      <button
        className="icon-button find-action-button"
        aria-label="Find Action"
        title="Find Action (⌘⇧A)"
        onClick={() => command('navigate.findAction')}
      >
        <Search size={15} />
        <span>Search actions</span>
        <kbd>⌘⇧A</kbd>
      </button>
      <div className="right-pane-controls" role="group" aria-label="Right pane">
        <button
          className="pane-toggle ai-chat-toggle"
          aria-label="AI chat"
          title={rightPanel === 'ai' ? 'Hide AI chat' : 'Show AI chat'}
          aria-pressed={rightPanel === 'ai'}
          aria-controls="workspace-ai-chat"
          disabled={paneNavigationDisabled}
          onClick={() => command('view.ai')}
        >
          <Sparkles size={16} />
          <span>AI chat</span>
        </button>
        <ActionMenu
          label="Choose right pane"
          disabled={paneNavigationDisabled}
          icon={<ChevronDown size={12} />}
          entries={[
            { id: 'view.ai', label: 'AI chat', checked: rightPanel === 'ai' },
            { id: 'view.files', label: 'Files', checked: rightPanel === 'files' },
            { id: 'view.structure', label: 'Structure', checked: rightPanel === 'structure' },
          ]}
          onAction={(id) => {
            command(id, true);
            focusPaneControl('.right-pane-controls .action-menu > button');
          }}
        />
      </div>
      <button
        className="icon-button theme-toggle"
        aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      >
        {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      {updates.status.availableVersion && (
        <button
          className="subtle-button"
          aria-label="BirdSQL update"
          onClick={() => updates.setOpen(true)}
        >
          <Download size={14} />
          Update
        </button>
      )}
      <button
        className="subtle-button help-button"
        aria-label="Keyboard shortcuts"
        onClick={() => setHelp(!help)}
      >
        <CircleHelp size={17} />
      </button>
    </header>
  );
}
