import type { TransactionStatus } from '../../shared/types';
import type { MenuGroup } from '../components/Menus';

interface MenuTab {
  id: string;
  name: string;
  sql: string;
  savedSql: string;
  pinned?: boolean;
  definition?: unknown;
  error?: unknown;
}
export interface WorkspaceMenuState {
  active: MenuTab | null;
  tabs: MenuTab[];
  projectList: { id: string; name: string }[];
  currentProjectId?: string;
  projectBusy: boolean;
  busy: boolean;
  queryBusy: boolean;
  ddlExportBusy: boolean;
  activityBusy: boolean;
  selectedSourceId: string | null;
  profileId: string | null;
  hasGridDrafts: boolean;
  transactionPending: boolean;
  readOnly: boolean;
  sourceCount: number;
  connection: boolean;
  running: string | null;
  gridBusy: boolean;
  pageBusy: boolean;
  transaction: TransactionStatus;
  fileBusy: boolean;
  sidebarVisible: boolean;
  sidebar: 'database' | 'history';
  rightPanel: string | null;
  resultsVisible: boolean;
  maximized: boolean;
  theme: 'light' | 'dark';
  canGoBack: boolean;
  canGoForward: boolean;
  hasClosedTabs: boolean;
}

export function workspaceMenus({
  active,
  tabs,
  projectList,
  currentProjectId,
  projectBusy,
  busy,
  queryBusy,
  ddlExportBusy,
  activityBusy,
  selectedSourceId,
  profileId,
  hasGridDrafts,
  transactionPending,
  readOnly,
  sourceCount,
  connection,
  running,
  gridBusy,
  pageBusy,
  transaction,
  fileBusy,
  sidebarVisible,
  sidebar,
  rightPanel,
  resultsVisible,
  maximized,
  theme,
  canGoBack,
  canGoForward,
  hasClosedTabs,
}: WorkspaceMenuState): MenuGroup[] {
  return [
    {
      label: 'File',
      entries: [
        { id: 'file.newProject', label: 'New Project…', disabled: projectBusy },
        { id: 'file.openProject', label: 'Open Project…', disabled: projectBusy },
        {
          id: 'file.openProjectWindow',
          label: 'Open Project in New Window…',
          disabled: projectBusy,
        },
        {
          id: 'recent-projects',
          label: 'Recent Projects',
          children:
            projectList.map((project) => ({
              id: `project:${project.id}`,
              label: project.name,
              checked: project.id === currentProjectId,
              disabled: projectBusy,
            })) ?? [],
        },
        { id: 'file.renameProject', label: 'Rename Project…', disabled: projectBusy },
        {
          id: 'file.removeProject',
          label: 'Remove Project…',
          disabled: projectBusy || projectList.length < 2,
        },
        { id: 'project-separator', label: '', separator: true },
        {
          id: 'new',
          label: 'New',
          children: [
            { id: 'file.newQuery', label: 'Query Console', shortcut: '⌘N' },
            { id: 'file.newSession', label: 'Console with Independent Session' },
            { id: 'file.newSql', label: 'SQL File' },
            { id: 'schema.newTable', label: 'Table' },
            { id: 'schema.newView', label: 'View' },
            { id: 'schema.newSchema', label: 'Schema' },
            { id: 'file.newConnection', label: 'Data Source…', disabled: busy },
          ],
        },
        { id: 'file.importProject', label: 'Import Project…', disabled: projectBusy },
        { id: 'file.exportProject', label: 'Export Project…', disabled: projectBusy },
        {
          id: 'file.backupDatabase',
          label: 'Back Up Database…',
          disabled: ddlExportBusy || !(selectedSourceId ?? profileId),
        },
        {
          id: 'file.restoreDatabase',
          label: 'Restore Database…',
          disabled:
            ddlExportBusy ||
            activityBusy ||
            hasGridDrafts ||
            transactionPending ||
            readOnly ||
            !(selectedSourceId ?? profileId),
        },
        {
          id: 'tools.tableDesigner',
          label: 'Table Designer…',
          disabled: ddlExportBusy || !(selectedSourceId ?? profileId),
        },
        {
          id: 'tools.createTable',
          label: 'Create Table…',
          disabled: ddlExportBusy || !(selectedSourceId ?? profileId),
        },
        {
          id: 'tools.schemaDiagram',
          label: 'Schema Diagram…',
          disabled: ddlExportBusy || !(selectedSourceId ?? profileId),
        },
        {
          id: 'tools.compareSchemas',
          label: 'Compare Schemas…',
          disabled: ddlExportBusy || !sourceCount,
        },
        {
          id: 'tools.serverActivity',
          label: 'Server Activity…',
          disabled: ddlExportBusy || !(selectedSourceId ?? profileId),
        },
        {
          id: 'tools.bulkImport',
          label: 'Bulk Import (COPY)…',
          disabled: ddlExportBusy || readOnly || !(selectedSourceId ?? profileId),
        },
        {
          id: 'file.exportDdl',
          label: 'Export DDL…',
          disabled: ddlExportBusy || !(selectedSourceId ?? profileId),
        },
        { id: 'file.openSql', label: 'Open…', shortcut: '⌘O' },
        {
          id: 'file.saveSql',
          label: 'Save',
          shortcut: '⌘S',
          disabled: !active || !!active.definition || fileBusy,
        },
        {
          id: 'file.saveSqlAs',
          label: 'Save As…',
          shortcut: '⌘⇧S',
          disabled: !active || !!active.definition || fileBusy,
        },
        {
          id: 'file.closeTab',
          label: 'Close Tab',
          shortcut: '⌘W',
          disabled: !active || running === active?.id,
        },
        { id: 'file-separator', label: '', separator: true },
        { id: 'tools.dataSources', label: 'Data Sources…', disabled: busy },
      ],
    },
    {
      label: 'Edit',
      entries: [
        { id: 'app.preferences', label: 'Preferences…', shortcut: '⌘,' },
        { id: 'edit.undo', label: 'Undo', shortcut: '⌘Z', disabled: !active },
        { id: 'edit.redo', label: 'Redo', shortcut: '⌘⇧Z', disabled: !active },
        { id: 'edit.cut', label: 'Cut', shortcut: '⌘X', disabled: !active },
        { id: 'edit.copy', label: 'Copy', shortcut: '⌘C', disabled: !active },
        { id: 'edit.paste', label: 'Paste', shortcut: '⌘V', disabled: !active },
        { id: 'edit.selectAll', label: 'Select All', shortcut: '⌘A', disabled: !active },
        { id: 'edit-separator', label: '', separator: true },
        { id: 'edit.find', label: 'Find…', shortcut: '⌘F', disabled: !active },
        { id: 'edit.replace', label: 'Replace…', shortcut: '⌘⌥F', disabled: !active },
        { id: 'code.format', label: 'Reformat Code', shortcut: '⌘⌥L', disabled: !active },
        {
          id: 'code.toggleComment',
          label: 'Comment with Line Comment',
          shortcut: '⌘/',
          disabled: !active,
        },
        { id: 'code.complete', label: 'Code Completion', shortcut: '⌃Space', disabled: !active },
        {
          id: 'code.completeSmart',
          label: 'Type-Matching Completion',
          shortcut: '⌃⇧Space',
          disabled: !active,
        },
        { id: 'code.completionSettings', label: 'SQL Completion Settings…' },
        {
          id: 'code.documentation',
          label: 'Quick Documentation',
          shortcut: 'F1',
          disabled: !active,
        },
        {
          id: 'code.folding',
          label: 'Folding',
          disabled: !active,
          children: [
            { id: 'code.unfold', label: 'Expand', disabled: !active },
            { id: 'code.fold', label: 'Collapse', disabled: !active },
            { id: 'code.unfoldAll', label: 'Expand All', disabled: !active },
            { id: 'code.foldAll', label: 'Collapse All', disabled: !active },
          ],
        },
      ],
    },
    {
      label: 'View',
      entries: [
        {
          id: 'tool-windows',
          label: 'Tool Windows',
          children: [
            {
              id: 'view.database',
              label: 'Database Explorer',
              checked: sidebarVisible && sidebar === 'database',
            },
            {
              id: 'view.history',
              label: 'Query History',
              checked: sidebarVisible && sidebar === 'history',
            },
            { id: 'view.ai', label: 'AI Chat', checked: rightPanel === 'ai' },
            { id: 'ai.settings', label: 'AI Settings…' },
            { id: 'view.files', label: 'Files', checked: rightPanel === 'files' },
            { id: 'view.structure', label: 'Structure', checked: rightPanel === 'structure' },
          ],
        },
        { id: 'view.toggleExplorer', label: 'Database Tool Window', checked: sidebarVisible },
        { id: 'view.toggleResults', label: 'Services', checked: resultsVisible },
        {
          id: 'view.maximizeEditor',
          label: 'Maximize Editor',
          checked: maximized,
          shortcut: '⌃⇧F12',
        },
        { id: 'view.toggleTheme', label: 'Dark Theme', checked: theme === 'dark' },
        {
          id: 'font-size',
          label: 'Editor Font Size',
          children: [
            { id: 'view.editorZoomIn', label: 'Increase Font Size' },
            { id: 'view.editorZoomOut', label: 'Decrease Font Size' },
            { id: 'view.editorZoomReset', label: 'Reset Font Size' },
          ],
        },
      ],
    },
    {
      label: 'Navigate',
      entries: [
        {
          id: 'navigate.declaration',
          label: 'Go to Declaration',
          shortcut: '⌘B',
          disabled: !active,
        },
        {
          id: 'navigate.selectInDatabase',
          label: 'Select in Database Explorer',
          shortcut: '⌥⇧B',
          disabled: !active,
        },
        { id: 'navigate.findUsages', label: 'Find Usages', shortcut: '⌥F7', disabled: !active },
        { id: 'navigate.back', label: 'Back', shortcut: '⌘[', disabled: !canGoBack },
        { id: 'navigate.forward', label: 'Forward', shortcut: '⌘]', disabled: !canGoForward },
        { id: 'navigate.gotoLine', label: 'Line:Column…', shortcut: '⌘L', disabled: !active },
        { id: 'navigate.findAction', label: 'Find Action…', shortcut: '⌘⇧A' },
        { id: 'navigate.focusEditor', label: 'Jump to Query Console', disabled: !active },
        { id: 'navigate.focusExplorer', label: 'Jump to Database Explorer' },
        { id: 'navigate.nextTab', label: 'Next Editor Tab' },
        { id: 'navigate.previousTab', label: 'Previous Editor Tab' },
      ],
    },
    {
      label: 'Run',
      entries: [
        { id: 'query.assistant', label: 'Build Query with Local AI…', disabled: projectBusy },
        {
          id: 'query.explain',
          label: 'Explain SQL with Local AI…',
          disabled: projectBusy || !active?.sql.trim(),
        },
        {
          id: 'query.modify',
          label: 'Modify SQL with Local AI…',
          disabled: projectBusy || !active?.sql.trim() || !!active.definition,
        },
        {
          id: 'query.fix',
          label: 'Fix SQL Error with Local AI…',
          disabled: projectBusy || !active?.error || !!active.definition,
        },
        {
          id: 'run.statement',
          label: 'Execute',
          shortcut: '⌘↵',
          disabled: queryBusy || !active || !!active.definition,
        },
        {
          id: 'run.all',
          label: 'Execute All',
          shortcut: '⌘⇧↵',
          disabled: queryBusy || !active || !!active.definition,
        },
        {
          id: 'run.explain',
          label: 'Explain Plan',
          disabled: queryBusy || !active || !!active.definition,
        },
        {
          id: 'run.analyze',
          label: 'Analyze Query…',
          disabled: queryBusy || !active || !!active.definition || !selectedSourceId,
        },
        { id: 'run.cancel', label: 'Stop', disabled: !running && !gridBusy && !pageBusy },
        {
          id: 'grid.submit',
          label: 'Submit Grid Changes',
          disabled: !connection || busy || !hasGridDrafts,
        },
        {
          id: 'grid.commit',
          label: 'Submit and Commit',
          disabled:
            !connection ||
            busy ||
            (!hasGridDrafts && !transactionPending) ||
            transaction.state === 'failed',
        },
        {
          id: 'grid.rollback',
          label: 'Roll Back',
          disabled: !connection || busy || (!hasGridDrafts && !transactionPending),
        },
        { id: 'run-separator', label: '', separator: true },
        {
          id: 'tools.refreshSchema',
          label: 'Refresh Database',
          disabled: (!(selectedSourceId ?? profileId) && !connection) || busy,
        },
        { id: 'tools.disconnect', label: 'Deactivate Data Source', disabled: !connection || busy },
      ],
    },
    {
      label: 'Window',
      entries: [
        {
          id: 'editor-tabs',
          label: 'Editor Tabs',
          children: [
            {
              id: 'file.closeTab',
              label: 'Close',
              shortcut: '⌃F4',
              disabled: !active || running === active?.id,
            },
            { id: 'file.closeOtherTabs', label: 'Close Other Tabs', disabled: tabs.length < 2 },
            { id: 'file.closeAllTabs', label: 'Close All Tabs', disabled: !tabs.length },
            {
              id: 'file.closeUnpinnedTabs',
              label: 'Close All but Pinned',
              disabled: !tabs.some((tab) => !tab.pinned),
            },
            {
              id: 'file.closeUnmodifiedTabs',
              label: 'Close Unmodified Tabs',
              disabled: !tabs.some((tab) => tab.sql === tab.savedSql),
            },
            {
              id: 'file.closeTabsLeft',
              label: 'Close Tabs to the Left',
              disabled: tabs[0]?.id === active?.id || !active,
            },
            {
              id: 'file.closeTabsRight',
              label: 'Close Tabs to the Right',
              disabled: tabs.at(-1)?.id === active?.id || !active,
            },
            {
              id: 'file.pinTab',
              label: 'Pin Active Tab',
              checked: !!active?.pinned,
              disabled: !active,
            },
            {
              id: 'file.reopenTab',
              label: 'Reopen Closed Tab',
              shortcut: '⌘⇧T',
              disabled: !hasClosedTabs,
            },
          ],
        },
        { id: 'navigate.nextTab', label: 'Next Tab' },
        { id: 'navigate.previousTab', label: 'Previous Tab' },
        ...tabs.map((tab) => ({
          id: `tab:${tab.id}`,
          label: `${tab.name}.sql`,
          checked: tab.id === active?.id,
        })),
      ],
    },
    {
      label: 'Help',
      entries: [
        { id: 'help.checkUpdates', label: 'Check for Updates…' },
        { id: 'help.shortcuts', label: 'Keyboard Shortcuts' },
        { id: 'help.documentation', label: 'Getting Started' },
        { id: 'help.diagnostics', label: 'Support Diagnostics…' },
        { id: 'help.about', label: 'About Taube' },
      ],
    },
  ];
}
