import { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, FileCode2, Play, X } from 'lucide-react';
import type { SqlExecution, SqlExecutionOptions } from './sqlStatements';
import './execution-chooser.css';

interface Props {
  options: SqlExecutionOptions;
  onExecute(execution: SqlExecution): void;
  onPreview(execution: SqlExecution | null): void;
  onClose(): void;
}

export default function ExecutionChooser({ options, onExecute, onPreview, onClose }: Props) {
  const [selected, setSelected] = useState(() =>
    options.selection
      ? 0
      : Math.max(
          0,
          (options.candidates.length > 1 ? options.candidates : options.statements).findIndex(
            (execution) =>
              execution.offset === options.current.offset && execution.sql === options.current.sql,
          ),
        ),
  );
  const [search, setSearch] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const callbacks = useRef({ onPreview, onClose, onExecute });
  callbacks.current = { onPreview, onClose, onExecute };
  const choices = useMemo(() => {
    const items: {
      label: string;
      execution: SqlExecution;
      kind: 'statement' | 'script' | 'selection';
    }[] = [];
    if (options.selection)
      items.push({ label: 'Selected text', execution: options.selection, kind: 'selection' });
    const statements = options.candidates.length > 1 ? options.candidates : options.statements;
    for (const [index, execution] of statements.entries()) {
      if (
        items.some(
          (item) =>
            item.execution.offset === execution.offset && item.execution.sql === execution.sql,
        )
      )
        continue;
      const script = execution.offset === 0 && execution.sql === options.script.sql;
      const statement = options.statements.some(
        (value) => value.offset === execution.offset && value.sql === execution.sql,
      );
      items.push({
        label: script
          ? 'All statements'
          : options.candidates.length > 1
            ? statement
              ? 'Enclosing statement'
              : 'Subquery'
            : `Statement ${index + 1}`,
        execution,
        kind: script ? 'script' : 'statement',
      });
    }
    if (
      options.script.sql.trim() &&
      !items.some(
        (item) => item.execution.offset === 0 && item.execution.sql === options.script.sql,
      )
    )
      items.push({ label: 'All statements', execution: options.script, kind: 'script' });
    return items;
  }, [options]);
  const filtered = choices.filter((item) =>
    `${item.label} ${item.execution.sql}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const selectedChoice = filtered[Math.min(selected, filtered.length - 1)];

  useEffect(() => {
    const restore = restoreFocus.current;
    return () => {
      callbacks.current.onPreview(null);
      restore?.focus();
    };
  }, []);
  useEffect(() => {
    callbacks.current.onPreview(selectedChoice?.execution ?? null);
  }, [selectedChoice]);

  function close() {
    callbacks.current.onPreview(null);
    callbacks.current.onClose();
  }
  function execute(execution: SqlExecution) {
    callbacks.current.onPreview(null);
    callbacks.current.onExecute(execution);
  }

  return (
    <div
      className="execution-chooser-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="execution-chooser"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="execution-chooser-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next = filtered.length
              ? (selected + (event.key === 'ArrowDown' ? 1 : -1) + filtered.length) %
                filtered.length
              : 0;
            setSelected(next);
            if (
              event.target instanceof HTMLButtonElement &&
              event.target.getAttribute('role') === 'option'
            )
              event.currentTarget
                .querySelectorAll<HTMLButtonElement>('[role=option]')
                .item(next)
                ?.focus();
          } else if (
            event.key === 'Enter' &&
            selectedChoice &&
            !(event.target instanceof HTMLButtonElement)
          ) {
            event.preventDefault();
            event.stopPropagation();
            execute(selectedChoice.execution);
          } else if (event.key === 'Tab') {
            const controls = [
              ...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input') ??
                []),
            ];
            const first = controls[0],
              last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header>
          <strong id="execution-chooser-title">Statements</strong>
          <button className="icon-button" aria-label="Close statement chooser" onClick={close}>
            <X size={14} />
          </button>
        </header>
        <input
          autoFocus
          aria-label="Find statement to execute"
          role="combobox"
          aria-expanded="true"
          aria-controls="execution-choice-list"
          aria-activedescendant={
            selectedChoice
              ? `execution-choice-${Math.min(selected, filtered.length - 1)}`
              : undefined
          }
          placeholder="Choose what to execute…"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setSelected(0);
          }}
        />
        <div
          className="execution-choice-list"
          id="execution-choice-list"
          role="listbox"
          aria-label="SQL statements"
        >
          {filtered.map((choice, index) => (
            <button
              key={`${choice.execution.offset}:${choice.kind}:${index}`}
              id={`execution-choice-${index}`}
              role="option"
              aria-selected={selectedChoice === choice}
              className={selectedChoice === choice ? 'selected' : ''}
              onFocus={() => setSelected(index)}
              onMouseMove={() => setSelected(index)}
              onClick={() => execute(choice.execution)}
            >
              {choice.kind === 'script' ? <FileCode2 size={15} /> : <Code2 size={15} />}
              <span>
                <small>{choice.label}</small>
                <code>{choice.execution.sql.trim().replace(/\s+/g, ' ').slice(0, 240)}</code>
              </span>
              <Play size={11} />
            </button>
          ))}
          {!filtered.length && <p>No matching statements.</p>}
        </div>
        <footer>
          <span>
            <kbd>↑ ↓</kbd> Select <kbd>↵</kbd> Execute <kbd>Esc</kbd> Cancel
          </span>
          <button
            className="primary-button"
            disabled={!selectedChoice}
            onClick={() => {
              if (selectedChoice) execute(selectedChoice.execution);
            }}
          >
            Execute
          </button>
        </footer>
      </div>
    </div>
  );
}
