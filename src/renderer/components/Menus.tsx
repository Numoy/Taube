import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight, MoreHorizontal } from 'lucide-react';
import './menus.css';

export interface MenuEntry {
  id: string;
  label: string;
  shortcut?: string;
  keybinding?: string;
  icon?: ReactNode;
  disabled?: boolean;
  checked?: boolean;
  children?: MenuEntry[];
  separator?: boolean;
}
export interface MenuGroup {
  label: string;
  entries: MenuEntry[];
}

function menuButtons(popup: Element | null | undefined) {
  return Array.from(
    popup?.querySelectorAll<HTMLButtonElement>(
      ':scope > .menu-entry-wrap > button:not(:disabled)',
    ) ?? [],
  );
}
function focusMenu(popup: Element | null | undefined, last = false) {
  const buttons = menuButtons(popup);
  (last ? buttons.at(-1) : buttons[0])?.focus();
}
function menuShortcut(
  event: React.KeyboardEvent,
  entries: MenuEntry[],
  onAction: (id: string) => void,
  onClose: () => void,
): boolean {
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    (event.key === 'Enter' || event.key === ' ')
  )
    return false;
  for (const entry of entries) {
    if (entry.disabled || entry.separator) continue;
    if (entry.children && menuShortcut(event, entry.children, onAction, onClose)) return true;
    if (!entry.keybinding) continue;
    for (const binding of entry.keybinding.toLowerCase().split(/\s+/)) {
      const parts = binding.split('+');
      const key = parts.at(-1);
      const modifiers = parts.slice(0, -1);
      if (
        event.metaKey !== modifiers.includes('meta') ||
        event.ctrlKey !== modifiers.includes('control') ||
        event.altKey !== modifiers.includes('alt') ||
        event.shiftKey !== modifiers.includes('shift')
      )
        continue;
      const code = event.code.toLowerCase().replace(/^key|^digit/, '');
      if (key !== event.key.toLowerCase() && key !== code) continue;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      onAction(entry.id);
      return true;
    }
  }
  return false;
}
function navigateMenu(event: React.KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = menuButtons((event.target as HTMLElement).closest('[role="menu"]'));
  if (!buttons.length) return;
  event.preventDefault();
  event.stopPropagation();
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  ].focus();
}
export function MenuItems({
  entries,
  onAction,
  onClose,
}: {
  entries: MenuEntry[];
  onAction(id: string): void;
  onClose(): void;
}) {
  const [submenu, setSubmenu] = useState<string | null>(null);
  const [submenuLeft, setSubmenuLeft] = useState(false);
  function openSubmenu(entry: MenuEntry, element: HTMLElement, focus = false) {
    if (entry.disabled) {
      setSubmenu(null);
      return;
    }
    setSubmenuLeft(element.getBoundingClientRect().right + 280 > window.innerWidth);
    setSubmenu(entry.children ? entry.id : null);
    if (focus) requestAnimationFrame(() => focusMenu(element.querySelector('[role="menu"]')));
  }
  return (
    <>
      {entries.map((entry) =>
        entry.separator ? (
          <div className="menu-separator" role="separator" key={entry.id} />
        ) : (
          <div
            className="menu-entry-wrap"
            key={entry.id}
            onMouseEnter={(event) => openSubmenu(entry, event.currentTarget)}
          >
            <button
              aria-label={entry.label}
              aria-keyshortcuts={entry.keybinding}
              role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={entry.checked}
              aria-haspopup={entry.children ? 'menu' : undefined}
              aria-expanded={entry.children ? submenu === entry.id : undefined}
              disabled={entry.disabled}
              tabIndex={-1}
              onClick={(event) => {
                if (entry.children) openSubmenu(entry, event.currentTarget.parentElement!, true);
                else {
                  onClose();
                  onAction(entry.id);
                }
              }}
              onKeyDown={(event) => {
                if (entry.children && event.key === 'ArrowRight') {
                  event.preventDefault();
                  event.stopPropagation();
                  openSubmenu(entry, event.currentTarget.parentElement!, true);
                }
              }}
            >
              <span className="menu-check">{entry.checked ? <Check size={12} /> : entry.icon}</span>
              <span>{entry.label}</span>
              {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
              {entry.children && <ChevronRight size={12} />}
            </button>
            {entry.children && submenu === entry.id && (
              <div
                className="menu-popup submenu-popup"
                style={submenuLeft ? { left: 'auto', right: '100%' } : undefined}
                role="menu"
                aria-label={entry.label}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft' || event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setSubmenu(null);
                    event.currentTarget.parentElement
                      ?.querySelector<HTMLButtonElement>(':scope > button')
                      ?.focus();
                  } else navigateMenu(event);
                }}
              >
                <MenuItems entries={entry.children} onAction={onAction} onClose={onClose} />
              </div>
            )}
          </div>
        ),
      )}
    </>
  );
}
export function MenuBar({ groups, onAction }: { groups: MenuGroup[]; onAction(id: string): void }) {
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  function close(restore = false) {
    if (restore)
      root.current
        ?.querySelector<HTMLButtonElement>('.menu-group > button[aria-expanded="true"]')
        ?.focus();
    setOpen(null);
  }
  function openGroup(label: string, last = false) {
    setOpen(label);
    requestAnimationFrame(() =>
      focusMenu(root.current?.querySelector(`.menu-popup[aria-label="${label} menu"]`), last),
    );
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <div
      className="application-menu"
      role="menubar"
      aria-label="Application menu"
      ref={root}
      onKeyDown={(event) => {
        if (
          open &&
          menuShortcut(
            event,
            groups.flatMap((group) => group.entries),
            onAction,
            () => close(),
          )
        )
          return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(true);
          return;
        }
        if (
          ['ArrowLeft', 'ArrowRight'].includes(event.key) &&
          !(event.target as HTMLElement).closest('.submenu-popup')
        ) {
          const label = (event.target as HTMLElement)
            .closest('.menu-group')
            ?.querySelector(':scope > button')?.textContent;
          const index = groups.findIndex((group) => group.label === label);
          const group =
            groups[(index + (event.key === 'ArrowRight' ? 1 : -1) + groups.length) % groups.length];
          event.preventDefault();
          if (open) openGroup(group.label);
          else
            root.current
              ?.querySelectorAll<HTMLButtonElement>('.menu-group > button')
              .item(groups.indexOf(group))
              ?.focus();
          return;
        }
        navigateMenu(event);
      }}
    >
      {groups.map((group) => (
        <div className="menu-group" key={group.label}>
          <button
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === group.label}
            onClick={() => setOpen(open === group.label ? null : group.label)}
            onMouseEnter={() => {
              if (open) setOpen(group.label);
            }}
            onKeyDown={(event) => {
              if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                openGroup(group.label, event.key === 'ArrowUp');
              }
            }}
          >
            {group.label}
          </button>
          {open === group.label && (
            <div className="menu-popup" role="menu" aria-label={`${group.label} menu`}>
              <MenuItems entries={group.entries} onAction={onAction} onClose={() => close()} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
export function ActionMenu({
  label,
  entries,
  onAction,
  icon,
  disabled = false,
}: {
  label: string;
  entries: MenuEntry[];
  onAction(id: string): void;
  icon?: ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const openingFocus = useRef<'first' | 'last' | null>(null);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useLayoutEffect(() => {
    if (open && openingFocus.current)
      focusMenu(root.current?.querySelector('[role="menu"]'), openingFocus.current === 'last');
    openingFocus.current = null;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <div
      className="action-menu"
      ref={root}
      onKeyDown={(event) => {
        if (open && menuShortcut(event, entries, onAction, () => setOpen(false))) return;
        if (open && (event.key === 'Escape' || event.key === 'Tab')) {
          if (event.key === 'Escape') event.preventDefault();
          event.stopPropagation();
          root.current?.querySelector<HTMLButtonElement>(':scope > button')?.focus();
          setOpen(false);
        } else navigateMenu(event);
      }}
    >
      <button
        className="icon-button"
        aria-label={label}
        title={label}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (
            !['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key) ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const last = event.key === 'ArrowUp';
          if (open) focusMenu(root.current?.querySelector('[role="menu"]'), last);
          else {
            openingFocus.current = last ? 'last' : 'first';
            setOpen(true);
          }
        }}
      >
        {icon ?? <MoreHorizontal size={16} />}
      </button>
      {open && (
        <div className="menu-popup" role="menu" aria-label={label}>
          <MenuItems entries={entries} onAction={onAction} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
export function ContextMenu({
  x,
  y,
  label,
  entries,
  onAction,
  onClose,
}: {
  x: number;
  y: number;
  label: string;
  entries: MenuEntry[];
  onAction(id: string): void;
  onClose(): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const close = useRef(onClose);
  close.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y });
  const [scroll, setScroll] = useState(false);
  useLayoutEffect(() => {
    const rect = root.current?.getBoundingClientRect();
    if (rect) {
      setScroll((root.current?.scrollHeight ?? 0) > window.innerHeight - 10);
      setPosition({
        left: Math.max(5, Math.min(x, window.innerWidth - rect.width - 5)),
        top: Math.max(5, Math.min(y, window.innerHeight - rect.height - 5)),
      });
    }
  }, [x, y]);
  useEffect(() => {
    focusMenu(root.current);
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close.current();
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, []);
  const act = (id: string) => {
    if (returnFocus.current?.isConnected) returnFocus.current.focus();
    onAction(id);
  };
  return (
    <div
      className="menu-popup context-popup"
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (menuShortcut(event, entries, act, onClose)) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (returnFocus.current?.isConnected) returnFocus.current.focus();
          onClose();
        } else navigateMenu(event);
      }}
      ref={root}
      style={{
        ...position,
        maxHeight: 'calc(100vh - 10px)',
        overflowY: scroll ? 'auto' : undefined,
      }}
    >
      <MenuItems entries={entries} onAction={act} onClose={onClose} />
    </div>
  );
}
