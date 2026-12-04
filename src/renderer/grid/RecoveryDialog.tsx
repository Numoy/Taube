import type { RecoveredGridEdits } from '../../shared/recovery';
import { useDialogFocus } from '../components/useDialogFocus';

export function RecoveryDialog({
  edits,
  onCopy,
  onClose,
  onDiscard,
}: {
  edits: RecoveredGridEdits[];
  onCopy(text: string): void;
  onClose(): void;
  onDiscard(): void;
}) {
  const focus = useDialogFocus<HTMLElement>(true);
  return (
    <div className="modal-backdrop">
      <section
        ref={focus}
        tabIndex={-1}
        className="recovery-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Recovered row edits"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2>Recovered row edits</h2>
        <p>
          These local changes were saved before the connection ended. Review the original values
          against the database before applying them again. Nothing here has been executed.
        </p>
        {edits.map((edit) => (
          <details key={edit.id} open>
            <summary>
              {edit.schema}.{edit.table} · {edit.changes.length} row changes
            </summary>
            <pre>{JSON.stringify(edit, null, 2)}</pre>
          </details>
        ))}
        <div className="dialog-actions">
          <button className="subtle-button" onClick={onDiscard}>
            Discard Recovered Edits
          </button>
          <button className="subtle-button" onClick={() => onCopy(JSON.stringify(edits, null, 2))}>
            Copy Recovery JSON
          </button>
          <button className="primary-button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
