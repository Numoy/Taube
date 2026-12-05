import { useDialogFocus } from './useDialogFocus';
import type { useUpdates } from './useUpdates';
import './updates.css';

export function UpdateDialog({ updates }: { updates: ReturnType<typeof useUpdates> }) {
  const dialog = useDialogFocus<HTMLDivElement>(true, {
    onEscape: () => {
      if (!installing) updates.setOpen(false);
    },
  });
  const { status, error } = updates;
  const installing = status.phase === 'preparing' || status.phase === 'installing';
  const busy = installing || status.phase === 'checking' || status.phase === 'downloading';
  const message = !status.enabled
    ? 'In-app updates are available in the public macOS build.'
    : {
        idle: 'Check whether a newer version of BirdSQL is available.',
        checking: 'Checking for updates…',
        current: 'BirdSQL is up to date.',
        available: `BirdSQL ${status.availableVersion} is available.`,
        downloading: 'Downloading and verifying the update…',
        ready: `BirdSQL ${status.availableVersion} is ready to install.`,
        preparing: 'Saving all project windows before restarting…',
        installing: 'Installing the update and restarting BirdSQL…',
        error: 'The update could not be completed.',
      }[status.phase];
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog update-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="BirdSQL Updates"
      >
        <div className="update-header">
          <h2>BirdSQL Updates</h2>
          <p className="update-version">Installed version {status.currentVersion}</p>
        </div>
        <div className="update-content">
          <p className="update-message" role="status">
            {message}
          </p>
          {status.notes && status.availableVersion && (
            <div className="update-notes" aria-label="Release notes">
              {status.notes}
            </div>
          )}
          {status.phase === 'downloading' && (
            <div>
              <progress
                aria-label="Download progress"
                value={status.total ? status.downloaded : undefined}
                max={status.total || undefined}
              />
              <p className="update-version">
                {(status.downloaded / 1048576).toFixed(1)} MB
                {status.total ? ` of ${(status.total / 1048576).toFixed(1)} MB` : ''}
              </p>
            </div>
          )}
          {status.phase === 'ready' && (
            <p>
              BirdSQL will save all project windows and restart. Finish pending queries, grid edits
              and transactions before installing.
            </p>
          )}
          {error && (
            <p className="connection-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="update-footer">
          {status.enabled && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={updates.automatic}
                disabled={installing}
                onChange={(event) => updates.configureAutomatic(event.target.checked)}
              />
              Check automatically on startup
            </label>
          )}
          <div className="dialog-actions">
            <button
              className="subtle-button"
              disabled={installing}
              onClick={() => updates.setOpen(false)}
            >
              Close
            </button>
            {status.enabled &&
              !['ready', 'available', 'downloading', 'preparing', 'installing'].includes(
                status.phase,
              ) && (
                <button
                  className="primary-button"
                  disabled={busy}
                  onClick={() => void updates.check()}
                >
                  Check for Updates
                </button>
              )}
            {status.enabled &&
              (status.phase === 'available' ||
                (status.phase === 'error' && status.availableVersion)) && (
                <button
                  className="primary-button"
                  disabled={busy}
                  onClick={() => void updates.download()}
                >
                  Download Update
                </button>
              )}
            {status.enabled && status.phase === 'ready' && (
              <button className="primary-button" onClick={() => void updates.install()}>
                Restart and Install
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
