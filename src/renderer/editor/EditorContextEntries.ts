import type { MenuEntry } from '../components/Menus';

export interface EditorContextState {
  hasEditor: boolean;
  busy: boolean;
  hasSelection: boolean;
  readOnly?: boolean;
}

export function editorContextEntries({
  hasEditor,
  busy,
  hasSelection,
  readOnly = false,
}: EditorContextState): MenuEntry[] {
  return [
    { id: 'edit.cut', label: 'Cut', shortcut: '⌘X', disabled: !hasEditor || readOnly },
    { id: 'edit.copy', label: 'Copy', shortcut: '⌘C', disabled: !hasEditor },
    { id: 'edit.paste', label: 'Paste', shortcut: '⌘V', disabled: !hasEditor || readOnly },
    { id: 'edit.selectAll', label: 'Select All', shortcut: '⌘A', disabled: !hasEditor },
    { id: 'editor-search-separator', label: '', separator: true },
    { id: 'edit.find', label: 'Find…', shortcut: '⌘F', disabled: !hasEditor },
    { id: 'edit.replace', label: 'Replace…', shortcut: '⌘⌥F', disabled: !hasEditor || readOnly },
    { id: 'editor-navigation-separator', label: '', separator: true },
    {
      id: 'editor.goTo',
      label: 'Go To',
      disabled: !hasEditor,
      children: [
        {
          id: 'navigate.declaration',
          label: 'Declaration',
          shortcut: '⌘B',
          keybinding: 'meta+b control+b',
          disabled: !hasEditor,
        },
        {
          id: 'navigate.selectInDatabase',
          label: 'Select in Database Explorer',
          shortcut: '⌥⇧B',
          keybinding: 'alt+shift+b',
          disabled: !hasEditor,
        },
      ],
    },
    {
      id: 'navigate.findUsages',
      label: 'Find Usages',
      shortcut: '⌥F7',
      keybinding: 'alt+f7',
      disabled: !hasEditor,
    },
    {
      id: 'code.documentation',
      label: 'Quick Documentation',
      shortcut: 'F1',
      keybinding: 'f1 control+j',
      disabled: !hasEditor,
    },
    { id: 'editor-execution-separator', label: '', separator: true },
    {
      id: 'run.statement',
      label: 'Execute',
      shortcut: '⌘↵',
      disabled: busy || !hasEditor || readOnly,
    },
    { id: 'run.explain', label: 'Explain Plan', disabled: busy || !hasEditor || readOnly },
    ...(!hasSelection
      ? [{ id: 'run.all', label: 'Execute All', disabled: busy || !hasEditor || readOnly }]
      : []),
    { id: 'editor-code-separator', label: '', separator: true },
    {
      id: 'code.format',
      label: 'Reformat Code',
      shortcut: '⌘⌥L',
      disabled: !hasEditor || readOnly,
    },
    {
      id: 'code.toggleComment',
      label: 'Comment with Line Comment',
      shortcut: '⌘/',
      disabled: !hasEditor || readOnly,
    },
    {
      id: 'code.complete',
      label: 'Code Completion',
      shortcut: '⌃Space',
      disabled: !hasEditor || readOnly,
    },
    {
      id: 'code.completeSmart',
      label: 'Type-Matching Completion',
      shortcut: '⌃⇧Space',
      disabled: !hasEditor || readOnly,
    },
    {
      id: 'code.folding',
      label: 'Folding',
      disabled: !hasEditor,
      children: [
        { id: 'code.unfold', label: 'Expand', disabled: !hasEditor },
        { id: 'code.fold', label: 'Collapse', disabled: !hasEditor },
        { id: 'code.unfoldAll', label: 'Expand All', disabled: !hasEditor },
        { id: 'code.foldAll', label: 'Collapse All', disabled: !hasEditor },
      ],
    },
  ];
}

export interface EditorTabContextState {
  tabIds: string[];
  targetId: string;
  runningId: string | null;
  targetPath: string | null;
  fileBusy: boolean;
  hasClosedTabs: boolean;
  pinnedTabIds?: string[];
}

export function editorTabContextEntries({
  tabIds,
  targetId,
  runningId,
  targetPath,
  fileBusy,
  hasClosedTabs,
  pinnedTabIds = [],
}: EditorTabContextState): MenuEntry[] {
  const index = tabIds.indexOf(targetId);
  const absent = index < 0;
  return [
    { id: 'tab.close', label: 'Close', shortcut: '⌘W', disabled: absent || runningId === targetId },
    { id: 'tab.closeOther', label: 'Close Other Tabs', disabled: absent || tabIds.length < 2 },
    { id: 'tab.closeAll', label: 'Close All Tabs', disabled: !tabIds.length },
    {
      id: 'tab.closeUnpinned',
      label: 'Close All but Pinned',
      disabled: !tabIds.some((id) => !pinnedTabIds.includes(id)),
    },
    { id: 'tab.closeLeft', label: 'Close Tabs to the Left', disabled: index <= 0 },
    {
      id: 'tab.closeRight',
      label: 'Close Tabs to the Right',
      disabled: absent || index === tabIds.length - 1,
    },
    { id: 'tab-path-separator', label: '', separator: true },
    { id: 'tab.copyPath', label: 'Copy Paths', disabled: absent || !targetPath },
    { id: 'tab-file-separator', label: '', separator: true },
    { id: 'tab.save', label: 'Save', shortcut: '⌘S', disabled: absent || fileBusy },
    { id: 'tab.saveAs', label: 'Save As…', disabled: absent || fileBusy },
    { id: 'tab.rename', label: 'Rename…', disabled: absent || fileBusy },
    { id: 'tab.duplicate', label: 'Duplicate Console', disabled: absent },
    { id: 'tab.independent', label: 'Duplicate with Independent Session', disabled: absent },
    { id: 'tab-reopen-separator', label: '', separator: true },
    {
      id: 'tab.pin',
      label: 'Pin Active Tab',
      checked: pinnedTabIds.includes(targetId),
      disabled: absent,
    },
    { id: 'tab.reopen', label: 'Reopen Closed Tab', shortcut: '⌘⇧T', disabled: !hasClosedTabs },
  ];
}
