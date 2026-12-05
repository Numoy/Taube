import { useRef, useState } from 'react';
import { useDialogFocus } from '../components/useDialogFocus';

interface Props {
  name: string;
  error: string;
  onConnect(password: string): Promise<boolean>;
  onClose(): void;
}

export default function SourceCredentials({ name, error, onConnect, onClose }: Props) {
  const [password, setPassword] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const dialog = useDialogFocus<HTMLFormElement>(true, {
    onEscape: () => {
      if (!operation.current) onClose();
    },
  });
  return (
    <div className="modal-backdrop">
      <form
        className="confirm-dialog"
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Password for ${name}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (operation.current) return;
          operation.current = true;
          setBusy(true);
          setFailure('');
          void onConnect(password)
            .then((success) => {
              if (success) onClose();
            })
            .catch(() => setFailure('Could not reach the database service. Try again.'))
            .finally(() => {
              operation.current = false;
              setBusy(false);
            });
        }}
      >
        <h2>Connect to {name}</h2>
        <label className="form-field">
          Password
          <input
            autoFocus
            aria-label="Database password"
            type="password"
            autoComplete="off"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <p>Connect saves this password securely in macOS Keychain for this project.</p>
        {(failure || error) && (
          <p className="connection-error" role="alert">
            {failure || error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="subtle-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={busy}>
            {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </form>
    </div>
  );
}
