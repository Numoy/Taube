import { useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';
import { Search, X } from 'lucide-react';
import type { MenuEntry, MenuGroup } from './Menus';

interface Props {
  groups: MenuGroup[];
  dialog: RefObject<HTMLElement | null>;
  onRun(id: string): void;
  onClose(): void;
  onEscape(): void;
}

interface Action {
  id: string;
  label: string;
  path: string;
  disabled: boolean;
  shortcut?: string;
}

function menuActions(groups: MenuGroup[]) {
  const actions = new Map<string, Action>();
  function collect(entries: MenuEntry[], path: string, parentDisabled = false) {
    for (const entry of entries) {
      const disabled = parentDisabled || !!entry.disabled;
      if (entry.children) collect(entry.children, `${path} › ${entry.label}`, disabled);
      else if (!entry.separator && !actions.has(entry.id)) {
        actions.set(entry.id, {
          id: entry.id,
          label: entry.label,
          path,
          disabled,
          shortcut: entry.shortcut,
        });
      }
    }
  }
  for (const group of groups) collect(group.entries, group.label);
  return [...actions.values()];
}

export function FindActionDialog({ groups, dialog, onRun, onClose, onEscape }: Props) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const search = query.toLocaleLowerCase();
  const results = menuActions(groups)
    .filter((action) => `${action.label} ${action.path}`.toLocaleLowerCase().includes(search))
    .slice(0, 80);
  const enabled = results.filter((action) => !action.disabled);
  const selected = enabled[Math.min(index, enabled.length - 1)];

  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [query, selected?.id, dialog]);

  function searchFor(value: string) {
    setQuery(value);
    setIndex(0);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setIndex((current) =>
        enabled.length ? (current + step + enabled.length) % enabled.length : 0,
      );
    } else if (event.key === 'Enter' && selected) {
      event.preventDefault();
      onRun(selected.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
    }
  }

  return (
    <div
      className="modal-backdrop action-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        className="find-action-popup"
        role="dialog"
        aria-modal="true"
        aria-label="Find Action"
      >
        <div className="find-action-heading">
          <Search size={17} />
          <input
            aria-label="Search actions"
            aria-controls="available-actions"
            aria-activedescendant={selected && `action-option-${selected.id}`}
            autoComplete="off"
            spellCheck={false}
            placeholder="Type an action or menu name"
            value={query}
            onChange={(event) => searchFor(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <button className="icon-button" aria-label="Close Find Action" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div
          className="find-action-results"
          id="available-actions"
          role={results.length ? 'listbox' : undefined}
          aria-label={results.length ? 'Available actions' : undefined}
        >
          {results.map((action) => (
            <button
              id={`action-option-${action.id}`}
              key={action.id}
              role="option"
              aria-selected={action.id === selected?.id}
              disabled={action.disabled}
              className={action.id === selected?.id ? 'selected' : ''}
              onClick={() => onRun(action.id)}
            >
              <span>
                <strong>{action.label}</strong>
                <small>{action.path}</small>
              </span>
              {action.shortcut && <kbd>{action.shortcut}</kbd>}
            </button>
          ))}
          {!results.length && (
            <div className="find-action-empty">
              <Search size={22} />
              <strong>No matching actions</strong>
              <p>Try an action like Run, Format, or Data Sources.</p>
              <button
                className="subtle-button"
                onClick={() => {
                  searchFor('');
                  dialog.current?.querySelector('input')?.focus();
                }}
              >
                Clear search
              </button>
            </div>
          )}
        </div>
        <footer className="find-action-footer">
          <span>
            {results.length} action{results.length === 1 ? '' : 's'}
          </span>
          <span>
            <kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Run <kbd>esc</kbd> Close
          </span>
        </footer>
      </section>
    </div>
  );
}
