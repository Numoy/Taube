import type { AssistantChange } from './assistantReview';
import './assistant-review.css';

export function AssistantDiff({
  changes,
  selected,
  onChange,
}: {
  changes: AssistantChange[];
  selected: ReadonlySet<string>;
  onChange(selected: Set<string>): void;
}) {
  return (
    <section className="assistant-change-review" aria-label="Review SQL changes">
      <div className="assistant-change-heading">
        <strong>Review changes</strong>
        <span>
          {selected.size} of {changes.length} selected
        </span>
        <button
          className="subtle-button"
          onClick={() =>
            onChange(
              new Set(selected.size === changes.length ? [] : changes.map((change) => change.id)),
            )
          }
        >
          {selected.size === changes.length ? 'Deselect all' : 'Select all'}
        </button>
      </div>
      {changes.length ? (
        changes.map((change, index) => (
          <section className="assistant-change" key={change.id}>
            <label className="checkbox-row">
              <input
                aria-label={`Accept change ${index + 1}`}
                type="checkbox"
                checked={selected.has(change.id)}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(change.id);
                  else next.delete(change.id);
                  onChange(next);
                }}
              />
              <span>
                Change {index + 1} · line {change.firstLine}
              </span>
            </label>
            {change.before && (
              <pre className="assistant-change-before" aria-label={`Original change ${index + 1}`}>
                {change.before}
              </pre>
            )}
            {change.after && (
              <pre className="assistant-change-after" aria-label={`Proposed change ${index + 1}`}>
                {change.after}
              </pre>
            )}
          </section>
        ))
      ) : (
        <p className="assistant-detail">The suggestion is identical to the captured SQL.</p>
      )}
    </section>
  );
}
