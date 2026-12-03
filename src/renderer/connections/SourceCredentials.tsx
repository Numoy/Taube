import { useEffect, useRef, useState } from 'react';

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
  const dialog = useRef<HTMLFormElement>(null);
  const returnFocus = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(
    () => () => {
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
    },
    [],
  );
  return (
    <div className="modal-backdrop">
      <form
        className="confirm-dialog"
        ref={dialog}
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
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!operation.current) onClose();
          } else if (event.key === 'Tab') {
            const controls = [
              ...(dialog.current?.querySelectorAll<HTMLElement>(
                'input:not(:disabled),button:not(:disabled)',
              ) ?? []),
            ];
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
