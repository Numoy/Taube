import type { EditorState } from '@codemirror/state';
import type { Preferences } from '../components/preferences';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import { sqlDocumentAnalysis, type StatementRange } from './sqlAnalysis';

export type ExecutionScope = 'statement' | 'all';
export interface SqlExecution {
  sql: string;
  offset: number;
}
export interface RunTargetHint {
  firstLine: number;
  lastLine: number;
  excerpt: string;
  choose: boolean;
}
export function describeRunAction(
  hint: RunTargetHint | null | undefined,
  selected: boolean,
  behavior: Preferences['executionBehavior'],
) {
  let label = 'Run';
  let detail = hint?.excerpt;
  let lines = '';
  if (!selected && behavior === 'script') {
    label = 'Run script';
    detail = 'Entire SQL document';
  } else if (hint === null) {
    label = selected ? 'No SQL selected' : 'No statement';
    const description = selected
      ? 'Select SQL to run.'
      : 'Place the caret inside a statement, select SQL, or use Run all.';
    return { label, lines, description, runnable: false };
  } else if (!selected && behavior === 'ask' && hint?.choose) {
    label = 'Choose SQL…';
    detail = 'Choose which SQL to execute';
  } else {
    if (selected) label = 'Run selection';
    else if (hint) label = 'Run statement';
    if (hint)
      lines =
        hint.firstLine === hint.lastLine
          ? `L${hint.firstLine}`
          : `L${hint.firstLine}–${hint.lastLine}`;
  }
  return {
    label,
    lines,
    description: [label, lines, '⌘Return', detail].filter(Boolean).join(' · '),
    runnable: true,
  };
}

export interface SqlExecutionOptions {
  current: SqlExecution;
  selection: SqlExecution | null;
  candidates: SqlExecution[];
  statements: SqlExecution[];
  script: SqlExecution;
}

export function sqlExecutionErrorPosition(
  doc: string,
  execution: SqlExecution,
  position: number,
): number | null {
  if (
    !Number.isSafeInteger(position) ||
    position < 1 ||
    !Number.isSafeInteger(execution.offset) ||
    execution.offset < 0 ||
    execution.offset > doc.length ||
    doc.slice(execution.offset, execution.offset + execution.sql.length) !== execution.sql
  )
    return null;
  let remaining = position - 1;
  let offset = execution.offset;
  for (const character of execution.sql) {
    if (!remaining) return offset;
    offset += character.length;
    remaining--;
  }
  return remaining ? null : offset;
}

function statementAtCaret(
  state: EditorState,
  ranges: StatementRange[],
): StatementRange | undefined {
  const caret = state.selection.main.head;
  if (!state.doc.length) return undefined;
  const position = Math.min(state.doc.length - 1, caret);
  const end = position + (/\s/.test(state.sliceDoc(position, position + 1)) ? 0 : 1);
  const line = state.doc.lineAt(end);
  const firstNonSpace = line.text.search(/\S/);
  if (firstNonSpace < 0)
    return ranges.findLast((range) => caret >= range.from && caret <= range.to);
  const from = line.from + firstNonSpace;
  const to = Math.max(from, end);
  return ranges.findLast(
    (range) => range.to >= from && (from === to ? range.from <= to : range.from < to),
  );
}

export function sqlExecution(
  state: EditorState,
  scope: ExecutionScope = 'statement',
): SqlExecution {
  if (scope === 'all') return { sql: state.doc.toString(), offset: 0 };
  const selection = state.selection.main;
  if (!selection.empty)
    return { sql: state.sliceDoc(selection.from, selection.to), offset: selection.from };
  const range = statementAtCaret(state, sqlDocumentAnalysis(state).statements);
  return range
    ? { sql: state.sliceDoc(range.from, range.to), offset: range.from }
    : { sql: '', offset: 0 };
}

function enclosingSubqueries(state: EditorState, tree: Tree): StatementRange[] {
  const ranges: StatementRange[] = [];
  if (tree.topNode.name !== 'Script') return ranges;
  const caret = state.selection.main.head;
  for (let node = tree.resolveInner(caret, -1); node.parent; node = node.parent) {
    if (node.name !== 'Parens' || caret <= node.from || caret >= node.to) continue;
    let first = node.firstChild;
    while (first && ['(', 'LineComment', 'BlockComment'].includes(first.name))
      first = first.nextSibling;
    const last = node.lastChild;
    if (
      first?.name === 'Keyword' &&
      /^(SELECT|WITH|VALUES)$/i.test(state.sliceDoc(first.from, first.to)) &&
      last?.name === ')'
    ) {
      ranges.push({ from: first.from, to: last.from });
    }
  }
  return ranges;
}

const hintAnalyses = new WeakMap<EditorState['doc'], ReturnType<typeof sqlDocumentAnalysis>>();

export function runTargetHint(state: EditorState): RunTargetHint | null {
  const selection = state.selection.main;
  let range: StatementRange | undefined = selection;
  let choose = false;
  let excerptStart = selection.from;
  if (selection.empty) {
    let analysis = hintAnalyses.get(state.doc);
    if (!analysis || analysis.tree !== syntaxTree(state)) {
      analysis = sqlDocumentAnalysis(state);
      hintAnalyses.set(state.doc, analysis);
    }
    range = statementAtCaret(state, analysis.statements);
    if (!range) return null;
    excerptStart = range.from;
    choose = analysis.statements.length > 1 || enclosingSubqueries(state, analysis.tree).length > 0;
  } else {
    for (const part of state.doc.iterRange(selection.from, selection.to)) {
      const first = part.search(/\S/);
      if (first >= 0) {
        excerptStart += first;
        break;
      }
      excerptStart += part.length;
    }
    if (excerptStart === selection.to) return null;
  }
  return {
    firstLine: state.doc.lineAt(range.from).number,
    lastLine: state.doc.lineAt(Math.max(range.from, range.to - 1)).number,
    excerpt: state
      .sliceDoc(excerptStart, Math.min(excerptStart + 120, range.to))
      .trim()
      .replace(/\s+/g, ' '),
    choose,
  };
}

export function sqlExecutionOptions(state: EditorState): SqlExecutionOptions {
  const selection = state.selection.main;
  const statements = sqlDocumentAnalysis(state).statements.map((range) => ({
    sql: state.sliceDoc(range.from, range.to),
    offset: range.from,
  }));
  const current = sqlExecution(state);
  const candidates: SqlExecution[] = [];
  if (!selection.empty) candidates.push(current);
  else {
    for (const range of enclosingSubqueries(state, sqlDocumentAnalysis(state).tree)) {
      candidates.push({ sql: state.sliceDoc(range.from, range.to).trimEnd(), offset: range.from });
    }
    if (current.sql) {
      candidates.push(current);
      if (statements.length > 1) candidates.push({ sql: state.doc.toString(), offset: 0 });
    }
  }
  return {
    current,
    selection: selection.empty ? null : current,
    candidates: candidates.filter(
      (candidate, index) =>
        candidates.findIndex(
          (value) => value.offset === candidate.offset && value.sql === candidate.sql,
        ) === index,
    ),
    statements,
    script: { sql: state.doc.toString(), offset: 0 },
  };
}

export function sqlOutline(state: EditorState): { offset: number; label: string }[] {
  return sqlDocumentAnalysis(state).statements.map((range) => ({
    offset: range.from,
    label: state.sliceDoc(range.from, range.to).trim().replace(/\s+/g, ' ').slice(0, 80),
  }));
}
