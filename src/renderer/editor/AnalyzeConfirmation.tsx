import { useDialogFocus } from '../components/useDialogFocus';

export function AnalyzeConfirmation({
  statement,
  sourceName,
  onCancel,
  onConfirm,
}: {
  statement: string;
  sourceName: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const dialog = useDialogFocus<HTMLElement>(true);
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <section
        ref={dialog}
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Analyze query"
        tabIndex={-1}
      >
        <h2>Analyze query</h2>
        <p>
          Execute this statement on <strong>{sourceName}</strong> to measure its plan.
        </p>
        <p>
          ANALYZE runs the SQL, including any writes or function side effects. It can take time and
          acquire locks. It uses a new session; changes can be committed to the database.
        </p>
        <textarea
          aria-label="SQL to analyze"
          readOnly
          value={statement}
          rows={8}
          style={{ width: '100%', maxHeight: '40vh', resize: 'vertical' }}
        />
        <div className="dialog-actions">
          <button className="subtle-button" autoFocus onClick={onCancel}>
            Cancel
          </button>
          <button className="primary-button" onClick={onConfirm}>
            Execute and analyze
          </button>
        </div>
      </section>
    </div>
  );
}
