import { useEffect, useRef } from 'react';
import type { CompletionLearningStore } from './completionLearning';

export function CompletionSettings({
  store,
  onClose,
}: {
  store: CompletionLearningStore;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const previous = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(() => {
    const restore = previous.current;
    dialog.current?.querySelector<HTMLElement>('input,button')?.focus();
    return () => {
      if (restore?.isConnected) restore.focus();
    };
  }, []);
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        className="confirm-dialog completion-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="SQL Completion Settings"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === 'Tab') {
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'input:not(:disabled),button:not(:disabled)',
              ),
            );
            if (event.shiftKey && document.activeElement === controls[0]) {
              event.preventDefault();
              controls.at(-1)?.focus();
            } else if (!event.shiftKey && document.activeElement === controls.at(-1)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }
        }}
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
