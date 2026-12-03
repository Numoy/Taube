import { Facet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { sqlDocumentAnalysis, type SqlDiagnostic } from './sqlAnalysis';
import type { SchemaInfo } from '../../shared/types';
import { sqlSemanticDiagnostics } from './sqlSemanticDiagnostics';

export const sqlServerDiagnostic = StateEffect.define<SqlDiagnostic>();
export const sqlDiagnosticSchema = Facet.define<SchemaInfo | null, SchemaInfo | null>({
  combine: (values) => values.at(-1) ?? null,
});
const setDiagnostics = StateEffect.define<SqlDiagnostic[]>();
const diagnostics = StateField.define<{ local: SqlDiagnostic[]; server: SqlDiagnostic | null }>({
  create: () => ({ local: [], server: null }),
  update(value, transaction) {
    if (transaction.docChanged) value = { local: [], server: null };
    for (const effect of transaction.effects) {
      if (effect.is(setDiagnostics)) value = { ...value, local: effect.value };
      if (effect.is(sqlServerDiagnostic)) value = { ...value, server: effect.value };
    }
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) =>
      Decoration.set(
        [...value.local, ...(value.server ? [value.server] : [])]
          .filter((item) => item.from < item.to)
          .map((item) =>
            Decoration.mark({
              class: `cm-sql-diagnostic cm-sql-${item.severity}`,
              attributes: { title: item.message, 'aria-label': item.message },
            }).range(item.from, item.to),
          ),
        true,
      ),
    ),
});

export const sqlDiagnostics = [
  diagnostics,
  ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | null = null;
      constructor(readonly view: EditorView) {
        this.schedule();
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.startState.facet(sqlDiagnosticSchema) !== update.state.facet(sqlDiagnosticSchema)
        )
          this.schedule();
      }
      schedule() {
        if (this.timer) clearTimeout(this.timer);
        const document = this.view.state.doc;
        this.timer = setTimeout(() => {
          this.timer = null;
          if (this.view.state.doc !== document || document.length > 1024 * 1024) return;
          const state = this.view.state;
          this.view.dispatch({
            effects: setDiagnostics.of([
              ...sqlDocumentAnalysis(state).diagnostics,
              ...sqlSemanticDiagnostics(state, state.facet(sqlDiagnosticSchema)),
            ]),
          });
        }, 350);
      }
      destroy() {
        if (this.timer) clearTimeout(this.timer);
      }
    },
  ),
  EditorView.baseTheme({
    '.cm-sql-diagnostic': { textDecoration: 'underline wavy', textUnderlineOffset: '4px' },
    '.cm-sql-warning': { textDecorationColor: 'var(--warning, #bb8a37)' },
    '.cm-sql-error': { textDecorationColor: 'var(--danger, #d35f5f)' },
  }),
];
