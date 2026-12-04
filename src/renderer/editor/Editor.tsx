import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
  tooltips,
} from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import {
  bracketMatching,
  foldAll,
  foldCode,
  foldGutter,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  unfoldAll,
  unfoldCode,
} from '@codemirror/language';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  completionStatus,
  moveCompletionSelection,
  startCompletion,
  type Completion,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  redo,
  selectAll,
  toggleLineComment,
  undo,
} from '@codemirror/commands';
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search';
import { sql } from '@codemirror/lang-sql';
import { tags } from '@lezer/highlight';
import type { EditorViewState, SchemaInfo } from '../../shared/types';
import {
  acceptSqlCompletion,
  acceptSqlCompletionWithDot,
  buildSqlConfig,
  dismissSqlCompletion,
  resumeSqlCompletion,
  sqlCompletionSource,
  startSqlCompletion,
} from './completion';
import {
  runTargetHint,
  type RunTargetHint,
  sqlExecution,
  sqlExecutionErrorPosition,
  sqlExecutionOptions,
  type ExecutionScope,
  type SqlExecution,
  type SqlExecutionOptions,
} from './sqlStatements';
import { sqlFormatTransaction } from './sqlFormatting';
import './completion.css';
import type { CompletionPersonalization } from './completionLearning';
import { resolveSqlSymbols, type SqlSymbol } from './sqlNavigation';
import { normalizeEditorView } from './editorViewState';
import { sqlDiagnosticSchema, sqlDiagnostics, sqlServerDiagnostic } from './sqlDiagnostics';
import {
  acceptInlineCompletion,
  dismissInlineCompletion,
  inlineCompletionExtension,
  refreshInlineConfig,
  type InlineCompletionConfig,
} from './inlineCompletion';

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
  callbacks?: { current: Props };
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
interface Props {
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
const colors = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--syntax-keyword)', fontWeight: '600' },
  { tag: tags.string, color: 'var(--syntax-string)' },
  { tag: tags.number, color: 'var(--syntax-number)' },
  { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: tags.typeName, color: 'var(--syntax-type)' },
  { tag: tags.operator, color: 'var(--text)' },
]);
const executionPreview = StateEffect.define<SqlExecution | null>();
const previewDecorations = StateField.define<DecorationSet>({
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
function completionExtensions(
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
function savedEditorView(editor: EditorView): EditorViewState {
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
export const Editor = forwardRef<EditorHandle, Props>(function Editor(props, ref) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const compartment = useRef(new Compartment());
  const completionSchema = useRef(props.schema);
  const latest = useRef(props);
  latest.current = props;
  const cachedCallbacks = props.states.get(props.sessionId)?.callbacks;
  if (cachedCallbacks) cachedCallbacks.current = props;
  function formatEditor(editor: EditorView) {
    try {
      const transaction = sqlFormatTransaction(editor.state);
      if (transaction) editor.dispatch(transaction);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      latest.current.onError?.(
        `Could not format SQL. ${message.split('\n').slice(0, 2).join(' ')}`,
      );
    }
    return true;
  }
  useEffect(() => {
    if (!container.current) return;
    const session = latest.current.states.get(latest.current.sessionId);
    const restored = session?.state.doc.toString() === latest.current.initialValue ? session : null;
    const initialView = normalizeEditorView(
      latest.current.initialView,
      latest.current.initialValue.length,
    );
    if (restored) compartment.current = restored.compartment;
    const editor = new EditorView({
      parent: container.current,
      state:
        restored?.state ??
        EditorState.create({
          doc: latest.current.initialValue,
          selection: EditorSelection.create(
            initialView.ranges.map((range) => EditorSelection.range(range.anchor, range.head)),
            initialView.mainIndex,
          ),
          extensions: [
            EditorState.allowMultipleSelections.of(true),
            EditorState.readOnly.of(!!latest.current.readOnly),
            EditorState.transactionFilter.of((transaction) =>
              transaction.startState.readOnly && transaction.docChanged ? [] : transaction,
            ),
            lineNumbers(),
            highlightActiveLineGutter(),
            foldGutter(),
            history(),
            drawSelection(),
            dropCursor(),
            rectangularSelection(),
            indentOnInput(),
            bracketMatching(),
            closeBrackets(),
            highlightActiveLine(),
            highlightSelectionMatches(),
            syntaxHighlighting(colors),
            previewDecorations,
            sqlDiagnostics,
            tooltips({ parent: document.body }),
            compartment.current.of(
              completionExtensions(latest.current.schema, latest.current.personalization),
            ),
            inlineCompletionExtension(() => latest.current.inlineCompletion),
            EditorView.inputHandler.of(
              (editor, from, to, text) =>
                text === '.' &&
                from === to &&
                editor.state.selection.main.empty &&
                acceptSqlCompletionWithDot(editor, true),
            ),
            Prec.highest(
              EditorView.domEventHandlers({
                beforeinput: (event, editor) =>
                  ['historyUndo', 'historyRedo'].includes(event.inputType) &&
                  editor.contentDOM.ownerDocument.activeElement !== editor.contentDOM,
                keydown: (event, editor) => {
                  if (event.key === 'Escape') {
                    dismissSqlCompletion(editor);
                    dismissInlineCompletion(editor);
                  }
                },
                focus: (_event, editor) => {
                  editor.focus();
                },
                blur: (_event, editor) => {
                  dismissSqlCompletion(editor);
                },
              }),
            ),
            keymap.of([
              { key: 'Ctrl-.', run: acceptSqlCompletionWithDot },
              { key: 'Enter', run: (editor) => acceptSqlCompletion(editor) },
              {
                key: 'Tab',
                run: (editor) =>
                  acceptSqlCompletion(editor, true) || acceptInlineCompletion(editor),
              },
              { key: 'Ctrl-p', run: moveCompletionSelection(false) },
              { key: 'Ctrl-n', run: moveCompletionSelection(true) },
              ...closeBracketsKeymap,
              ...completionKeymap.filter(
                (binding) => !['Ctrl-Space', 'Enter'].includes(binding.key ?? ''),
              ),
              ...defaultKeymap.filter(
                (binding) => !['Mod-Enter', 'Mod-/', 'Mod-[', 'Mod-]'].includes(binding.key ?? ''),
              ),
              ...historyKeymap,
              ...searchKeymap.filter((binding) => binding.key !== 'Mod-f'),
              indentWithTab,
            ]),
            EditorView.theme({
              '&': { height: '100%', color: 'var(--text)', fontSize: 'var(--sql-font-size, 13px)' },
              '.cm-scroller': {
                fontFamily: '"SF Mono", Menlo, Consolas, monospace',
                lineHeight: '1.65',
                overflow: 'auto',
              },
              '.cm-content': { padding: '12px 0' },
              '.cm-line': { padding: '0 22px 0 12px' },
              '.cm-gutters': {
                backgroundColor: 'var(--editor)',
                color: 'var(--muted)',
                border: 'none',
                minWidth: '54px',
                paddingRight: '8px',
              },
              '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--active-line)' },
              '&.cm-has-selection .cm-activeLine': { backgroundColor: 'transparent' },
              '.cm-cursor': { borderLeftColor: 'var(--accent)' },
              '& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
                backgroundColor: 'var(--selection-inactive)',
              },
              '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused ::selection':
                { backgroundColor: 'var(--selection)' },
              '.cm-execution-preview': {
                backgroundColor: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                outline: '1px solid color-mix(in srgb, var(--accent) 60%, transparent)',
                borderRadius: '2px',
              },
              '.cm-tooltip': {
                backgroundColor: 'var(--editor)',
                border: '1px solid var(--border)',
                borderRadius: '4px',
                boxShadow: '0 8px 25px #0005',
              },
            }),
            EditorView.contentAttributes.of({
              'aria-label': 'SQL editor',
              'aria-readonly': String(!!latest.current.readOnly),
              spellcheck: 'false',
            }),
            EditorView.editorAttributes.compute(['selection'], (state) => ({
              class: state.selection.ranges.some((range) => !range.empty) ? 'cm-has-selection' : '',
            })),
            EditorView.updateListener.of((update) => {
              if (update.docChanged) latest.current.onChange(update.state.doc.toString());
              if (update.selectionSet || update.docChanged) {
                dismissSqlCompletion(update.view);
                const selection = update.state.selection.main;
                const line = update.state.doc.lineAt(selection.head);
                latest.current.onCursor(
                  line.number,
                  selection.head - line.from + 1,
                  !selection.empty,
                );
                latest.current.onViewChange?.(savedEditorView(update.view));
              }
            }),
          ],
        }),
    });
    view.current = editor;
    const requested = latest.current.selectionRequest;
    if (requested)
      editor.dispatch({
        selection: {
          anchor: Math.max(0, Math.min(requested.from, editor.state.doc.length)),
          head: Math.max(0, Math.min(requested.to, editor.state.doc.length)),
        },
        scrollIntoView: true,
      });
    const selection = editor.state.selection.main;
    const line = editor.state.doc.lineAt(selection.head);
    latest.current.onCursor(line.number, selection.head - line.from + 1, !selection.empty);
    editor.focus();
    const publishView = () => {
      latest.current.onViewChange?.(savedEditorView(editor));
    };
    let scrollFrame: number | null = null;
    const schedulePublishView = () => {
      if (scrollFrame !== null) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = null;
        if (view.current === editor) publishView();
      });
    };
    editor.scrollDOM.addEventListener('scroll', schedulePublishView);
    if (!requested) {
      const scroll = restored ?? initialView;
      editor.scrollDOM.scrollTop = scroll.scrollTop;
      editor.scrollDOM.scrollLeft = scroll.scrollLeft;
      editor.requestMeasure({
        read: () => scroll,
        write: (value) => {
          if (view.current !== editor) return;
          editor.scrollDOM.scrollTop = value.scrollTop;
          editor.scrollDOM.scrollLeft = value.scrollLeft;
          publishView();
        },
      });
    }
    publishView();
    return () => {
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
      dismissInlineCompletion(editor);
      dismissSqlCompletion(editor);
      closeCompletion(editor);
      publishView();
      latest.current.states.set(latest.current.sessionId, {
        state: editor.state,
        compartment: compartment.current,
        scrollTop: editor.scrollDOM.scrollTop,
        scrollLeft: editor.scrollDOM.scrollLeft,
        callbacks: restored?.callbacks ?? latest,
      });
      editor.scrollDOM.removeEventListener('scroll', schedulePublishView);
      editor.destroy();
      view.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (view.current) refreshInlineConfig(view.current);
  }, [props.inlineCompletion?.enabled, props.inlineCompletion?.scopeKey]);
  useLayoutEffect(() => {
    const editor = view.current,
      requested = props.selectionRequest;
    if (!editor || !requested) return;
    editor.dispatch({
      selection: {
        anchor: Math.max(0, Math.min(requested.from, editor.state.doc.length)),
        head: Math.max(0, Math.min(requested.to, editor.state.doc.length)),
      },
      scrollIntoView: true,
    });
    editor.focus();
  }, [props.selectionRequest]);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const previous = completionSchema.current;
    completionSchema.current = props.schema;
    const incremental =
      previous !== props.schema &&
      ((previous?.catalog && !previous.catalog.complete) ||
        (props.schema?.catalog && !props.schema.catalog.complete));
    const completing =
      incremental && editor.hasFocus && completionStatus(editor.state) === 'active';
    closeCompletion(editor);
    editor.dispatch({
      effects: compartment.current.reconfigure(
        completionExtensions(props.schema, props.personalization),
      ),
    });
    if (completing) startCompletion(editor);
    else if (incremental) resumeSqlCompletion(editor);
    else dismissSqlCompletion(editor);
  }, [props.schema, props.personalization]);
  useImperativeHandle(
    ref,
    () => ({
      dismissCompletion: () => {
        const editor = view.current;
        if (editor) {
          dismissSqlCompletion(editor);
          dismissInlineCompletion(editor);
          closeCompletion(editor);
        }
      },
      execution: (scope) => {
        if (view.current) dismissInlineCompletion(view.current);
        const state = view.current?.state;
        if (!state) return { sql: '', offset: 0 };
        return sqlExecution(state, scope);
      },
      runTargetHint: () => (view.current ? runTargetHint(view.current.state) : null),
      executionOptions: () => {
        if (view.current) dismissInlineCompletion(view.current);
        return sqlExecutionOptions(view.current?.state ?? EditorState.create());
      },
      previewExecution: (execution) => {
        view.current?.dispatch({ effects: executionPreview.of(execution) });
      },
      selectRange: (from, to) => {
        const editor = view.current;
        if (!editor) return;
        const anchor = Math.max(0, Math.min(from, editor.state.doc.length));
        const head = Math.max(0, Math.min(to, editor.state.doc.length));
        editor.dispatch({ selection: { anchor, head }, scrollIntoView: true });
        editor.focus();
      },
      gotoPosition: (line, column) => {
        const editor = view.current;
        if (!editor) return;
        const target = editor.state.doc.line(Math.min(Math.max(1, line), editor.state.doc.lines));
        const anchor = target.from + Math.min(Math.max(0, column - 1), target.length);
        editor.dispatch({ selection: { anchor }, scrollIntoView: true });
        editor.focus();
      },
      clipboardText: () => {
        const state = view.current?.state;
        if (!state) return '';
        const selection = state.selection.main;
        return selection.empty
          ? state.doc.lineAt(selection.head).text + '\n'
          : state.sliceDoc(selection.from, selection.to);
      },
      cutToClipboard: async (write) => {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return;
        const state = editor.state;
        const selection = state.selection.main;
        const line = state.doc.lineAt(selection.head);
        const from = selection.empty
          ? line.to === state.doc.length && line.from > 0
            ? line.from - 1
            : line.from
          : selection.from;
        const to = selection.empty ? Math.min(line.to + 1, state.doc.length) : selection.to;
        const text = selection.empty ? line.text + '\n' : state.sliceDoc(from, to);
        if (!(await write(text)) || view.current !== editor || editor.state !== state) return;
        editor.dispatch({
          changes: { from, to, insert: '' },
          selection: { anchor: from },
          annotations: isolateHistory.of('full'),
        });
        editor.focus();
      },
      pasteFromClipboard: async (read) => {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return;
        const state = editor.state;
        const selection = state.selection.main;
        const text = await read();
        if (view.current !== editor || editor.state !== state) return;
        editor.dispatch({
          changes: { from: selection.from, to: selection.to, insert: text },
          selection: { anchor: selection.from + text.length },
          annotations: isolateHistory.of('full'),
        });
        editor.focus();
      },
      cut: () => {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return '';
        const selection = editor.state.selection.main;
        const line = editor.state.doc.lineAt(selection.head);
        const from = selection.empty
          ? line.to === editor.state.doc.length && line.from > 0
            ? line.from - 1
            : line.from
          : selection.from;
        const to = selection.empty ? Math.min(line.to + 1, editor.state.doc.length) : selection.to;
        const text = selection.empty ? line.text + '\n' : editor.state.sliceDoc(from, to);
        editor.dispatch({
          changes: { from, to, insert: '' },
          selection: { anchor: from },
          annotations: isolateHistory.of('full'),
        });
        editor.focus();
        return text;
      },
      insert: (value) => {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return;
        const selection = editor.state.selection.main;
        editor.dispatch({
          changes: { from: selection.from, to: selection.to, insert: value },
          selection: { anchor: selection.from + value.length },
        });
        editor.focus();
      },
      focusError: (position) => {
        const editor = view.current;
        if (!editor) return;
        const anchor = Math.min(Math.max(0, position), editor.state.doc.length);
        editor.dispatch({ selection: { anchor }, scrollIntoView: true });
        editor.focus();
      },
      focusExecutionError: (execution, position) => {
        const editor = view.current;
        if (!editor) return;
        const text = editor.state.doc.toString();
        const anchor = sqlExecutionErrorPosition(text, execution, position);
        if (anchor === null) return;
        const from = Math.min(anchor, Math.max(0, editor.state.doc.length - 1));
        const width = (text.codePointAt(from) ?? 0) > 0xffff ? 2 : 1;
        editor.dispatch({
          selection: { anchor },
          scrollIntoView: true,
          effects: sqlServerDiagnostic.of({
            from,
            to: Math.min(from + width, editor.state.doc.length),
            severity: 'error',
            message: 'PostgreSQL reported an error here. See the query output for details.',
          }),
        });
        editor.focus();
      },
      complete: (smart) => {
        if (view.current && !view.current.state.readOnly) {
          view.current.focus();
          startSqlCompletion(view.current, smart);
        }
      },
      symbols: () => {
        const state = view.current?.state;
        if (!state) return [];
        const selection = state.selection.main;
        const declaration = latest.current.declarations?.find(
          (item) => selection.from >= item.from && selection.to <= item.to,
        );
        return declaration ? [declaration.symbol] : resolveSqlSymbols(state, latest.current.schema);
      },
      location: () => {
        const selection = view.current?.state.selection.main;
        return { from: selection?.from ?? 0, to: selection?.to ?? 0 };
      },
      selectionSnapshot: () => {
        const state = view.current?.state;
        if (!state) return null;
        return {
          sessionId: latest.current.sessionId,
          document: state.doc.toString(),
          from: state.selection.main.from,
          to: state.selection.main.to,
        };
      },
      focus: () => {
        view.current?.focus();
      },
      setValue: (value) => {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return;
        editor.dispatch({
          changes: { from: 0, to: editor.state.doc.length, insert: value },
          selection: { anchor: Math.min(editor.state.selection.main.head, value.length) },
          annotations: isolateHistory.of('full'),
        });
        editor.focus();
      },
      command: (action) => {
        const editor = view.current;
        if (!editor) return;
        if (
          editor.state.readOnly &&
          ['replace', 'comment', 'format', 'undo', 'redo'].includes(action)
        )
          return;
        editor.focus();
        if (action === 'find' || action === 'replace') {
          openSearchPanel(editor);
          if (action === 'replace')
            editor.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')?.focus();
        } else if (action === 'comment')
          toggleLineComment({
            state: editor.state,
            dispatch: (transaction) =>
              editor.dispatch(transaction, { annotations: isolateHistory.of('full') }),
          });
        else if (action === 'format') formatEditor(editor);
        else if (action === 'undo') undo(editor);
        else if (action === 'redo') redo(editor);
        else if (action === 'selectAll') selectAll(editor);
        else if (action === 'fold') foldCode(editor);
        else if (action === 'unfold') unfoldCode(editor);
        else if (action === 'foldAll') foldAll(editor);
        else if (action === 'unfoldAll') unfoldAll(editor);
      },
      selection: () => {
        const state = view.current?.state;
        if (!state) return '';
        const selection = state.selection.main;
        return state.sliceDoc(selection.from, selection.to);
      },
    }),
    [],
  );
  return <div className="editor-surface" ref={container} />;
});
