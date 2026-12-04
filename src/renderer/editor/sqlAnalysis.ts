import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

export interface StatementRange {
  from: number;
  to: number;
}
export interface SqlDiagnostic extends StatementRange {
  message: string;
  severity: 'warning' | 'error';
}
export interface SqlDocumentAnalysis {
  tree: Tree;
  statements: StatementRange[];
  diagnostics: SqlDiagnostic[];
}
const documents = new WeakMap<EditorState, SqlDocumentAnalysis>();

const DOLLAR_DELIMITER = /\$(?:[a-zA-Z_\u0080-\uffff][a-zA-Z_0-9\u0080-\uffff]*)?\$/y;
const IDENTIFIER_TOKEN = /[a-zA-Z_\u0080-\uffff][a-zA-Z_0-9$\u0080-\uffff]*/y;

export function sqlLexicalDiagnostics(doc: string): SqlDiagnostic[] {
  const diagnostics: SqlDiagnostic[] = [];
  const brackets: { character: string; from: number }[] = [];
  const add = (from: number, message: string) => {
    const width = (doc.codePointAt(from) ?? 0) > 0xffff ? 2 : 1;
    diagnostics.push({
      from,
      to: Math.min(doc.length, from + width),
      message,
      severity: 'warning',
    });
  };
  for (let at = 0; at < doc.length && diagnostics.length < 100; at++) {
    const start = at;
    if (doc.startsWith('--', at)) {
      const end = doc.indexOf('\n', at);
      at = end < 0 ? doc.length : end;
      continue;
    }
    if (doc.startsWith('/*', at)) {
      let depth = 1;
      at += 2;
      while (at < doc.length && depth) {
        if (doc.startsWith('/*', at)) {
          depth++;
          at += 2;
        } else if (doc.startsWith('*/', at)) {
          depth--;
          at += 2;
        } else at++;
      }
      if (depth) add(start, 'Unterminated block comment. Add */.');
      at--;
      continue;
    }
    if (doc[at] === "'" || doc[at] === '"') {
      const quote = doc[at];
      const escape =
        quote === "'" &&
        /[eE]/.test(doc[at - 1] ?? '') &&
        (at < 2 || !/[\w$\u0080-\uffff]/.test(doc[at - 2]));
      let closed = false;
      while (++at < doc.length) {
        if (escape && doc[at] === '\\') {
          at++;
          continue;
        }
        if (doc[at] !== quote) continue;
        if (doc[at + 1] === quote) {
          at++;
          continue;
        }
        closed = true;
        break;
      }
      if (!closed)
        add(
          start,
          quote === "'" ? 'Unterminated string literal.' : 'Unterminated quoted identifier.',
        );
      continue;
    }
    if (doc[at] === '$' && (at === 0 || !/[\w$\u0080-\uffff]/.test(doc[at - 1]))) {
      DOLLAR_DELIMITER.lastIndex = at;
      const delimiter = DOLLAR_DELIMITER.exec(doc)?.[0];
      if (delimiter) {
        const end = doc.indexOf(delimiter, at + delimiter.length);
        if (end < 0) {
          add(at, `Unterminated dollar-quoted string. Add ${delimiter}.`);
          break;
        }
        at = end + delimiter.length - 1;
        continue;
      }
    }
    if ('(['.includes(doc[at])) brackets.push({ character: doc[at], from: at });
    else if (')]'.includes(doc[at])) {
      const opening = brackets.at(-1);
      if (opening?.character === (doc[at] === ')' ? '(' : '[')) brackets.pop();
      else add(at, `Unexpected closing ${doc[at]}.`);
    }
  }
  for (const bracket of brackets.slice(0, 100 - diagnostics.length))
    add(
      bracket.from,
      `Unclosed ${bracket.character}. Add ${bracket.character === '(' ? ')' : ']'}.`,
    );
  return diagnostics.sort((a, b) => a.from - b.from);
}

function scannedStatements(doc: string): StatementRange[] {
  const statements: StatementRange[] = [];
  let from = -1;
  let position = 0;
  let pendingBegin = false;
  let atomicDepth = 0;
  let caseDepth = 0;
  while (position < doc.length) {
    const character = doc[position];
    if (/\s/.test(character)) {
      position++;
      continue;
    }
    if (doc.startsWith('--', position)) {
      const end = doc.indexOf('\n', position + 2);
      position = end < 0 ? doc.length : end + 1;
      continue;
    }
    if (doc.startsWith('/*', position)) {
      let depth = 1;
      position += 2;
      while (position < doc.length && depth) {
        if (doc.startsWith('/*', position)) {
          depth++;
          position += 2;
        } else if (doc.startsWith('*/', position)) {
          depth--;
          position += 2;
        } else position++;
      }
      continue;
    }
    if (character === ';') {
      pendingBegin = false;
      if (atomicDepth) {
        position++;
        continue;
      }
      if (from >= 0) statements.push({ from, to: position + 1 });
      from = -1;
      position++;
      continue;
    }
    if (from < 0) from = position;
    if (/[a-zA-Z_\u0080-\uffff]/.test(character)) {
      IDENTIFIER_TOKEN.lastIndex = position;
      const token = IDENTIFIER_TOKEN.exec(doc)![0];
      const keyword = token.toUpperCase();
      if (pendingBegin && keyword === 'ATOMIC') atomicDepth++;
      else if (atomicDepth && keyword === 'CASE') caseDepth++;
      else if (atomicDepth && keyword === 'END') {
        if (caseDepth) caseDepth--;
        else atomicDepth--;
      }
      pendingBegin = keyword === 'BEGIN';
      position += token.length;
      continue;
    }
    pendingBegin = false;
    if (character === "'" || character === '"') {
      const escapeString =
        character === "'" &&
        position > 0 &&
        /[eE]/.test(doc[position - 1]) &&
        (position < 2 || !/[\w$\u0080-\uffff]/.test(doc[position - 2]));
      position++;
      while (position < doc.length) {
        if (escapeString && doc[position] === '\\') {
          position += 2;
          continue;
        }
        if (doc[position] === character) {
          position++;
          if (doc[position] !== character) break;
        }
        position++;
      }
      continue;
    }
    if (character === '$' && (position === 0 || !/[\w$\u0080-\uffff]/.test(doc[position - 1]))) {
      DOLLAR_DELIMITER.lastIndex = position;
      const delimiter = DOLLAR_DELIMITER.exec(doc)?.[0];
      if (delimiter) {
        const end = doc.indexOf(delimiter, position + delimiter.length);
        position = end < 0 ? doc.length : end + delimiter.length;
        continue;
      }
    }
    position++;
  }
  if (from >= 0) {
    const to = doc.trimEnd().length;
    statements.push({ from, to });
  }
  return statements;
}

function parsedStatementRanges(state: EditorState, tree: Tree | null): StatementRange[] {
  if (!tree || tree.topNode.name !== 'Script') return scannedStatements(state.doc.toString());
  let parserError = false;
  tree.iterate({
    enter: (node) => {
      if (node.type.isError) {
        parserError = true;
        return false;
      }
    },
  });
  if (parserError) return scannedStatements(state.doc.toString());
  const ranges: StatementRange[] = [];
  let atomicBody = false;
  for (let statement = tree.topNode.firstChild; statement; statement = statement.nextSibling) {
    if (statement.name !== 'Statement') continue;
    let executable = false;
    let pendingBegin = false;
    for (let child = statement.firstChild; child; child = child.nextSibling) {
      if (['LineComment', 'BlockComment'].includes(child.name)) continue;
      if (child.name !== ';') executable = true;
      const keyword =
        child.name === 'Keyword' ? state.sliceDoc(child.from, child.to).toUpperCase() : '';
      if (pendingBegin && keyword === 'ATOMIC') atomicBody = true;
      pendingBegin = keyword === 'BEGIN';
    }
    if (executable) ranges.push({ from: statement.from, to: statement.to });
  }
  return atomicBody ? scannedStatements(state.doc.toString()) : ranges;
}

export function sqlDocumentAnalysis(state: EditorState): SqlDocumentAnalysis {
  const cached = documents.get(state);
  if (cached) return cached;
  const parsed = ensureSyntaxTree(state, state.doc.length, 100);
  const analysis = {
    tree: parsed ?? syntaxTree(state),
    statements: parsedStatementRanges(state, parsed),
    diagnostics: sqlLexicalDiagnostics(state.doc.toString()),
  };
  if (parsed) documents.set(state, analysis);
  return analysis;
}

export function sqlStatementNode(state: EditorState, position: number): SyntaxNode | null {
  const tree = sqlDocumentAnalysis(state).tree;
  let statement: SyntaxNode | null = tree.resolveInner(position, -1);
  while (statement && statement.name !== 'Statement') statement = statement.parent;
  if (!statement)
    for (let child = tree.topNode.firstChild; child; child = child.nextSibling) {
      if (
        child.name === 'Statement' &&
        child.to <= position &&
        /^\s*$/.test(state.sliceDoc(child.to, position)) &&
        !state.sliceDoc(child.from, child.to).trimEnd().endsWith(';')
      )
        statement = child;
    }
  return !statement ||
    (position > statement.to && !/^\s*$/.test(state.sliceDoc(statement.to, position)))
    ? null
    : statement;
}
