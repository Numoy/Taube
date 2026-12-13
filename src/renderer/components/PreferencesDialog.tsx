import { useState } from 'react';
import { Keyboard, Puzzle, Settings2, Sparkles, X } from 'lucide-react';
import type { CompletionLearningStore } from '../editor/completionLearning';
import { registeredExtensions } from '../extensions/registry';
import type { Preferences } from './preferences';
import { useDialogFocus } from './useDialogFocus';
import './preferences.css';

interface Props {
  preferences: Preferences;
  preferencesError?: string;
  onChange(value: Partial<Preferences>): void;
  onReset(): void;
  completion: CompletionLearningStore;
  onClose(): void;
}
export function PreferencesDialog({
  preferences,
  preferencesError,
  onChange,
  onReset,
  completion,
  onClose,
}: Props) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: onClose });
  const [section, setSection] = useState<'workspace' | 'completion' | 'extensions' | 'shortcuts'>(
    'workspace',
  );
  const [fontSizeDraft, setFontSizeDraft] = useState<string | null>(null);
  function changeFontSize(text: string) {
    setFontSizeDraft(text);
    const size = Number(text);
    if (text.trim() && Number.isInteger(size) && size >= 10 && size <= 24)
      onChange({ editorFontSize: size });
  }
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Preferences"
        className="preferences-dialog"
      >
        <header>
          <div>
            <h2>Preferences</h2>
            <p>Personalize Taube across projects and windows.</p>
          </div>
          <button className="icon-button" aria-label="Close preferences" onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className="preferences-body">
          <nav aria-label="Preference categories">
            {(
              [
                { id: 'workspace', label: 'Workspace', icon: Settings2 },
                { id: 'completion', label: 'SQL completion', icon: Sparkles },
                { id: 'extensions', label: 'Extensions', icon: Puzzle },
                { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                aria-pressed={section === item.id}
                onClick={(event) => {
                  event.currentTarget.focus();
                  setSection(item.id);
                }}
              >
                <item.icon size={16} />
                {item.label}
              </button>
            ))}
          </nav>
          <section className="preferences-content">
            {section === 'workspace' && (
              <>
                <h3>Appearance</h3>
                <label className="form-field">
                  Theme
                  <select
                    aria-label="Theme"
                    value={preferences.theme}
                    onChange={(event) =>
                      onChange({ theme: event.target.value as Preferences['theme'] })
                    }
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                </label>
                <label className="form-field">
                  Editor font size
                  <input
                    aria-label="Editor font size"
                    type="number"
                    min="10"
                    max="24"
                    value={fontSizeDraft ?? String(preferences.editorFontSize)}
                    onChange={(event) => changeFontSize(event.target.value)}
                    onBlur={() => setFontSizeDraft(null)}
                  />
                </label>
                <label className="form-field">
                  Interface density
                  <select
                    aria-label="Interface density"
                    value={preferences.density}
                    onChange={(event) =>
                      onChange({ density: event.target.value as Preferences['density'] })
                    }
                  >
                    <option value="compact">Compact</option>
                    <option value="comfortable">Comfortable</option>
                  </select>
                </label>
                <h3>Query execution and results</h3>
                <label className="form-field">
                  Default rows per page
                  <select
                    aria-label="Default rows per page"
                    value={preferences.defaultPageSize}
                    onChange={(event) =>
                      onChange({
                        defaultPageSize: Number(
                          event.target.value,
                        ) as Preferences['defaultPageSize'],
                      })
                    }
                  >
                    {[100, 500, 1000, 5000].map((value) => (
                      <option key={value} value={value}>
                        {value.toLocaleString()}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  Applied to new results. Existing and restored result tabs keep their own page
                  size.
                </p>
                <label className="form-field preferences-execution-field">
                  Run with no SQL selected
                  <select
                    aria-label="Run with no SQL selected"
                    value={preferences.executionBehavior}
                    onChange={(event) =>
                      onChange({
                        executionBehavior: event.target.value as Preferences['executionBehavior'],
                      })
                    }
                  >
                    <option value="ask">Choose when several scopes are available</option>
                    <option value="statement">Execute the enclosing statement</option>
                    <option value="script">Execute the whole script</option>
                  </select>
                </label>
                <p>
                  A text selection always executes exactly the selected SQL. Run All always executes
                  the whole script.
                </p>
              </>
            )}
            {section === 'completion' && (
              <>
                <h3>SQL completion</h3>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={completion.ready && completion.state.enabled}
                    disabled={completion.busy || !completion.ready}
                    onChange={(event) => void completion.configure(event.target.checked)}
                  />
                  Learn from selected suggestions
                </label>
                <p>
                  Accepted suggestions improve ordering in the same project, data source and SQL
                  context. Exact names and known type matches keep priority.
                </p>
                <p>
                  Selection statistics and object/context fingerprints stay on this Mac. SQL text,
                  literal values and passwords are excluded.
                </p>
                {completion.error && (
                  <p className="connection-error" role="alert">
                    {completion.error}
                  </p>
                )}
                <button
                  className="subtle-button"
                  disabled={completion.busy}
                  onClick={() => void completion.configure(null, true)}
                >
                  Reset learned completions
                </button>
                {!completion.ready && (
                  <button
                    className="subtle-button"
                    disabled={completion.busy}
                    onClick={() => void completion.load()}
                  >
                    Retry loading
                  </button>
                )}
              </>
            )}
            {section === 'extensions' && (
              <>
                <h3>PostgreSQL extensions</h3>
                <p>
                  Built-in extension plugins enhance grid previews, cell editors, exports, and SQL
                  completions automatically when matching database extensions or columns are
                  detected.
                </p>
                <div className="extension-plugin-list">
                  {registeredExtensions.map((plugin) => (
                    <article key={plugin.id} className="extension-plugin-card">
                      <div className="extension-plugin-card-head">
                        <strong>{plugin.label}</strong>
                        <small>{plugin.pgExtensionNames.join(', ')}</small>
                      </div>
                      <p>{plugin.description}</p>
                      {!!plugin.capabilities?.length && (
                        <div className="extension-capability-list">
                          {plugin.capabilities.map((capability) => (
                            <span key={capability} className="extension-capability-badge">
                              {capability}
                            </span>
                          ))}
                        </div>
                      )}
                      {plugin.SettingsSection && (
                        <div className="extension-plugin-settings">
                          <plugin.SettingsSection
                            host={{
                              preferences,
                              updatePreferences: onChange,
                            }}
                          />
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </>
            )}
            {section === 'shortcuts' && (
              <>
                <h3>Keyboard shortcuts</h3>
                <p>Shortcuts use the macOS Command key.</p>
                <dl className="preferences-shortcuts">
                  {[
                    ['Run selection or statement', '⌘ Return'],
                    ['Find Action', '⌘ ⇧ A'],
                    ['New query console', '⌘ N'],
                    ['Go to definition', '⌘ B'],
                    ['Find in SQL', '⌘ F'],
                    ['Save SQL file', '⌘ S'],
                    ['Reopen closed tab', '⌘ ⇧ T'],
                  ].map(([label, shortcut]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>
                        <kbd>{shortcut}</kbd>
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </section>
        </div>
        {preferencesError && (
          <p className="connection-error" role="alert">
            {preferencesError}
          </p>
        )}
        <footer className="dialog-actions">
          <button
            className="subtle-button"
            onClick={() => {
              setFontSizeDraft(null);
              onReset();
            }}
          >
            Reset workspace preferences
          </button>
          <span>Changes save automatically</span>
          <button className="primary-button" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
