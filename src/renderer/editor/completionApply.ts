import {
  acceptCompletion,
  pickedCompletion,
  selectedCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import { Transaction, type EditorState } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { tokenName, type SqlScopeModel, type SqlToken } from './completionScope';
import type { TableInfo } from '../../shared/types';
import { identifierSql, quoteIdentifier } from './completionData';

const replaceTail = new WeakSet<EditorView>();
const dotRequests = new WeakMap<EditorView, boolean>();
export const qualifierCompletions = new WeakMap<Completion, Target>();
export const smartRequests = new WeakMap<EditorView, EditorState['doc']>();
const pendingRequests = new WeakMap<EditorView, { doc: EditorState['doc']; head: number }>();

export function dismissSqlCompletion(view: EditorView) {
  pendingRequests.delete(view);
  smartRequests.delete(view);
}

export function resumeSqlCompletion(view: EditorView): boolean {
  const request = pendingRequests.get(view);
  return (
    !!request &&
    view.hasFocus &&
    request.doc === view.state.doc &&
    request.head === view.state.selection.main.head &&
    startCompletion(view)
  );
}

export function acceptSqlCompletion(view: EditorView, replace = false): boolean {
  const pending = pendingRequests.get(view);
  if (replace) replaceTail.add(view);
  try {
    return acceptCompletion(view);
  } finally {
    replaceTail.delete(view);
    smartRequests.delete(view);
    if (pendingRequests.get(view) === pending) pendingRequests.delete(view);
  }
}

export function startSqlCompletion(view: EditorView, smart = false): boolean {
  if (smart) smartRequests.set(view, view.state.doc);
  else smartRequests.delete(view);
  pendingRequests.set(view, { doc: view.state.doc, head: view.state.selection.main.head });
  return startCompletion(view);
}

export function acceptSqlCompletionWithDot(view: EditorView, typed = false): boolean {
  const completion = selectedCompletion(view.state);
  const target = completion && qualifierCompletions.get(completion);
  if (
    !completion ||
    !target ||
    (target.quoted &&
      view.state.sliceDoc(view.state.selection.main.head, target.end).replace(/"$/, '').length > 0)
  )
    return false;
  dotRequests.set(view, typed);
  try {
    return acceptSqlCompletion(view);
  } finally {
    dotRequests.delete(view);
  }
}

export interface Candidate {
  completion: Completion;
  parts?: string[];
  insert?: string;
  arguments?: string;
  dataType?: string;
  priority: number;
  functionName?: string;
  schema?: string;
  routineKind?: string;
  identity?: string;
  learningKey?: string;
  table?: TableInfo;
}

export interface Target {
  from: number;
  to: number;
  end: number;
  prefix: string;
  quoted: boolean;
  selected: boolean;
  qualifiers: string[];
  before: SqlToken[];
}

export function targetAt(context: CompletionContext, model: SqlScopeModel): Target | null {
  const blocked = context.tokenBefore(['String', 'LineComment', 'BlockComment', 'Bits', 'Bytes']);
  if (blocked && blocked.from < context.pos) return null;
  const selection = context.state.selection.main;
  const selected = !selection.empty && context.explicit;
  const pos = selected ? selection.from : context.pos;
  const leaf =
    model.leaves.find(
      (token) => token.from === pos && ['Identifier', 'QuotedIdentifier'].includes(token.kind),
    ) ?? model.leaves.find((token) => token.from < pos && token.to >= pos);
  if (
    !selected &&
    leaf &&
    (leaf.kind.endsWith('Comment') || ['String', 'Bits', 'Bytes'].includes(leaf.kind))
  )
    return null;
  const completable =
    leaf && ['Identifier', 'QuotedIdentifier', 'Keyword', 'Type', 'Builtin'].includes(leaf.kind);
  const quoted = !!completable && leaf.kind === 'QuotedIdentifier' && pos > leaf.from;
  const from = selected ? selection.from : completable ? leaf.from + (quoted ? 1 : 0) : pos;
  const to = selected ? selection.to : context.pos;
  const before = model.leaves.filter(
    (token) =>
      token.to <= (completable && !selected ? leaf.from : from) && !token.kind.endsWith('Comment'),
  );
  const qualifiers: string[] = [];
  for (let at = before.length - 1; before[at]?.text === '.'; at -= 2) {
    const name = tokenName(before[at - 1]);
    if (!name) break;
    qualifiers.unshift(name.name);
  }
  const raw = selected ? '' : context.state.sliceDoc(from, to);
  const prefix = quoted ? raw.replace(/"$/, '').replaceAll('""', '"') : raw;
  if (!context.explicit && !prefix && !qualifiers.length) return null;
  return {
    from,
    to,
    end: completable ? leaf.to : to,
    prefix,
    quoted,
    selected,
    qualifiers,
    before,
  };
}

export function completionApply(
  candidate: Candidate,
  target: Target,
  onAccepted?: () => void,
): Completion['apply'] {
  return (view, completion, from, to) => {
    const tokenEnd = Math.min(view.state.doc.length, to + Math.max(0, target.end - target.to));
    let end = !target.selected && replaceTail.has(view) ? tokenEnd : to;
    let insert =
      candidate.insert ?? candidate.parts?.map(identifierSql).join('.') ?? completion.label;
    if (dotRequests.has(view) && candidate.parts?.length) {
      const partial =
        dotRequests.get(view) &&
        !target.qualifiers.length &&
        candidate.parts.length > 1 &&
        prefixScore(candidate.parts[0], target.prefix) >= 0;
      const parts = partial ? candidate.parts.slice(0, 1) : candidate.parts;
      if (target.quoted) {
        from--;
        insert = [...parts.slice(0, -1).map(identifierSql), quoteIdentifier(parts.at(-1)!)].join(
          '.',
        );
        end = tokenEnd;
      } else {
        insert = parts.map(identifierSql).join('.');
        end = to;
      }
      if (view.state.sliceDoc(end, end + 1) === '.') end++;
      insert += '.';
      view.dispatch({
        changes: { from, to: end, insert },
        selection: { anchor: from + insert.length },
        annotations: [
          pickedCompletion.of(completion),
          Transaction.userEvent.of('input.complete'),
          isolateHistory.of('full'),
        ],
        scrollIntoView: true,
      });
      if (!partial) onAccepted?.();
      startSqlCompletion(view);
      return;
    }
    if (target.quoted && candidate.parts?.length === 1) {
      const suffix = view.state.sliceDoc(end, tokenEnd);
      insert = candidate.parts[0].replaceAll('"', '""') + (suffix.endsWith('"') ? '' : '"');
      if (candidate.arguments !== undefined && suffix.length) {
        insert =
          candidate.parts[0].replaceAll('"', '""') + suffix + (suffix.endsWith('"') ? '' : '"');
        end += suffix.length;
      }
    } else if (target.quoted) {
      from--;
      if (candidate.arguments !== undefined && candidate.parts?.length) {
        const suffix = view.state.sliceDoc(end, tokenEnd);
        insert =
          candidate.parts.slice(0, -1).map(identifierSql).join('.') +
          '."' +
          candidate.parts.at(-1)!.replaceAll('"', '""') +
          suffix +
          (suffix.endsWith('"') ? '' : '"');
        end += suffix.length;
      } else if (view.state.sliceDoc(end, end + 1) === '"') end++;
    }
    if (
      !target.quoted &&
      candidate.arguments !== undefined &&
      candidate.parts?.length &&
      tokenEnd > end
    ) {
      const suffix = view.state.sliceDoc(end, tokenEnd);
      const name = candidate.parts.at(-1)!;
      const rendered = identifierSql(name);
      insert = [
        ...candidate.parts.slice(0, -1).map(identifierSql),
        rendered.startsWith('"') ? quoteIdentifier(name + suffix) : rendered + suffix,
      ].join('.');
      end = tokenEnd;
    }
    let anchor = from + insert.length;
    let head = anchor;
    if (candidate.arguments !== undefined) {
      const after = view.state.sliceDoc(end, Math.min(view.state.doc.length, end + 200));
      const existing = /^\s*\(/.exec(after);
      const countStar =
        candidate.schema === 'pg_catalog' &&
        candidate.routineKind === 'aggregate' &&
        candidate.functionName === 'count' &&
        !candidate.arguments;
      if (existing) {
        anchor += existing[0].length;
        if (!candidate.arguments && !countStar) {
          const close = /^\s*\)/.exec(after.slice(existing[0].length));
          if (close) anchor += close[0].length;
        }
        head = anchor;
      } else {
        insert += countStar ? '(*)' : '()';
        anchor = from + insert.length - (candidate.arguments || countStar ? 1 : 0);
        head = anchor;
        if (countStar) {
          anchor--;
        }
      }
    }
    view.dispatch({
      changes: { from, to: end, insert },
      selection: { anchor, head },
      annotations: [
        pickedCompletion.of(completion),
        Transaction.userEvent.of('input.complete'),
        isolateHistory.of('full'),
      ],
      scrollIntoView: true,
    });
    onAccepted?.();
  };
}

export function prefixScore(label: string, prefix: string): number {
  if (!prefix) return 0;
  const candidate = label.toLocaleLowerCase(),
    input = prefix.toLocaleLowerCase();
  if (candidate === input) return 120;
  if (candidate.startsWith(input)) return 100;
  const part = candidate.split('.').at(-1)!;
  if (part.startsWith(input)) return 80;
  const words = label
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[._\s]+/)
    .filter(Boolean);
  if (
    words
      .map((word) => word[0])
      .join('')
      .toLowerCase()
      .startsWith(input)
  )
    return 60;
  let at = 0;
  for (const character of candidate) if (character === input[at]) at++;
  return at === input.length ? 10 : -1;
}
