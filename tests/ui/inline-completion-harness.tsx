import { createRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Editor, type EditorHandle, type EditorSession } from '../../src/renderer/editor/Editor';
import type {
  InlineCompletionConfig,
  InlineCompletionStatus,
} from '../../src/renderer/editor/inlineCompletion';
import type { SchemaInfo } from '../../src/shared/types';

export interface InlineHarness {
  requests: { document: string; caret: number; requestId: string }[];
  cancels: string[];
  statuses: InlineCompletionStatus[];
  executed: string[];
  value: string;
  resolve(text: string | null, index?: number): void;
  reject(message: string, index?: number): void;
  scope(value: string): void;
  enabled(value: boolean): void;
  tab(value: string, document: string): void;
  complete(): void;
  closePopup(): Promise<void>;
  location(): { from: number; to: number };
  select(from: number, to: number): void;
  clipboard(): string;
  run(): void;
}

export function mountInlineHarness(
  document = 'SELECT',
  schema: SchemaInfo | null = null,
): InlineHarness {
  for (const child of window.document.body.children)
    if (child instanceof HTMLElement) child.style.display = 'none';
  const container = window.document.createElement('div');
  container.style.cssText =
    'position:fixed;inset:0;background:#17191e;color:#e5e8ed;--text:#e5e8ed;--muted:#9aa0aa;--accent:#a8bfff;--editor:#17191e;--border:#444;';
  window.document.body.append(container);
  const root = createRoot(container),
    ref = createRef<EditorHandle>(),
    states = new Map<string, EditorSession>();
  const waiters: { resolve(text: string | null): void; reject(error: Error): void }[] = [];
  let scopeKey = 'project/source/schema/model',
    enabled = true,
    tab = 'first',
    currentDocument = document;
  const config = (): InlineCompletionConfig => ({
    enabled,
    scopeKey: `${scopeKey}/${tab}`,
    request: (document, caret, requestId) => {
      harness.requests.push({ document, caret, requestId });
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    cancel: (requestId) => {
      harness.cancels.push(requestId);
    },
    onStatus: (status) => {
      harness.statuses.push(status);
    },
  });
  const render = () =>
    flushSync(() =>
      root.render(
        <Editor
          key={tab}
          ref={ref}
          initialValue={currentDocument}
          sessionId={tab}
          states={states}
          schema={schema}
          inlineCompletion={config()}
          onChange={(value) => {
            harness.value = value;
            currentDocument = value;
          }}
          onRun={() => harness.run()}
          onCursor={() => {}}
        />,
      ),
    );
  const harness: InlineHarness = {
    requests: [],
    cancels: [],
    statuses: [],
    executed: [],
    value: document,
    resolve: (text, index = waiters.length - 1) => waiters[index].resolve(text),
    reject: (message, index = waiters.length - 1) => waiters[index].reject(new Error(message)),
    scope: (value) => {
      scopeKey = value;
      render();
    },
    enabled: (value) => {
      enabled = value;
      render();
    },
    tab: (value, document) => {
      tab = value;
      currentDocument = document;
      harness.value = document;
      render();
    },
    complete: () => ref.current?.complete(),
    closePopup: async () => {
      const { EditorView } = await import('@codemirror/view');
      const { closeCompletion } = await import('@codemirror/autocomplete');
      const element = container.querySelector('.cm-content');
      const view = element && EditorView.findFromDOM(element as HTMLElement);
      if (view) closeCompletion(view);
    },
    location: () => ref.current?.location() ?? { from: 0, to: 0 },
    select: (from, to) => ref.current?.selectRange(from, to),
    clipboard: () => ref.current?.clipboardText() ?? '',
    run: () => {
      harness.executed.push(ref.current?.execution('all').sql ?? '');
    },
  };
  render();
  return harness;
}
