import {
  EditorSelection,
  Transaction,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { format } from 'sql-formatter';

export function formatSql(value: string): string {
  return value.trim()
    ? format(value, {
        language: 'postgresql',
        keywordCase: 'upper',
        tabWidth: 2,
        linesBetweenQueries: 1,
      })
    : value;
}

export function sqlFormatTransaction(state: EditorState): TransactionSpec | null {
  const selection = state.selection.main;
  const from = selection.empty ? 0 : selection.from;
  const to = selection.empty ? state.doc.length : selection.to;
  const original = state.sliceDoc(from, to);
  const formatted = formatSql(original);
  if (original === formatted) return null;
  const formattedSelection = selection.empty
    ? EditorSelection.cursor(Math.min(selection.head, formatted.length))
    : EditorSelection.range(
        selection.anchor <= selection.head ? from : from + formatted.length,
        selection.anchor <= selection.head ? from + formatted.length : from,
      );
  return {
    changes: { from, to, insert: formatted },
    selection: formattedSelection,
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.format')],
    scrollIntoView: true,
  };
}
