import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { HighlightStyle } from '@codemirror/language';
import { autocompletion, type Completion } from '@codemirror/autocomplete';
import { sql } from '@codemirror/lang-sql';
import { tags } from '@lezer/highlight';
import type { EditorViewState, SchemaInfo } from '../../shared/types';
import { buildSqlConfig, sqlCompletionSource } from './completion';
import type {
  ExecutionScope,
  RunTargetHint,
  SqlExecution,
  SqlExecutionOptions,
} from './sqlStatements';
import type { CompletionPersonalization } from './completionLearning';
import type { SqlSymbol } from './sqlNavigation';
import { normalizeEditorView } from './editorViewState';
import { sqlDiagnosticSchema } from './sqlDiagnostics';
import type { InlineCompletionConfig } from './inlineCompletion';

export type EditorAction =
  | 'find'
  | 'replace'
  | 'comment'
  | 'format'
  | 'undo'
  | 'redo'
  | 'selectAll'
  | 'fold'
  | 'unfold'
  | 'foldAll'
  | 'unfoldAll';

export interface EditorSession {
  state: EditorState;
  compartment: Compartment;
  scrollTop: number;
  scrollLeft: number;
  callbacks?: { current: EditorProps };
}

export interface EditorHandle {
  execution(scope?: ExecutionScope): { sql: string; offset: number };
  executionOptions(): SqlExecutionOptions;
  runTargetHint(): RunTargetHint | null;
  previewExecution(execution: SqlExecution | null): void;
  selectRange(from: number, to: number): void;
  gotoPosition(line: number, column: number): void;
  cut(): string;
  cutToClipboard(write: (text: string) => Promise<boolean>): Promise<void>;
  pasteFromClipboard(read: () => Promise<string>): Promise<void>;
  clipboardText(): string;
  insert(value: string): void;
  focusError(position: number): void;
  focusExecutionError(execution: SqlExecution, position: number): void;
  complete(smart?: boolean): void;
  dismissCompletion(): void;
  focus(): void;
  setValue(value: string): void;
  command(action: EditorAction): void;
  selection(): string;
  selectionSnapshot(): { sessionId: string; document: string; from: number; to: number } | null;
  location(): { from: number; to: number };
  symbols(): SqlSymbol[];
}

export interface EditorProps {
  initialValue: string;
  initialView?: EditorViewState;
  sessionId: string;
  states: Map<string, EditorSession>;
  schema: SchemaInfo | null;
  personalization?: CompletionPersonalization;
  inlineCompletion?: InlineCompletionConfig;
  readOnly?: boolean;
  declarations?: { from: number; to: number; symbol: SqlSymbol }[];
  selectionRequest?: { from: number; to: number; id: number };
  onChange(value: string): void;
  onViewChange?(view: EditorViewState): void;
  onRun(): void;
  onRunAll?(): void;
  onError?(message: string): void;
  onCursor(line: number, column: number, selected: boolean): void;
}

export const colors = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--syntax-keyword)', fontWeight: '600' },
  { tag: tags.string, color: 'var(--syntax-string)' },
  { tag: tags.number, color: 'var(--syntax-number)' },
  { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: tags.typeName, color: 'var(--syntax-type)' },
  { tag: tags.operator, color: 'var(--text)' },
]);

export const executionPreview = StateEffect.define<SqlExecution | null>();

export const previewDecorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    if (transaction.docChanged) value = Decoration.none;
    for (const effect of transaction.effects)
      if (effect.is(executionPreview)) {
        const execution = effect.value;
        const from = execution
          ? Math.max(0, Math.min(execution.offset, transaction.state.doc.length))
          : 0;
        const to = execution
          ? Math.min(from + execution.sql.length, transaction.state.doc.length)
          : 0;
        value =
          execution && to > from
            ? Decoration.set([Decoration.mark({ class: 'cm-execution-preview' }).range(from, to)])
            : Decoration.none;
      }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function completionIcon(completion: Completion) {
  const type = completion.type?.split(' ')[0] ?? 'text';
  const shapes: Record<string, string> = {
    class: 'M2 3h12v10H2z M2 6h12 M6 6v7 M10 6v7',
    property: 'M4 2h8v12H4z M6 5h4 M6 8h4 M6 11h4',
    namespace: 'M2 5h5l1.5-2H14v10H2z',
    function: 'M11 2H9C7 2 7 4 7 6v5c0 2-1 3-3 3 M4 6h7 M12 8l2 2-2 2',
    keyword: 'M3 2v12 M12 2L3 8l9 6',
    variable: 'M3 4l3 8 3-8 M10 4h3 M10 12h3',
    text: 'M3 3h10 M8 3v10 M5 13h6',
  };
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('width', '16');
  icon.setAttribute('height', '16');
  icon.setAttribute('class', `birdsql-completion-icon birdsql-completion-${type}`);
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', shapes[type] ?? shapes.text);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.2');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('stroke-linecap', 'round');
  icon.append(path);
  return icon;
}

export function completionExtensions(
  schema: SchemaInfo | null,
  personalization?: CompletionPersonalization,
) {
  return [
    sql(buildSqlConfig(schema)),
    sqlDiagnosticSchema.of(schema),
    autocompletion({
      override: [sqlCompletionSource(schema, false, personalization)],
      activateOnTyping: true,
      maxRenderedOptions: 24,
      defaultKeymap: false,
      interactionDelay: 0,
      icons: false,
      tooltipClass: () => 'birdsql-sql-completion',
      addToOptions: [{ render: completionIcon, position: 20 }],
    }),
  ];
}

export function savedEditorView(editor: EditorView): EditorViewState {
  return normalizeEditorView(
    {
      ranges: editor.state.selection.ranges.map((range) => ({
        anchor: range.anchor,
        head: range.head,
      })),
      mainIndex: editor.state.selection.mainIndex,
      scrollTop: editor.scrollDOM.scrollTop,
      scrollLeft: editor.scrollDOM.scrollLeft,
    },
    editor.state.doc.length,
  );
}

let formattingModule: Promise<typeof import('./sqlFormatting')> | null = null;

export function loadSqlFormatting() {
  formattingModule ??= import('./sqlFormatting').catch((error) => {
    formattingModule = null;
    throw error;
  });
  return formattingModule;
}
