import { useState } from 'react';
import { X } from 'lucide-react';
import type { PortableProject, ProjectSqlFile, ProjectWorkspace } from '../../shared/types';
import { api } from '../api';
import { availableProjectName, importedProject, portableProject } from './portableProjects';
import { normalizePreferences, type Preferences } from '../components/preferences';
import { useDialogFocus } from '../components/useDialogFocus';
import './project-transfer.css';

export function ProjectTransferDialog({
  mode,
  project,
  projects,
  preferences,
  onPreferences,
  onImport,
  onClose,
}: {
  mode: 'import' | 'export';
  project: ProjectWorkspace;
  projects: ProjectWorkspace[];
  preferences: Preferences;
  onPreferences(value: Preferences): void;
  onImport(value: ProjectWorkspace, separateWindow: boolean): Promise<boolean>;
  onClose(): void;
}) {
  const dialog = useDialogFocus<HTMLElement>(true);
  const [packageValue, setPackageValue] = useState<PortableProject | null>(null);
  const [name, setName] = useState('');
  const [files, setFiles] = useState<ProjectSqlFile[] | null>(null);
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [includeFiles, setIncludeFiles] = useState(false);
  const [includePreferences, setIncludePreferences] = useState(mode === 'export');
  const [separateWindow, setSeparateWindow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nameError = !name.trim()
    ? 'Enter a project name.'
    : name.trim().length > 120 ||
        Array.from(name).some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        )
      ? 'Use up to 120 characters without control characters.'
      : projects.some((item) => item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())
        ? 'A project with this name exists. Choose another name; existing projects are preserved.'
        : '';
  async function load() {
    setBusy(true);
    setError('');
    try {
      const result = await api.importProjectPackage();
      if (!result.ok) setError(result.error.message);
      else if (result.value) {
        setPackageValue(result.value);
        setName(availableProjectName(result.value.project.name, projects));
      }
    } finally {
      setBusy(false);
    }
  }
  async function includeAttachedFiles(checked: boolean) {
    setIncludeFiles(checked);
    setError('');
    if (!checked || files) return;
    setBusy(true);
    try {
      const result = await api.projectSqlFiles(
        project.tabs.flatMap((tab) => (tab.path ? [tab.path] : [])),
      );
      if (!result.ok) {
        setError(result.error.message);
        setIncludeFiles(false);
      } else if (
        result.value.projectId !== project.id ||
        result.value.truncated ||
        result.value.warnings.length
      ) {
        setError(
          'Some SQL files could not be read completely. Export the open documents or resolve the project-folder warnings first.',
        );
        setIncludeFiles(false);
      } else {
        setFiles(result.value.files);
        setAliases(result.value.aliases);
      }
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'export') {
        const value = portableProject(
          project,
          includePreferences ? { ...preferences } : {},
          includeFiles ? (files ?? []) : [],
          aliases,
        );
        const result = await api.exportProjectPackage(value);
        if (!result.ok) setError(result.error.message);
        else if (result.value) onClose();
      } else if (packageValue && !nameError) {
        if (await onImport(importedProject(packageValue, name), separateWindow)) {
          if (includePreferences)
            onPreferences(normalizePreferences(packageValue.preferences, preferences));
          onClose();
        } else
          setError(
            'The project could not be imported. Finish pending work in this window and try again.',
          );
      }
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'The project transfer could not finish.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <section
        className="confirm-dialog project-transfer-dialog"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'export' ? 'Export project' : 'Import project'}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            if (!busy) onClose();
          }
        }}
      >
        <header>
          <div>
            <h2>{mode === 'export' ? 'Export project' : 'Import project'}</h2>
            <p>Move connections, SQL documents and settings between Macs.</p>
          </div>
          <button
            className="icon-button"
            aria-label="Close project transfer"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="project-transfer-content">
          {mode === 'export' ? (
            <>
              <div className="project-transfer-summary">
                <h3>{project.name}</h3>
                <p>
                  {project.profiles.length} connections and {project.tabs.length} open SQL documents
                </p>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={includeFiles}
                  onChange={(event) => void includeAttachedFiles(event.target.checked)}
                />
                Include SQL files from attached project folders
              </label>
              {includeFiles && files && (
                <p>{files.length} folder files found. Unsaved open documents take precedence.</p>
              )}
            </>
          ) : (
            <>
              <button className="subtle-button" disabled={busy} onClick={() => void load()}>
                {packageValue ? 'Choose another project…' : 'Choose project file…'}
              </button>
              {packageValue && (
                <>
                  <label className="assistant-field">
                    Project name
                    <input
                      aria-label="Imported project name"
                      value={name}
                      maxLength={120}
                      disabled={busy}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                  {nameError && <p role="alert">{nameError}</p>}
                  <p>
                    {packageValue.project.profiles.length} connections and{' '}
                    {packageValue.project.tabs.length} SQL documents will be added as a new project.
                  </p>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={separateWindow}
                      onChange={(event) => setSeparateWindow(event.target.checked)}
                    />
                    Open in a new window
                  </label>
                </>
              )}
            </>
          )}
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={busy || (mode === 'import' && !packageValue)}
              checked={includePreferences}
              onChange={(event) => setIncludePreferences(event.target.checked)}
            />
            {mode === 'export'
              ? 'Include application preferences'
              : 'Apply included application preferences on this Mac'}
          </label>
          <div className="project-transfer-note">
            <strong>Credentials stay separate</strong>
            <p>
              Passwords, Keychain items, query history, result data and pending row edits are
              excluded. Password-manager references are retained. Review local SSH key and
              certificate paths after importing.
            </p>
            <p>
              SQL document text is included and may contain private information. Review it before
              sharing. Imported documents open as drafts; no SQL runs automatically.
            </p>
          </div>
          {packageValue && (
            <details>
              <summary>Included connections and SQL documents</summary>
              <ul>
                {packageValue.project.profiles.map((source) => (
                  <li key={source.id}>{source.config.name}</li>
                ))}
                {packageValue.project.tabs.map((tab) => (
                  <li key={tab.id}>{tab.name}</li>
                ))}
              </ul>
            </details>
          )}
          {error && (
            <p className="connection-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="dialog-actions">
          <button className="subtle-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary-button"
            disabled={busy || (mode === 'import' && (!packageValue || !!nameError))}
            onClick={() => void submit()}
          >
            {busy ? 'Working…' : mode === 'export' ? 'Export project…' : 'Import as new project'}
          </button>
        </footer>
      </section>
    </div>
  );
}
