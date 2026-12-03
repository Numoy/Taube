import { useEffect, useRef, type RefObject } from 'react';
import { listen } from '@tauri-apps/api/event';

function shortcutForKey(event: KeyboardEvent) {
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  if (mod && !event.shiftKey && !event.altKey && key === ',') return 'app.preferences';
  if (mod && event.shiftKey && key === 'a') return 'navigate.findAction';
  if (mod && event.shiftKey && key === 't') return 'file.reopenTab';
  if (mod && event.altKey && (key === 'l' || event.code === 'KeyL')) return 'code.format';
  if (mod && !event.altKey && !event.shiftKey && key === 'l') return 'navigate.gotoLine';
  if (event.altKey && key === 'f7') return 'navigate.findUsages';
  if (mod && !event.altKey && (key === '[' || key === ']'))
    return key === '[' ? 'navigate.back' : 'navigate.forward';
  if (mod && !event.altKey && !event.shiftKey && (key === 'b' || event.code === 'KeyB'))
    return 'navigate.declaration';
  if (event.altKey && event.shiftKey && !mod && (key === 'b' || event.code === 'KeyB'))
    return 'navigate.selectInDatabase';
  if (
    !event.altKey &&
    !event.shiftKey &&
    ((key === 'f1' && !mod) || (event.ctrlKey && !event.metaKey && key === 'j'))
  )
    return 'code.documentation';
  if (mod && !event.altKey && (key === '/' || event.code === 'Slash')) return 'code.toggleComment';
  if (mod && (key === 'f' || event.code === 'KeyF'))
    return event.altKey ? 'edit.replace' : 'edit.find';
  if (event.ctrlKey && !event.metaKey && !event.altKey && (key === ' ' || event.code === 'Space'))
    return event.shiftKey ? 'code.completeSmart' : 'code.complete';
  if (mod && !event.altKey && key === 'n') return 'file.newQuery';
  if (mod && !event.altKey && key === 'o') return 'file.openSql';
  if (mod && !event.altKey && key === 's')
    return event.shiftKey ? 'file.saveSqlAs' : 'file.saveSql';
  if ((mod && !event.altKey && key === 'w') || (event.ctrlKey && key === 'f4'))
    return 'file.closeTab';
  if (mod && event.shiftKey && (event.code === 'BracketRight' || event.code === 'BracketLeft'))
    return event.code === 'BracketRight' ? 'navigate.nextTab' : 'navigate.previousTab';
  if (event.ctrlKey && !event.metaKey && !event.altKey && ['arrowleft', 'arrowright'].includes(key))
    return key === 'arrowleft' ? 'navigate.previousTab' : 'navigate.nextTab';
  if (event.ctrlKey && key === 'tab')
    return event.shiftKey ? 'navigate.previousTab' : 'navigate.nextTab';
  if (event.altKey && !mod && ['arrowleft', 'arrowright'].includes(key))
    return key === 'arrowleft' ? 'navigate.previousTab' : 'navigate.nextTab';
  if (event.ctrlKey && event.shiftKey && key === 'f12') return 'view.maximizeEditor';
  if (mod && key === 'enter')
    return event.altKey ? 'run.explain' : event.shiftKey ? 'run.all' : 'run.statement';
  if (mod && key === '.') return 'run.cancel';
  if (mod && event.shiftKey && key === 'r') return 'tools.refreshSchema';
  if (mod && !event.altKey && key === '1') return 'view.database';
  if (mod && !event.altKey && key === '2') return 'view.history';
  return null;
}

interface ShortcutHandlers {
  command(id: string): void;
  blocked(): boolean;
  onEscape(popup: boolean): void;
  onError(message: string): void;
}

export function useWorkspaceShortcuts(
  workbench: RefObject<HTMLElement | null>,
  handlers: ShortcutHandlers,
) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    let last: { id: string; time: number; source: 'keyboard' | 'native' } | undefined;
    function dispatch(id: string, source: 'keyboard' | 'native') {
      const time = performance.now();
      if (last && last.source !== source && last.id === id && time - last.time < 150) return;
      last = { id, source, time };
      latest.current.command(id);
    }

    function historyKey(event: KeyboardEvent) {
      if (!(event.target instanceof Node) || !workbench.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest('.claude-panel-slot .xterm'))
        return;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey)
      )
        return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && !(event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'y'))
        return;
      event.preventDefault();
      event.stopPropagation();
      dispatch(key === 'y' || event.shiftKey ? 'edit.redo' : 'edit.undo', 'keyboard');
    }

    function keyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('.claude-panel-slot .xterm'))
      )
        return;
      const popup = !!document.querySelector('[role="menu"], [role="dialog"], .shortcut-popover');
      if (event.key === 'Escape') {
        if (!(event.target instanceof Element && event.target.closest('.assistant-chat')))
          latest.current.onEscape(popup);
        return;
      }
      if (popup || latest.current.blocked()) return;
      const id = shortcutForKey(event);
      if (!id) return;
      event.preventDefault();
      dispatch(id, 'keyboard');
    }

    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string>('menu-action', (event) => dispatch(event.payload, 'native'))
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() =>
        latest.current.onError(
          'Application menus could not be connected. Use the workspace menu while reconnecting.',
        ),
      );
    document.addEventListener('keydown', historyKey, true);
    window.addEventListener('keydown', keyDown);
    return () => {
      disposed = true;
      unlisten?.();
      document.removeEventListener('keydown', historyKey, true);
      window.removeEventListener('keydown', keyDown);
    };
  }, [workbench]);
}
