import { completionStatus, CompletionContext } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { StateEffect, Transaction, type EditorState } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import './inline-completion.css';

export type InlineCompletionStatus = 'idle' | 'thinking' | 'suggestion' | 'error';
export interface InlineCompletionConfig {
  enabled: boolean;
  scopeKey: string;
  request(document: string, caret: number, requestId: string): Promise<string | null>;
  cancel(requestId: string): void | Promise<unknown>;
  onStatus?(status: InlineCompletionStatus, message?: string): void;
}

const refreshInlineCompletion = StateEffect.define<null>();
const controllers = new WeakMap<EditorView, InlineController>();

export function normalizeInlineSuggestion(
  text: string | null,
  document: string,
  caret: number,
): string | null {
  if (
    !text ||
    text.length > 1_200 ||
    text.split('\n').length > 12 ||
    [...text].some(
      (character) =>
        (character.charCodeAt(0) < 32 && !['\t', '\n', '\r'].includes(character)) ||
        character.charCodeAt(0) === 127,
    ) ||
    /```|^\s*(?:here is|here's|the (?:query|sql)|sure[,!:])/i.test(text)
  )
    return null;
  const prefix = document.slice(0, caret),
    suffix = document.slice(caret);
  const meaningfulPrefix = prefix.trim();
  if (meaningfulPrefix.length >= 8 && text.trimStart().startsWith(meaningfulPrefix)) return null;
  let insert = text.replaceAll('\r\n', '\n');
  for (let length = Math.min(insert.length, suffix.length); length > 0; length--) {
    const overlap = insert.slice(-length);
    if (overlap.trim() && suffix.startsWith(overlap)) {
      insert = insert.slice(0, -length);
      break;
    }
  }
  return insert.trim() ? insert : null;
}

export function inlineTypingTransaction(transaction: Transaction): boolean {
  if (
    !transaction.docChanged ||
    transaction.startState.selection.ranges.length !== 1 ||
    !transaction.startState.selection.main.empty
  )
    return false;
  const event = transaction.annotation(Transaction.userEvent);
  if (event === 'input.type') return true;
  if (event !== 'input') return false;
  let newline = false,
    other = false;
  transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    if (from !== to || !/^\n[\t ]*$/.test(inserted.toString())) other = true;
    else newline = true;
  });
  return newline && !other;
}

export function inlineContextAllowed(state: EditorState): boolean {
  const selection = state.selection.main;
  if (
    state.readOnly ||
    state.selection.ranges.length !== 1 ||
    !selection.empty ||
    state.doc.length > 100_000 ||
    state.sliceDoc(0, selection.head).trim().length < 3
  )
    return false;
  const blocked = new CompletionContext(state, selection.head, false).tokenBefore([
    'String',
    'LineComment',
    'BlockComment',
    'Bits',
    'Bytes',
    'QuotedIdentifier',
  ]);
  return !blocked || blocked.to < selection.head;
}

class InlineSuggestionWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: InlineSuggestionWidget) {
    return other.text === this.text;
  }
  get lineBreaks() {
    return this.text.split('\n').length - 1;
  }
  toDOM() {
    const element = document.createElement('span');
    element.className = 'cm-ai-suggestion';
    element.setAttribute('aria-hidden', 'true');
    element.setAttribute('contenteditable', 'false');
    element.textContent = this.text;
    const hint = document.createElement('span');
    hint.className = 'cm-ai-suggestion-hint';
    hint.textContent = 'AI · Tab';
    element.append(hint);
    return element;
  }
}

interface InlineSnapshot {
  document: string;
  caret: number;
  scopeKey: string;
  requestId: string;
  config: InlineCompletionConfig;
}

class InlineController {
  decorations: DecorationSet = Decoration.none;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: InlineSnapshot | null = null;
  private suggestion: { snapshot: InlineSnapshot; text: string } | null = null;
  private disposed = false;
  private status: InlineCompletionStatus = 'idle';
  private scopeKey: string | undefined;
  private enabled = false;
  private composing = false;

  constructor(
    readonly view: EditorView,
    readonly config: () => InlineCompletionConfig | undefined,
  ) {
    controllers.set(view, this);
    this.scopeKey = config()?.scopeKey;
    this.enabled = !!config()?.enabled;
  }

  private report(status: InlineCompletionStatus, message?: string) {
    if (this.status === status && !message) return;
    this.status = status;
    this.config()?.onStatus?.(status, message);
  }

  private current(snapshot: InlineSnapshot): boolean {
    const config = this.config(),
      state = this.view.state;
    return (
      !this.disposed &&
      !!config?.enabled &&
      config.scopeKey === snapshot.scopeKey &&
      this.view.hasFocus &&
      !this.composing &&
      !this.view.compositionStarted &&
      inlineContextAllowed(state) &&
      state.doc.toString() === snapshot.document &&
      state.selection.main.head === snapshot.caret
    );
  }

  invalidate() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending) {
      const { config, requestId } = this.pending;
      this.pending = null;
      try {
        void Promise.resolve(config.cancel(requestId)).catch(() => {});
      } catch {
        this.pending = null;
      }
    }
    this.suggestion = null;
    this.decorations = Decoration.none;
    this.report('idle');
  }

  dismiss() {
    this.invalidate();
    if (!this.disposed) this.view.dispatch({ effects: refreshInlineCompletion.of(null) });
  }

  composition(active: boolean) {
    this.composing = active;
    this.dismiss();
  }

  update(update: ViewUpdate) {
    const config = this.config();
    const changedScope = config?.scopeKey !== this.scopeKey || !!config?.enabled !== this.enabled;
    this.scopeKey = config?.scopeKey;
    this.enabled = !!config?.enabled;
    if (
      changedScope ||
      update.docChanged ||
      update.selectionSet ||
      (update.focusChanged && !this.view.hasFocus)
    )
      this.invalidate();
    if (!changedScope && update.docChanged && update.transactions.some(inlineTypingTransaction))
      this.schedule();
    this.render();
  }

  private schedule() {
    const config = this.config(),
      state = this.view.state;
    if (
      !config?.enabled ||
      !this.view.hasFocus ||
      this.composing ||
      this.view.compositionStarted ||
      !inlineContextAllowed(state)
    )
      return;
    const snapshot: InlineSnapshot = {
      document: state.doc.toString(),
      caret: state.selection.main.head,
      scopeKey: config.scopeKey,
      requestId: crypto.randomUUID(),
      config,
    };
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.request(snapshot);
    }, 400);
  }

  private async request(snapshot: InlineSnapshot) {
    if (!this.current(snapshot)) return;
    this.pending = snapshot;
    this.report('thinking');
    try {
      const text = normalizeInlineSuggestion(
        await snapshot.config.request(snapshot.document, snapshot.caret, snapshot.requestId),
        snapshot.document,
        snapshot.caret,
      );
      if (this.pending !== snapshot || !this.current(snapshot)) return;
      this.pending = null;
      this.suggestion = text ? { snapshot, text } : null;
      if (!text) this.report('idle');
      this.view.dispatch({ effects: refreshInlineCompletion.of(null) });
    } catch (error) {
      if (this.pending !== snapshot || !this.current(snapshot)) return;
      this.pending = null;
      this.report(
        'error',
        error instanceof Error ? error.message : 'AI completion is unavailable.',
      );
    }
  }

  private render() {
    const suggestion = this.suggestion;
    const visible =
      suggestion && this.current(suggestion.snapshot) && completionStatus(this.view.state) === null;
    this.decorations = visible
      ? Decoration.set([
          Decoration.widget({ widget: new InlineSuggestionWidget(suggestion.text), side: 1 }).range(
            suggestion.snapshot.caret,
          ),
        ])
      : Decoration.none;
    if (suggestion) this.report(visible ? 'suggestion' : 'idle');
  }

  accept(): boolean {
    const suggestion = this.suggestion;
    if (
      !suggestion ||
      !this.current(suggestion.snapshot) ||
      completionStatus(this.view.state) !== null
    )
      return false;
    const { caret } = suggestion.snapshot,
      text = suggestion.text;
    this.invalidate();
    this.view.dispatch({
      changes: { from: caret, insert: text },
      selection: { anchor: caret + text.length },
      annotations: [Transaction.userEvent.of('input.complete.ai'), isolateHistory.of('full')],
      scrollIntoView: true,
    });
    return true;
  }

  destroy() {
    this.disposed = true;
    this.invalidate();
    controllers.delete(this.view);
  }
}

export function inlineCompletionExtension(config: () => InlineCompletionConfig | undefined) {
  return ViewPlugin.define((view) => new InlineController(view, config), {
    decorations: (value) => value.decorations,
    eventHandlers: {
      compositionstart() {
        this.composition(true);
      },
      compositionend() {
        this.composition(false);
      },
      blur() {
        this.dismiss();
      },
    },
  });
}

export function refreshInlineConfig(view: EditorView) {
  view.dispatch({ effects: refreshInlineCompletion.of(null) });
}
export function dismissInlineCompletion(view: EditorView) {
  controllers.get(view)?.dismiss();
}
export function acceptInlineCompletion(view: EditorView): boolean {
  return controllers.get(view)?.accept() ?? false;
}
