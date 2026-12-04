import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ProjectWindowWarning, ProjectWorkspace, WorkspaceState } from '../../shared/types';
import './projects.css';

type ProjectDialog = 'new' | 'rename' | 'remove' | 'open' | 'manage' | null;

export function ProjectSwitcher({
  workspace,
  disabled,
  open,
  setOpen,
  dialog,
  setDialog,
  onSelect,
  onAdd,
  onRename,
  onRemove,
  onOpenWindow,
  windowMode,
  error,
  onTransfer,
  windowWarning,
  onDismissWindowWarning,
}: {
  onTransfer?(mode: 'import' | 'export'): void;
  workspace: WorkspaceState | null;
  disabled: boolean;
  open: boolean;
  setOpen(open: boolean): void;
  dialog: ProjectDialog;
  setDialog(dialog: ProjectDialog): void;
  onSelect(id: string): Promise<boolean>;
  onAdd(name: string, separateWindow: boolean): Promise<boolean>;
  onOpenWindow(id: string): Promise<boolean>;
  windowMode: boolean;
  onRename(name: string): Promise<boolean>;
  onRemove(): Promise<boolean>;
  error?: string;
  windowWarning: ProjectWindowWarning | null;
  onDismissWindowWarning(): void;
}) {
  const current = workspace?.projects.find((project) => project.id === workspace.activeProjectId);
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [separateWindow, setSeparateWindow] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLFormElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const callbacks = useRef({ setOpen, setDialog });
  callbacks.current = { setOpen, setDialog };
  const activeDialog = useRef(dialog);
  activeDialog.current = dialog;
  const projectName = current?.name ?? 'Opening project…';
  const projects = workspace?.projects ?? [];
  const matching = projects.filter((project) =>
    project.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const browsing = dialog === 'open' || dialog === 'manage';
  const selected = projects.find((project) => project.id === selectedId);
  const savedProject = projects.find((project) => project.id === windowWarning?.projectId);
  const locked = disabled || saving;
  function changeSearch(value: string) {
    setSearch(value);
    const visible = projects.filter((project) =>
      project.name.toLocaleLowerCase().includes(value.toLocaleLowerCase()),
    );
    if (!visible.some((project) => project.id === selectedId)) setSelectedId(visible[0]?.id ?? '');
  }
  function focusTrigger() {
    root.current?.querySelector<HTMLButtonElement>('.project-trigger')?.focus();
  }
  useEffect(() => {
    if (!open) return;
    setSearch('');
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) callbacks.current.setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        callbacks.current.setOpen(false);
        focusTrigger();
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  useEffect(() => {
    if (!dialog) return;
    setName(dialog === 'rename' ? (current?.name ?? '') : '');
    setSeparateWindow(false);
    setFailed(false);
    setSearch('');
    setSelectedId(current?.id ?? '');
    const initialFocus = document.activeElement;
    const initialName = dialog === 'rename' ? (current?.name ?? '') : '';
    const frame = requestAnimationFrame(() => {
      if (
        document.activeElement !== initialFocus &&
        modal.current?.contains(document.activeElement)
      )
        return;
      if (dialog === 'rename' || dialog === 'new') {
        if (nameInput.current?.value !== initialName) return;
        nameInput.current?.focus();
        nameInput.current?.select();
      } else if (dialog === 'open' || dialog === 'manage')
        modal.current?.querySelector<HTMLInputElement>('input')?.focus();
      else modal.current?.querySelector<HTMLButtonElement>('.dialog-actions button')?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      if (!activeDialog.current) focusTrigger();
    };
  }, [dialog, current?.id, current?.name]);
  const nameError = !name.trim()
    ? 'Enter a project name.'
    : name.trim().length > 120 ||
        Array.from(name).some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        )
      ? 'Use up to 120 characters without control characters.'
      : projects.some(
            (project) =>
              project.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase() &&
              (dialog === 'new' || project.id !== current?.id),
          )
        ? 'A project with this name already exists.'
        : '';
  async function perform(operation: () => Promise<boolean>, close = true) {
    if (locked) return;
    setSaving(true);
    setFailed(false);
    try {
      if (await operation()) {
        if (close) setDialog(null);
      } else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked || (!browsing && dialog !== 'remove' && nameError)) return;
    if (browsing) {
      if (selected) await perform(() => onSelect(selected.id));
      return;
    }
    await perform(() =>
      dialog === 'new'
        ? onAdd(name.trim(), separateWindow)
        : dialog === 'rename'
          ? onRename(name.trim())
          : onRemove(),
    );
  }
  function choose(project: ProjectWorkspace) {
    if (locked) return;
    setOpen(false);
    void (windowMode ? onOpenWindow(project.id) : onSelect(project.id));
  }
  function showDialog(next: ProjectDialog) {
    if (!locked) {
      setOpen(false);
      setDialog(next);
    }
  }
  function renderProject(project: ProjectWorkspace) {
    return (
      <div
        className={`project-row ${project.id === current?.id ? 'current' : ''}`}
        key={project.id}
      >
        <button
          role="menuitem"
          disabled={locked}
          onClick={() => choose(project)}
          aria-label={`Open project ${project.name}`}
        >
          <span className="project-list-icon">{project.name.slice(0, 2).toUpperCase()}</span>
          <span>
            <strong>{project.name}</strong>
            <small>
              {project.profiles.length} data source{project.profiles.length === 1 ? '' : 's'} ·{' '}
              {project.tabs.length} SQL file{project.tabs.length === 1 ? '' : 's'}
            </small>
          </span>
          {project.id === current?.id && <Check size={14} />}
        </button>
        <button
          className="project-window-action"
          role="menuitem"
          aria-label={`Open project ${project.name} in new window`}
          title="Open in New Window"
          disabled={locked}
          onClick={() => {
            if (locked) return;
            setOpen(false);
            void onOpenWindow(project.id);
          }}
        >
          <ExternalLink size={14} />
        </button>
      </div>
    );
  }
  return (
    <div className="project-widget" ref={root}>
      <button
        className="project-trigger"
        aria-label="Projects"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Project: ${projectName}`}
        disabled={locked}
        onClick={() => setOpen(!open)}
      >
        <span className="project-monogram">{projectName.slice(0, 2).toUpperCase()}</span>
        <span>{projectName}</span>
        <ChevronDown size={13} />
      </button>
      {windowWarning && savedProject && !open && !dialog && (
        <div className="project-window-warning" role="status" aria-label="Project saved">
          <strong>“{savedProject.name}” was saved.</strong>
          <p>
            Its new window could not open. You can open the saved project here or retry opening its
            window.
          </p>
          <p>{windowWarning.message}</p>
          <div>
            <button
              className="subtle-button"
              disabled={locked}
              onClick={() => void onSelect(savedProject.id)}
            >
              Open saved project
            </button>
            <button
              className="subtle-button"
              disabled={locked}
              onClick={() => void onOpenWindow(savedProject.id)}
            >
              Retry new window
            </button>
            <button
              className="icon-button"
              aria-label="Dismiss project window warning"
              onClick={() => onDismissWindowWarning()}
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}
      {open && (
        <div
          className="project-popup"
          role="menu"
          aria-label="Projects"
          onKeyDown={(event) => {
            if (event.target instanceof HTMLInputElement && event.key === 'Enter') {
              event.preventDefault();
              if (matching[0]) choose(matching[0]);
              return;
            }
            if (
              !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
              (event.target instanceof HTMLInputElement && ['Home', 'End'].includes(event.key))
            )
              return;
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                'button[role=menuitem]:not(:disabled)',
              ),
            );
            if (!buttons.length) return;
            event.preventDefault();
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            ].focus();
          }}
        >
          <label className="project-search">
            <Search size={14} />
            <input
              autoFocus
              aria-label="Find project"
              placeholder="Search projects"
              value={search}
              onChange={(event) => changeSearch(event.target.value)}
            />
          </label>
          <div className="project-popup-actions">
            <button
              role="menuitem"
              disabled={locked || projects.length >= 100}
              onClick={() => showDialog('new')}
            >
              <Plus size={16} />
              New Project…
            </button>
            <button role="menuitem" disabled={locked} onClick={() => showDialog('open')}>
              <FolderOpen size={16} />
              Open…
            </button>
            <button role="menuitem" disabled={locked} onClick={() => showDialog('manage')}>
              <FolderOpen size={16} />
              Manage Projects…
            </button>
          </div>
          {windowMode && <div className="project-window-mode">Open in a new window</div>}
          <div className="project-list">
            {matching.some((project) => project.id === current?.id) && (
              <>
                <div className="project-section-title">Open Projects</div>
                {matching.filter((project) => project.id === current?.id).map(renderProject)}
              </>
            )}
            {matching.some((project) => project.id !== current?.id) && (
              <>
                <div className="project-section-title">Recent Projects</div>
                {matching.filter((project) => project.id !== current?.id).map(renderProject)}
              </>
            )}
            {!matching.length && <div className="project-list-empty">No matching projects</div>}
          </div>
          <div className="menu-separator" />
          {onTransfer && (
            <>
              <button
                role="menuitem"
                disabled={locked}
                onClick={() => {
                  setOpen(false);
                  onTransfer('import');
                }}
              >
                Import Project…
              </button>
              <button
                role="menuitem"
                disabled={locked}
                onClick={() => {
                  setOpen(false);
                  onTransfer('export');
                }}
              >
                Export Project…
              </button>
            </>
          )}
          <button role="menuitem" disabled={locked} onClick={() => showDialog('rename')}>
            <Pencil size={15} />
            Rename Project…
          </button>
          <button
            role="menuitem"
            disabled={locked || projects.length < 2}
            onClick={() => showDialog('remove')}
          >
            <Trash2 size={15} />
            Remove Project…
          </button>
        </div>
      )}
      {dialog && (
        <div className="modal-backdrop project-backdrop">
          <form
            ref={modal}
            className={`project-dialog ${browsing ? 'project-browser-dialog' : 'project-input-dialog'}`}
            role="dialog"
            aria-modal="true"
            aria-label={
              dialog === 'new'
                ? 'New Project'
                : dialog === 'rename'
                  ? 'Rename Project'
                  : dialog === 'remove'
                    ? 'Remove Project'
                    : dialog === 'open'
                      ? 'Open Project'
                      : 'Manage Projects'
            }
            onSubmit={(event) => void submit(event)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (!saving) setDialog(null);
                return;
              }
              if (event.key !== 'Tab') return;
              const fields = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
                ),
              ].filter((field) => field.tabIndex >= 0 && !field.hasAttribute('disabled'));
              if (!fields.length) {
                event.preventDefault();
                return;
              }
              event.preventDefault();
              const index = fields.indexOf(document.activeElement as HTMLElement);
              fields[(index + (event.shiftKey ? -1 : 1) + fields.length) % fields.length].focus();
            }}
          >
            <div className="project-dialog-title">
              <h2>
                {dialog === 'new'
                  ? 'New Project'
                  : dialog === 'rename'
                    ? 'Rename Project'
                    : dialog === 'remove'
                      ? 'Remove Project'
                      : dialog === 'open'
                        ? 'Open Project'
                        : 'Manage Projects'}
              </h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Close project dialog"
                disabled={saving}
                onClick={() => setDialog(null)}
              >
                <X size={15} />
              </button>
            </div>
            {browsing ? (
              <>
                <p className="project-browser-description">
                  Keep related connections and SQL files in one workspace.
                </p>
                <label className="project-browser-search">
                  <Search size={15} />
                  <input
                    autoFocus
                    aria-label="Find project"
                    placeholder="Search projects"
                    value={search}
                    disabled={saving}
                    onChange={(event) => changeSearch(event.target.value)}
                  />
                </label>
                <div className="project-browser-content">
                  <div
                    className="project-browser-list"
                    role="listbox"
                    aria-label="Projects"
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && selected) {
                        event.preventDefault();
                        event.stopPropagation();
                        void perform(() => onSelect(selected.id));
                        return;
                      }
                      const index = matching.findIndex((project) => project.id === selectedId);
                      const next =
                        event.key === 'ArrowDown'
                          ? Math.min(index + 1, matching.length - 1)
                          : event.key === 'ArrowUp'
                            ? Math.max(index - 1, 0)
                            : event.key === 'Home'
                              ? 0
                              : event.key === 'End'
                                ? matching.length - 1
                                : null;
                      if (next !== null && matching[next]) {
                        event.preventDefault();
                        setSelectedId(matching[next].id);
                        event.currentTarget
                          .querySelector<HTMLElement>(
                            `[data-project-id="${CSS.escape(matching[next].id)}"]`,
                          )
                          ?.focus();
                      }
                    }}
                  >
                    {matching.map((project) => (
                      <button
                        type="button"
                        role="option"
                        aria-selected={project.id === selectedId}
                        tabIndex={project.id === selectedId ? 0 : -1}
                        data-project-id={project.id}
                        key={project.id}
                        disabled={saving}
                        onClick={() => setSelectedId(project.id)}
                        onDoubleClick={() => {
                          void perform(() => onSelect(project.id));
                        }}
                      >
                        <span className="project-list-icon">
                          {project.name.slice(0, 2).toUpperCase()}
                        </span>
                        <span>
                          <strong>{project.name}</strong>
                          <small>
                            {project.id === current?.id
                              ? 'Current project'
                              : `${project.profiles.length} data source${project.profiles.length === 1 ? '' : 's'} · ${project.tabs.length} SQL file${project.tabs.length === 1 ? '' : 's'}`}
                          </small>
                        </span>
                        {project.id === current?.id && <Check size={14} />}
                      </button>
                    ))}
                    {!matching.length && <p className="project-list-empty">No matching projects</p>}
                  </div>
                  <aside className="project-preview" aria-label="Selected project details">
                    {selected ? (
                      <>
                        <FolderOpen size={28} aria-hidden="true" />
                        <h3>{selected.name}</h3>
                        <p>
                          {selected.id === current?.id ? 'Open in this window' : 'Ready to open'}
                        </p>
                        <dl>
                          <div>
                            <dt>Data sources</dt>
                            <dd>{selected.profiles.length}</dd>
                          </div>
                          <div>
                            <dt>SQL files</dt>
                            <dd>{selected.tabs.length}</dd>
                          </div>
                        </dl>
                        <p className="project-preview-note">
                          Open here to switch workspaces, or keep both projects open in separate
                          windows.
                        </p>
                      </>
                    ) : (
                      <p>Select a project to see its details.</p>
                    )}
                  </aside>
                </div>
                {dialog === 'manage' && (
                  <div className="project-management-actions">
                    <button
                      type="button"
                      className="subtle-button"
                      disabled={locked || projects.length >= 100}
                      onClick={() => setDialog('new')}
                    >
                      <Plus size={14} />
                      New Project…
                    </button>
                    <button
                      type="button"
                      className="subtle-button"
                      disabled={locked || selected?.id !== current?.id}
                      onClick={() => setDialog('rename')}
                    >
                      <Pencil size={14} />
                      Rename…
                    </button>
                    <button
                      type="button"
                      className="subtle-button"
                      disabled={locked || selected?.id !== current?.id || projects.length < 2}
                      onClick={() => setDialog('remove')}
                    >
                      <Trash2 size={14} />
                      Remove…
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="project-input-content">
                <span
                  className={`project-dialog-symbol ${dialog === 'remove' ? 'destructive' : ''}`}
                  aria-hidden="true"
                >
                  {dialog === 'new' ? (
                    <FolderPlus size={22} />
                  ) : dialog === 'remove' ? (
                    <Trash2 size={22} />
                  ) : (
                    <Pencil size={22} />
                  )}
                </span>
                <div>
                  {dialog === 'remove' ? (
                    <>
                      <p className="project-remove-name">Remove “{projectName}”?</p>
                      <p>
                        This removes the project’s connection settings, query history, and saved SQL
                        drafts. SQL files on disk remain available.
                      </p>
                    </>
                  ) : (
                    <>
                      <label className="project-name-label">
                        Enter new project name:
                        <input
                          ref={nameInput}
                          autoFocus
                          aria-label="Project name"
                          size={30}
                          maxLength={120}
                          value={name}
                          disabled={saving}
                          aria-invalid={!!name && !!nameError}
                          onChange={(event) => setName(event.target.value)}
                        />
                      </label>
                      {name && nameError && (
                        <p className="project-name-error" role="alert">
                          {nameError}
                        </p>
                      )}
                      {dialog === 'new' && (
                        <label className="project-window-choice">
                          <input
                            type="checkbox"
                            checked={separateWindow}
                            disabled={saving}
                            onChange={(event) => setSeparateWindow(event.target.checked)}
                          />
                          Open in a new window
                        </label>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
            {failed && (
              <p className="project-operation-error" role="alert">
                {error || 'The project operation could not be completed. Try again.'}
              </p>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="subtle-button"
                disabled={saving}
                onClick={() => setDialog(null)}
              >
                Cancel
              </button>
              {browsing ? (
                <>
                  <button
                    type="submit"
                    className="subtle-button"
                    disabled={locked || !selected || !matching.includes(selected)}
                  >
                    This Window
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={locked || !selected || !matching.includes(selected)}
                    onClick={() => {
                      if (selected) void perform(() => onOpenWindow(selected.id));
                    }}
                  >
                    New Window
                  </button>
                </>
              ) : (
                <button
                  type="submit"
                  className="primary-button"
                  disabled={locked || (dialog !== 'remove' && !!nameError)}
                >
                  {saving
                    ? 'Saving…'
                    : dialog === 'new'
                      ? 'Create Project'
                      : dialog === 'rename'
                        ? 'Rename'
                        : 'Remove Project'}
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
