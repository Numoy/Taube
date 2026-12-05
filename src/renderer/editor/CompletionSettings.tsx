import { useDialogFocus } from '../components/useDialogFocus';
import type { CompletionLearningStore } from './completionLearning';

export function CompletionSettings({
  store,
  onClose,
}: {
  store: CompletionLearningStore;
  onClose(): void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: onClose });
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog completion-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="SQL Completion Settings"
      >
        <div className="completion-settings-header">
          <h2>SQL Completion Settings</h2>
          <p>Control how suggestions adapt to your work.</p>
        </div>
        <div className="completion-settings-content">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={store.ready && store.state.enabled}
              disabled={store.busy || !store.ready}
              onChange={(event) => void store.configure(event.target.checked)}
            />
            Learn from selected suggestions
          </label>
          <p>
            Accepted suggestions improve ordering in the same project, data source and SQL context.
            Exact names and known type matches keep priority.
          </p>
          <p className="completion-settings-privacy">
            Selection statistics and object/context fingerprints stay on this Mac. SQL text, literal
            values and passwords are excluded.
          </p>
          {store.error && (
            <p className="connection-error" role="alert">
              {store.error}
            </p>
          )}
        </div>
        <div className="dialog-actions">
          <button
            className="subtle-button"
            disabled={store.busy}
            onClick={() => void store.configure(null, true)}
          >
            Reset learned completions
          </button>
          {!store.ready && (
            <button
              className="subtle-button"
              disabled={store.busy}
              onClick={() => void store.load()}
            >
              Retry loading
            </button>
          )}
          <button className="primary-button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
