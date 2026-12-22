import { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Columns3,
  Copy,
  LockKeyhole,
  Pencil,
  X,
} from 'lucide-react';
import type { SchemaInfo, StatementResult } from '../../shared/types';
import type { ExtensionHostContext } from '../extensions/types';
import { findColumnExtension } from '../extensions/registry';
import { ByteaPreview } from './ByteaPreview';
import { JsonTreeViewer, parseJsonSafe } from './JsonTreeViewer';
import type { GridDisplayRow, GridDraft } from './gridDrafts';
import { gridCellValue, gridValueText } from './gridDrafts';
import type { RelatedRecordChoice } from './relatedRecords';

interface RecordInspectorProps {
  statement: StatementResult;
  schema?: SchemaInfo | null;
  extensionHost?: ExtensionHostContext;
  row: GridDisplayRow | null;
  draft: GridDraft;
  rowNumber: number;
  previous: boolean;
  next: boolean;
  readOnlyReason: string | null;
  related: RelatedRecordChoice[];
  relationshipReason: string | null;
  partialCatalog: boolean;
  onMove(direction: number): void;
  onEdit(column: number, opener: HTMLButtonElement): void;
  onRelated(choice: RelatedRecordChoice): void;
  onCopy(value: string): void;
  onClose(): void;
}

export function RecordInspector(props: RecordInspectorProps) {
  const { statement, row, draft } = props;
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);
  function move(direction: number) {
    props.onMove(direction);
    close.current?.focus();
  }
  return (
    <aside
      className="record-inspector"
      aria-label="Record inspector"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          props.onClose();
        }
        if (
          event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          (event.key === 'ArrowUp' || event.key === 'ArrowDown')
        ) {
          event.preventDefault();
          move(event.key === 'ArrowUp' ? -1 : 1);
        }
      }}
    >
      <header className="record-inspector-heading">
        <Columns3 size={15} />
        <strong>Record inspector</strong>
        <button
          ref={close}
          className="icon-button"
          aria-label="Close record inspector"
          title="Close record inspector (Esc)"
          onClick={props.onClose}
        >
          <X size={15} />
        </button>
      </header>
      <div className="record-inspector-navigation">
        <span>
          {row ? (row.inserted ? 'New row' : `Row ${props.rowNumber}`) : 'No row selected'}
        </span>
        <button
          className="icon-button"
          aria-label="Inspect previous row"
          title="Previous loaded row (⌥↑)"
          disabled={!props.previous}
          onClick={() => move(-1)}
        >
          <ArrowUp size={14} />
        </button>
        <button
          className="icon-button"
          aria-label="Inspect next row"
          title="Next loaded row (⌥↓)"
          disabled={!props.next}
          onClick={() => move(1)}
        >
          <ArrowDown size={14} />
        </button>
      </div>
      <div className="record-inspector-content">
        {!row ? (
          <p className="record-inspector-empty">Select a result cell to inspect its full row.</p>
        ) : (
          <>
            {props.readOnlyReason && (
              <p className="record-inspector-notice">
                <LockKeyhole size={13} />
                {props.readOnlyReason}
              </p>
            )}
            {!props.readOnlyReason && (
              <p className="record-inspector-hint">
                Edits use the same row draft. Submit or Commit applies them.
              </p>
            )}
            <div className="record-inspector-fields">
              {statement.columns.map((column, index) => {
                const metadata = statement.edit?.columns[index];
                const value = gridCellValue(draft, row, index, statement.rows);
                const text = gridValueText(value);
                const modified = !!row.inserted || !!draft.updated[row.sourceIndex!]?.[index];
                const extension = findColumnExtension({
                  column,
                  gridColumn: metadata,
                  schema: props.schema,
                  sampleValues: value.kind === 'value' ? [value.value] : undefined,
                });
                const InspectorPreview =
                  value.kind === 'value' ? extension?.InspectorPreview : undefined;
                const resolvedType = (metadata?.dataType ?? column.dataType ?? '').toLowerCase();
                const isJsonValue =
                  !InspectorPreview &&
                  value.kind === 'value' &&
                  (resolvedType === 'json' || resolvedType === 'jsonb') &&
                  parseJsonSafe(value.value).ok;
                const isByteaValue =
                  !InspectorPreview && value.kind === 'value' && resolvedType === 'bytea';
                const blocked =
                  props.readOnlyReason ||
                  (metadata?.generated
                    ? 'Generated columns are read-only.'
                    : !metadata
                      ? 'This column has no writable table mapping.'
                      : null);
                return (
                  <section
                    className={`record-inspector-field${modified ? ' modified' : ''}`}
                    key={index}
                    aria-label={`Field ${column.name}`}
                  >
                    <div className="record-inspector-field-heading">
                      <span title={column.name}>
                        <strong>{column.name}</strong>
                        <small>
                          {metadata?.dataType ?? column.dataType ?? `Type OID ${column.dataTypeId}`}
                          {metadata?.primaryKey ? ' · Primary key' : ''}
                          {modified ? ' · Modified' : ''}
                        </small>
                      </span>
                      <button
                        className="icon-button"
                        aria-label={`Copy ${column.name} value`}
                        title="Copy value"
                        onClick={() => props.onCopy(text)}
                      >
                        <Copy size={12} />
                      </button>
                      <button
                        className="icon-button"
                        aria-label={`Edit ${column.name} in inspector`}
                        title={blocked ?? 'Edit value'}
                        disabled={!!blocked}
                        onClick={(event) => props.onEdit(index, event.currentTarget)}
                      >
                        <Pencil size={12} />
                      </button>
                    </div>
                    {InspectorPreview && value.kind === 'value' ? (
                      <InspectorPreview
                        value={value.value}
                        column={column}
                        gridColumn={metadata}
                        schema={props.schema}
                        host={props.extensionHost}
                        onCopy={props.onCopy}
                      />
                    ) : (
                      <>
                        <textarea
                          aria-label={`${column.name} value`}
                          readOnly
                          value={text}
                          className={value.kind === 'value' ? '' : 'record-inspector-sentinel'}
                          rows={Math.min(
                            6,
                            Math.max(1, text.split('\n').length, Math.ceil(text.length / 48)),
                          )}
                          spellCheck={false}
                        />
                        {isJsonValue && value.kind === 'value' && (
                          <JsonTreeViewer raw={value.value} onCopy={props.onCopy} />
                        )}
                        {isByteaValue && value.kind === 'value' && (
                          <ByteaPreview raw={value.value} onCopy={props.onCopy} />
                        )}
                      </>
                    )}
                  </section>
                );
              })}
            </div>
            <section className="record-inspector-relationships" aria-label="Related records">
              <h3>Related records</h3>
              {props.partialCatalog && (
                <p className="record-inspector-hint">
                  Relationships reflect the table metadata loaded so far.
                </p>
              )}
              {props.relationshipReason ? (
                <p className="record-inspector-hint">{props.relationshipReason}</p>
              ) : !props.related.length ? (
                <p className="record-inspector-hint">
                  No foreign-key relationships are available for this table.
                </p>
              ) : (
                <>
                  {(['referenced', 'referencing'] as const).map((direction) => {
                    const choices = props.related.filter(
                      (choice) => choice.direction === direction,
                    );
                    return (
                      choices.length > 0 && (
                        <div className="record-inspector-relationship-group" key={direction}>
                          <h4>
                            {direction === 'referenced'
                              ? 'Referenced rows'
                              : 'Rows referencing this record'}
                          </h4>
                          {choices.map((choice) => (
                            <button
                              key={choice.id}
                              disabled={!!choice.unavailable}
                              title={
                                choice.unavailable ??
                                `Open ${choice.label} with matching key values`
                              }
                              onClick={() => props.onRelated(choice)}
                            >
                              <span>
                                <strong>{choice.label}</strong>
                                <small>{choice.detail}</small>
                                {choice.unavailable && (
                                  <small className="record-inspector-unavailable">
                                    {choice.unavailable}
                                  </small>
                                )}
                              </span>
                              <ArrowUpRight size={14} />
                            </button>
                          ))}
                        </div>
                      )
                    );
                  })}
                </>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
