import { X } from 'lucide-react';
import birdsqlMark from '../assets/birdsql-mark.svg';
import { version as appVersion } from '../../../package.json';
import { buildInfo } from '../buildInfo';
import { useDialogFocus } from '../components/useDialogFocus';

export function GoToLineDialog({
  value,
  onChange,
  onSubmit,
  onCancel,
}: {
  value: string;
  onChange(value: string): void;
  onSubmit(line: number, column: number): void;
  onCancel(): void;
}) {
  const dialog = useDialogFocus<HTMLFormElement>(true, { onEscape: onCancel });
  return (
    <div className="modal-backdrop">
      <form
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Go to Line:Column"
        onSubmit={(event) => {
          event.preventDefault();
          const match = /^(\d+)(?::(\d+))?$/.exec(value.trim());
          if (!match) return;
          const line = Number(match[1]);
          const column = Number(match[2] ?? '1');
          if (
            !Number.isSafeInteger(line) ||
            !Number.isSafeInteger(column) ||
            line < 1 ||
            column < 1
          )
            return;
          onSubmit(line, column);
        }}
      >
        <h2>Go to Line:Column</h2>
        <label className="form-field">
          Line:Column
          <input
            aria-label="Line:Column"
            value={value}
            pattern="[0-9]+(:[0-9]+)?"
            required
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="subtle-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary-button">
            Go
          </button>
        </div>
      </form>
    </div>
  );
}

export function UnsavedChangesDialog({
  tabName,
  hasPath,
  fileBusy,
  closeSaveError,
  onCancel,
  onDiscard,
  onSaveAs,
  onSave,
}: {
  tabName: string | undefined;
  hasPath: boolean;
  fileBusy: boolean;
  closeSaveError: string;
  onCancel(): void;
  onDiscard(): void;
  onSaveAs(): void;
  onSave(): void;
}) {
  const dialog = useDialogFocus<HTMLElement>(true, {
    onEscape: () => {
      if (!fileBusy) onCancel();
    },
  });
  return (
    <div className="modal-backdrop">
      <section
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Unsaved SQL changes"
      >
        <h2>Save changes to {tabName}.sql?</h2>
        <p>Your SQL has unsaved changes.</p>
        {closeSaveError && (
          <div className="connection-error" role="alert">
            {closeSaveError}
          </div>
        )}
        <div className="dialog-actions">
          <button className="subtle-button" disabled={fileBusy} onClick={onCancel}>
            Cancel
          </button>
          <button className="subtle-button" disabled={fileBusy} onClick={onDiscard}>
            Discard
          </button>
          {closeSaveError && hasPath && (
            <button className="subtle-button" disabled={fileBusy} onClick={onSaveAs}>
              Save As…
            </button>
          )}
          <button className="primary-button" disabled={fileBusy} onClick={onSave}>
            Save
          </button>
        </div>
      </section>
    </div>
  );
}

export function AboutDialog({ onClose }: { onClose(): void }) {
  const dialog = useDialogFocus<HTMLElement>(true, { onEscape: onClose });
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog getting-started"
        role="dialog"
        aria-modal="true"
        aria-label="About BirdSQL"
      >
        <button className="icon-button about-close" aria-label="Close about" onClick={onClose}>
          <X size={16} />
        </button>
        <div className="about-brand">
          <img src={birdsqlMark} alt="" />
          <h2>BirdSQL</h2>
        </div>
        <p>
          A PostgreSQL desktop workspace with Rust, SSH tunnels, and schema-aware SQL completion.
        </p>
        <p>
          Use the project selector to keep separate connection lists, SQL drafts, and history. Open
          Data Sources to connect or import DataGrip settings. Use SSH for a bastion server.
          Double-click tables to open data.
        </p>
        <p>
          ⌘ Return executes the statement at the cursor; ⌘ ⇧ Return executes all SQL. ⌃ Space
          completes identifiers. Use File → Open / Save for SQL files.
        </p>
        <small>
          Version {appVersion} · Build {buildInfo.revision.slice(0, 7)}
          {buildInfo.dirty ? ' (modified)' : ''} · Independent console sessions · Table editing with
          manual transactions
        </small>
      </section>
    </div>
  );
}

export function ShortcutsPopover({ onClose }: { onClose(): void }) {
  return (
    <div className="shortcut-popover">
      <div>
        <strong>At your fingertips</strong>
        <button className="icon-button" aria-label="Close shortcuts" onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <p>
        Run statement or selection<kbd>⌘ Return</kbd>
      </p>
      <p>
        Run all statements<kbd>⌘ ⇧ Return</kbd>
      </p>
      <p>
        Show autocomplete<kbd>⌃ Space</kbd>
      </p>
      <p>
        New query tab<kbd>⌘ N</kbd>
      </p>
      <p>
        Find in editor<kbd>⌘ F</kbd>
      </p>
      <p>
        Indent selection<kbd>Tab</kbd>
      </p>
    </div>
  );
}
