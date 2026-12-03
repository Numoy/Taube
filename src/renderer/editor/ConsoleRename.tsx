import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';

export function renameNameError(name: string): string {
  if (!name.trim()) return 'Enter a name.';
  if (Array.from(name.trim()).length > 120 || /\p{Cc}/u.test(name))
    return 'Use up to 120 characters without control characters.';
  return '';
}

export interface ConsoleRenameProps {
  kind: 'tab' | 'source' | 'result';
  name: string;
  disabled?: boolean;
  error?: string;
  onRename(name: string): Promise<boolean>;
  onClose(): void;
}

export function ConsoleRename({
  kind,
  name: initialName,
  disabled = false,
  error: externalError,
  onRename,
  onClose,
}: ConsoleRenameProps) {
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const errorId = useId();
  const title =
    kind === 'tab'
      ? 'Rename Query Console'
      : kind === 'result'
        ? `Rename '${initialName}' Tab`
        : 'Rename Data Source';
  const nameLabel = kind === 'result' ? 'Enter new name:' : 'Name';
  const nameError = renameNameError(name);
  const message = externalError || error || (name ? nameError : '');
  useEffect(() => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    input.current?.select();
    return () => {
      const target = returnFocus.current;
      if (target?.isConnected) requestAnimationFrame(() => target.focus());
    };
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current || disabled || nameError) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      if (await onRename(name.trim())) onClose();
      else setError('Could not rename. Try again.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not rename. Try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  function keys(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!savingRef.current) onClose();
    } else if (event.key === 'Tab') {
      const controls = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(
          'input:not(:disabled), button:not(:disabled)',
        ),
      );
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }
  return (
    <div className="modal-backdrop">
      <form
        className="confirm-dialog"
        style={{ position: 'relative' }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(event) => void submit(event)}
        onKeyDown={keys}
      >
        <button
          type="button"
          className="icon-button about-close"
          aria-label="Close rename dialog"
          disabled={saving}
          onClick={onClose}
        >
          <X size={15} />
        </button>
        <h2 id={titleId}>{title}</h2>
        <label className="form-field">
          {nameLabel}
          <input
            ref={input}
            aria-label={nameLabel}
            aria-invalid={!!nameError}
            aria-describedby={message ? errorId : undefined}
            maxLength={240}
            value={name}
            disabled={saving || disabled}
            onChange={(event) => {
              setName(event.target.value);
              setError('');
            }}
          />
        </label>
        {message && (
          <p id={errorId} className="connection-error" role="alert">
            {message}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="subtle-button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary-button"
            disabled={saving || disabled || !!nameError}
          >
            {saving ? 'Renaming…' : 'Rename'}
          </button>
        </div>
      </form>
    </div>
  );
}
