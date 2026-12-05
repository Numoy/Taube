import type { EditorState } from '@codemirror/state';
import type { SchemaInfo } from '../../shared/types';
import { tableDetailsLoaded } from '../explorer/catalogCache';
import {
  analyzeSqlScopes,
  clauseAt,
  indexSchema,
  scopeAt,
  tokenName,
  tokenWord,
  visibleRelations,
  type ScopeRelation,
  type SqlScope,
  type SqlToken,
} from './completionScope';
import { sqlDocumentAnalysis, type SqlDiagnostic } from './sqlAnalysis';
import { parseRoutineArguments } from './sqlTypeInference';

const expressionClauses = new Set([
  'select',
  'where',
  'having',
  'on',
  'returning',
  'set',
  'order',
  'group',
]);
const builtinArities: Record<string, [number, number]> = {
  lower: [1, 1],
  upper: [1, 1],
  abs: [1, 1],
  now: [0, 0],
  coalesce: [1, Infinity],
  nullif: [2, 2],
  greatest: [1, Infinity],
  least: [1, Infinity],
};
const outputAlias = (scope: SqlScope, name: string, clause: string) =>
  ['order', 'group'].includes(clause) && scope.outputs.some((output) => output.name === name);
const completeRelation = (relation: ScopeRelation, metadata: SchemaInfo) =>
  relation.kind === 'table' && !!relation.table && tableDetailsLoaded(metadata, relation.table);
const typeContinuations = new Set([
  'precision',
  'varying',
  'with',
  'without',
  'time',
  'zone',
  'character',
  'char',
  'to',
  'year',
  'month',
  'day',
  'hour',
  'minute',
  'second',
]);
function collectCastTokens(leaves: SqlToken[]): Set<number> {
  const skipped = new Set<number>();
  for (let i = 0; i < leaves.length; i++) {
    let j = -1;
    if (leaves[i].text === '::') j = i + 1;
    else if (leaves[i].text === ':' && leaves[i + 1]?.text === ':') {
      j = i + 2;
      i++;
    }
    if (j < 0 || j >= leaves.length) continue;
    if (leaves[j + 1]?.text === '.') {
      skipped.add(j);
      j += 2;
    }
    if (j < leaves.length) {
      skipped.add(j);
      j++;
    }
    while (j < leaves.length) {
      const word = tokenWord(leaves[j]);
      if (typeContinuations.has(word)) {
        skipped.add(j);
        j++;
        continue;
      }
      if (leaves[j].text === '(' || leaves[j].text === '[') {
        const open = leaves[j].text;
        const close = open === '(' ? ')' : ']';
        let depth = 1;
        j++;
        while (j < leaves.length && depth > 0) {
          if (leaves[j].text === open) depth++;
          else if (leaves[j].text === close) depth--;
          skipped.add(j);
          j++;
        }
        continue;
      }
      break;
    }
  }
  return skipped;
}
function isSetAssignmentTarget(leaves: SqlToken[], at: number): boolean {
  const after = leaves[at + 1]?.text;
  let rhsStart = -1;
  if (after === '=') rhsStart = at + 1;
  else {
    let k = at + 1;
    while (k < leaves.length && (leaves[k].text === ',' || tokenName(leaves[k]))) k++;
    if (leaves[k]?.text === ')' && leaves[k + 1]?.text === '=') rhsStart = k + 1;
  }
  if (rhsStart < 0) return false;
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const word = tokenWord(leaves[i]);
    if (leaves[i].text === ')') depth++;
    else if (leaves[i].text === '(') {
      if (depth > 0) depth--;
      continue;
    } else if (depth === 0) {
      if (word === 'set') return true;
      if (leaves[i].text === '=') return false;
      if (['where', 'from', 'returning', 'using'].includes(word)) return false;
    }
  }
  return false;
}

export function sqlSemanticDiagnostics(
  state: EditorState,
  metadata: SchemaInfo | null,
): SqlDiagnostic[] {
  if (!metadata || metadata.catalog?.stale || state.doc.length > 100_000) return [];
  const analysis = sqlDocumentAnalysis(state);
  if (analysis.diagnostics.length) return [];
  const diagnostics: SqlDiagnostic[] = [];
  const index = indexSchema(metadata);
  const add = (token: SqlToken, message: string) => {
    if (diagnostics.length < 100)
      diagnostics.push({ from: token.from, to: token.to, severity: 'warning', message });
  };
  for (const statement of analysis.statements.slice(0, 100)) {
    const model = analyzeSqlScopes(state, statement.from + 1, index);
    const leaves = model.leaves.filter((token) => !token.kind.endsWith('Comment'));
    const castTokens = collectCastTokens(leaves);
    for (const [at, token] of leaves.entries()) {
      const name = tokenName(token);
      const scope = scopeAt(model, token.from);
      if (!name || !scope || !['Identifier', 'QuotedIdentifier', 'Keyword'].includes(token.kind))
        continue;
      const clause = clauseAt(scope, token.from);
      if (!expressionClauses.has(clause)) continue;
      const before = leaves[at - 1],
        after = leaves[at + 1];
      if (
        castTokens.has(at) ||
        tokenWord(before) === 'as' ||
        before?.text === '::' ||
        (before?.text === ':' && leaves[at - 2]?.text === ':') ||
        after?.text === '.' ||
        after?.text === '(' ||
        ['=>', ':='].includes(after?.text ?? '')
      )
        continue;
      if (clause === 'set' && isSetAssignmentTarget(leaves, at)) continue;
      const relations = visibleRelations(scope, token.from);
      if (before?.text === '.') {
        if (
          leaves[at - 3]?.text === '.' ||
          leaves[at - 3]?.text === '::' ||
          (leaves[at - 3]?.text === ':' && leaves[at - 4]?.text === ':')
        )
          continue;
        const qualifier = tokenName(leaves[at - 2]);
        const relation = relations.find((relation) => relation.name === qualifier?.name);
        if (
          relation &&
          completeRelation(relation, metadata) &&
          !relation.columns.some((column) => column.name === name.name)
        )
          add(
            token,
            `Column “${name.name}” does not exist on “${relation.name}” in the loaded schema.`,
          );
        continue;
      }
      if (
        outputAlias(scope, name.name, clause) ||
        scope.tokens.some((token) => ['using', 'natural'].includes(tokenWord(token)))
      )
        continue;
      if (
        before &&
        (tokenName(before) ||
          before.kind === 'Number' ||
          before.kind === 'String' ||
          before.text === ')')
      )
        continue;
      let current: SqlScope | undefined = scope;
      let matches: ScopeRelation[] = [];
      while (current && !matches.length) {
        matches = current.relations.filter((relation) =>
          relation.columns.some((column) => column.name === name.name),
        );
        current = current.parent;
      }
      if (matches.length > 1)
        add(
          token,
          `Column “${name.name}” is ambiguous. Qualify it with ${matches.map((relation) => `“${relation.name}”`).join(' or ')}.`,
        );
    }
    function inspectCalls(tokens: SqlToken[]) {
      for (const [at, token] of tokens.entries()) {
        if (!token.children) continue;
        inspectCalls(token.children);
        const functionToken = tokens[at - 1],
          name = tokenName(functionToken)?.name;
        if (
          !name ||
          !token.text.endsWith(')') ||
          tokenName(tokens[at - 2]) ||
          token.children.some(
            (token) =>
              ['=>', ':=', '*'].includes(token.text) ||
              ['variadic', 'distinct', 'order', 'from', 'for'].includes(tokenWord(token)),
          )
        )
          continue;
        const scope = scopeAt(model, functionToken.from);
        if (!scope || !expressionClauses.has(clauseAt(scope, functionToken.from))) continue;
        const qualified = tokens[at - 2]?.text === '.';
        const schemaName = qualified ? tokenName(tokens[at - 3])?.name : undefined;
        const path = schemaName ? [schemaName] : ['pg_catalog', ...metadata!.searchPath];
        const routines = (index.routinesByName?.get(name) ?? []).filter(
          (routine) => path.includes(routine.schema) && routine.kind !== 'procedure',
        );
        const children = token.children.filter((token) => !token.kind.endsWith('Comment'));
        const count = children.length
          ? children.filter((token) => token.text === ',').length + 1
          : 0;
        if (children.at(-1)?.text === ',') continue;
        if (
          routines.length &&
          (!metadata!.catalog ||
            metadata!.catalog.complete ||
            routines.every((routine) => metadata!.catalog!.loadedSchemas.includes(routine.schema)))
        ) {
          const possible = routines.some((routine) => {
            const parameters = parseRoutineArguments(routine.arguments).filter(
              (argument) => argument.mode !== 'out',
            );
            return (
              count >=
                parameters.filter((argument) => !argument.optional && argument.mode !== 'variadic')
                  .length &&
              (parameters.at(-1)?.mode === 'variadic' || count <= parameters.length)
            );
          });
          if (!possible)
            add(
              functionToken,
              `No loaded overload of “${name}” accepts ${count} ${count === 1 ? 'argument' : 'arguments'}. Check its signature.`,
            );
        } else if (
          !routines.length &&
          (!metadata!.catalog || metadata!.catalog.complete) &&
          (!qualified || schemaName === 'pg_catalog') &&
          builtinArities[name]
        ) {
          const [minimum, maximum] = builtinArities[name];
          if (count < minimum || count > maximum)
            add(
              functionToken,
              `“${name}” expects ${minimum === maximum ? minimum : `at least ${minimum}`} ${maximum === 1 ? 'argument' : 'arguments'}; this call has ${count}.`,
            );
        }
      }
    }
    inspectCalls(model.tokens);
  }
  return diagnostics
    .sort((a, b) => a.from - b.from)
    .filter(
      (diagnostic, at, all) =>
        at === 0 ||
        diagnostic.from !== all[at - 1].from ||
        diagnostic.message !== all[at - 1].message,
    );
}
