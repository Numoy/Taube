import type { FormEvent, RefObject } from 'react';
import { Check, FolderOpen, FolderPlus, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { ProjectWorkspace } from '../../shared/types';

export type ProjectDialog = 'new' | 'rename' | 'remove' | 'open' | 'manage' | null;

const DIALOG_TITLES: Record<Exclude<ProjectDialog, null>, string> = {
  new: 'New Project',
  rename: 'Rename Project',
  remove: 'Remove Project',
  open: 'Open Project',
  manage: 'Manage Projects',
};

export function ProjectSwitcherDialog({
  dialog,
  browsing,
  saving,
  locked,
  failed,
  error,
  projectName,
  projects,
  current,
  matching,
  selected,
  selectedId,
  search,
  name,
  nameError,
  separateWindow,
  modalRef,
  nameInputRef,
  setDialog,
  changeSearch,
  setSelectedId,
  setName,
  setSeparateWindow,
  submit,
  perform,
  onSelect,
  onOpenWindow,
}: {
  dialog: Exclude<ProjectDialog, null>;
  browsing: boolean;
  saving: boolean;
  locked: boolean;
  failed: boolean;
  error?: string;
  projectName: string;
  projects: ProjectWorkspace[];
  current?: ProjectWorkspace;
  matching: ProjectWorkspace[];
  selected?: ProjectWorkspace;
  selectedId: string;
  search: string;
  name: string;
  nameError: string;
  separateWindow: boolean;
  modalRef: RefObject<HTMLFormElement | null>;
  nameInputRef: RefObject<HTMLInputElement | null>;
  setDialog(dialog: ProjectDialog): void;
  changeSearch(value: string): void;
  setSelectedId(id: string): void;
  setName(value: string): void;
  setSeparateWindow(value: boolean): void;
  submit(event: FormEvent): Promise<void>;
  perform(operation: () => Promise<boolean>, close?: boolean): Promise<void>;
  onSelect(id: string): Promise<boolean>;
  onOpenWindow(id: string): Promise<boolean>;
}) {
  const title = DIALOG_TITLES[dialog];

  return (
    <div className="modal-backdrop project-backdrop">
      <form
        ref={modalRef}
        className={`project-dialog ${browsing ? 'project-browser-dialog' : 'project-input-dialog'}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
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
          <h2>{title}</h2>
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
                    <p>{selected.id === current?.id ? 'Open in this window' : 'Ready to open'}</p>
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
                      ref={nameInputRef}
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
  );
}
