import { describe, expect, it } from 'vitest';
import {
  editorContextEntries,
  editorTabContextEntries,
} from '../../src/renderer/editor/EditorContextEntries';
import { renameNameError } from '../../src/renderer/editor/ConsoleRename';

describe('editor context menu scope', () => {
  it('preserves selection execution without offering execute all', () => {
    const entries = editorContextEntries({ hasEditor: true, busy: false, hasSelection: true });
    expect(entries.slice(0, 3).map((entry) => entry.id)).toEqual([
      'edit.cut',
      'edit.copy',
      'edit.paste',
    ]);
    expect(entries.find((entry) => entry.id === 'run.statement')?.disabled).toBe(false);
    expect(entries.some((entry) => entry.id === 'run.all')).toBe(false);
    expect(entries.find((entry) => entry.id === 'code.format')?.label).toBe('Reformat Code');
  });
  it('disables execution while retaining editable text during an active query', () => {
    const entries = editorContextEntries({ hasEditor: true, busy: true, hasSelection: false });
    expect(
      entries.filter((entry) => entry.id.startsWith('run.')).every((entry) => entry.disabled),
    ).toBe(true);
    expect(entries.find((entry) => entry.id === 'edit.cut')?.disabled).toBe(false);
  });
});

describe('editor tab context menu target', () => {
  const state = {
    tabIds: ['left', 'target', 'right'],
    targetId: 'target',
    runningId: null,
    targetPath: '/tmp/query.sql',
    fileBusy: false,
    hasClosedTabs: true,
  };
  it('orders close operations before path and file operations', () => {
    const entries = editorTabContextEntries(state);
    expect(entries.slice(0, 6).map((entry) => entry.label)).toEqual([
      'Close',
      'Close Other Tabs',
      'Close All Tabs',
      'Close All but Pinned',
      'Close Tabs to the Left',
      'Close Tabs to the Right',
    ]);
    expect(entries.find((entry) => entry.id === 'tab.copyPath')?.label).toBe('Copy Paths');
    expect(entries.at(-1)?.label).toBe('Reopen Closed Tab');
  });
  it('disables closing the running target and unavailable directional operations', () => {
    const entries = editorTabContextEntries({
      ...state,
      tabIds: ['target'],
      runningId: 'target',
      targetPath: null,
      hasClosedTabs: false,
    });
    for (const id of [
      'tab.close',
      'tab.closeOther',
      'tab.closeLeft',
      'tab.closeRight',
      'tab.copyPath',
      'tab.reopen',
    ])
      expect(entries.find((entry) => entry.id === id)?.disabled).toBe(true);
  });
  it('cannot target an absent tab', () => {
    const entries = editorTabContextEntries({ ...state, targetId: 'missing' });
    for (const id of [
      'tab.close',
      'tab.closeOther',
      'tab.closeLeft',
      'tab.closeRight',
      'tab.copyPath',
      'tab.save',
      'tab.saveAs',
      'tab.rename',
      'tab.duplicate',
    ])
      expect(entries.find((entry) => entry.id === id)?.disabled).toBe(true);
  });
});

describe('console and datasource rename names', () => {
  it('accepts readable Unicode display names', () => {
    expect(renameNameError('BirdSQL – Entwicklung')).toBe('');
    expect(renameNameError('  Query 2  ')).toBe('');
  });
  it('rejects blank, control character and oversized names', () => {
    expect(renameNameError('   ')).toBe('Enter a name.');
    expect(renameNameError('Query\n2')).not.toBe('');
    expect(renameNameError('x'.repeat(121))).not.toBe('');
    expect(renameNameError('Query\u00852')).not.toBe('');
    expect(renameNameError('🐦'.repeat(120))).toBe('');
  });
});
