import {
  tokenName,
  tokenWord,
  type SchemaIndex,
  type SqlScope,
  type SqlToken,
} from './completionScope';
import {
  commonSqlType,
  inferArgumentType,
  inferExpressionType,
  matchingRoutineCandidates,
  normalizeSqlType,
  resolveRoutineArguments,
  typeCompatibility,
} from './sqlTypeInference';

const comparison = new Set(['=', '<>', '!=', '<', '>', '<=', '>=']);
const separators = new Set(
  'select where having on and or then else when set returning values'.split(' '),
);
const clean = (tokens: SqlToken[]) => tokens.filter((token) => !token.kind.endsWith('Comment'));
const usable = (types: string[]) => [
  ...new Set(types.filter((type) => normalizeSqlType(type) !== null)),
];
function chunks(tokens: SqlToken[]): SqlToken[][] {
  const result: SqlToken[][] = [[]];
  for (const token of tokens) {
    if (token.text === ',') result.push([]);
    else result.at(-1)!.push(token);
  }
  return result;
}
function tailExpression(tokens: SqlToken[]): SqlToken[] {
  let start = 0,
    depth = 0;
  for (let at = 0; at < tokens.length; at++) {
    const word = tokenWord(tokens[at]);
    if (word === 'case') depth++;
    else if (word === 'end') depth = Math.max(0, depth - 1);
    else if (!depth && (separators.has(word) || tokens[at].text === ',')) start = at + 1;
  }
  return tokens.slice(start);
}
function precedingPath(tokens: SqlToken[], at: number): string[] {
  const parts: string[] = [];
  for (let index = at - 1; index >= 0;) {
    const name = tokenName(tokens[index]);
    if (!name) break;
    parts.unshift(name.name);
    if (tokens[index - 1]?.text !== '.') break;
    index -= 2;
  }
  return parts;
}
function caseExpected(
  tokens: SqlToken[],
  position: number,
  scope: SqlScope,
  index: SchemaIndex,
): string[] {
  const stack: number[] = [];
  for (let at = 0; at < tokens.length && tokens[at].from < position; at++) {
    if (tokenWord(tokens[at]) === 'case') stack.push(at);
    else if (tokenWord(tokens[at]) === 'end') stack.pop();
  }
  const start = stack.at(-1);
  if (start === undefined) return [];
  const branches: { kind: string; tokens: SqlToken[]; from: number; to: number }[] = [];
  let current = { kind: 'case', tokens: [] as SqlToken[], from: tokens[start].to, to: Infinity },
    depth = 0;
  for (const token of tokens.slice(start + 1)) {
    const word = tokenWord(token);
    if (word === 'case') depth++;
    if (word === 'end') {
      if (!depth) {
        current.to = token.from;
        break;
      }
      depth--;
    }
    if (depth === 0 && ['when', 'then', 'else'].includes(word)) {
      current.to = token.from;
      branches.push(current);
      current = { kind: word, tokens: [], from: token.to, to: Infinity };
    } else current.tokens.push(token);
  }
  branches.push(current);
  const active = branches.find((branch) => branch.from <= position && branch.to >= position);
  if (active?.kind === 'when') {
    const operand = branches[0]?.tokens ?? [];
    return operand.length ? usable([inferExpressionType(operand, scope, index)]) : ['boolean'];
  }
  if (active?.kind === 'then' || active?.kind === 'else')
    return usable(
      branches
        .filter(
          (branch) =>
            branch !== active && ['then', 'else'].includes(branch.kind) && branch.tokens.length,
        )
        .map((branch) => inferExpressionType(branch.tokens, scope, index)),
    );
  return [];
}
function localExpected(
  tokens: SqlToken[],
  position: number,
  scope: SqlScope,
  index: SchemaIndex,
): string[] {
  const before = tokens.filter((token) => token.to <= position);
  const last = before.at(-1),
    word = tokenWord(last);
  if (comparison.has(last?.text ?? '') || ['like', 'ilike', 'similar'].includes(word))
    return usable([inferExpressionType(tailExpression(before.slice(0, -1)), scope, index)]);
  const between = before.findLastIndex((token) => tokenWord(token) === 'between');
  if (
    between >= 0 &&
    (word === 'between' || word === 'and') &&
    !before.slice(between + 1, -1).some((token) => ['and', 'or'].includes(tokenWord(token)))
  )
    return usable([inferExpressionType(tailExpression(before.slice(0, between)), scope, index)]);
  if (['where', 'having', 'on', 'and', 'or', 'not'].includes(word)) return ['boolean'];
  if (['+', '-', '*', '/', '%', '^', '||'].includes(last?.text ?? '')) {
    const type = inferExpressionType(tailExpression(before.slice(0, -1)), scope, index);
    if (last?.text === '||' || typeCompatibility(type, 'numeric') > 0) return usable([type]);
  }
  return caseExpected(tokens, position, scope, index);
}
function argumentExpected(
  tokens: SqlToken[],
  groupAt: number,
  position: number,
  scope: SqlScope,
  index: SchemaIndex,
): string[] {
  const group = tokens[groupAt],
    parts = chunks(clean(group.children ?? []));
  let slot = 0;
  for (const token of group.children ?? []) if (token.to <= position && token.text === ',') slot++;
  const path = precedingPath(tokens, groupAt);
  const beforeCall = tokens.slice(0, groupAt - (path.length * 2 - 1));
  const call = path.at(-1);
  const operand = beforeCall.at(-1);
  if (call === 'any' || call === 'all' || call === 'some') {
    if (comparison.has(operand?.text ?? '')) {
      const type = inferExpressionType(tailExpression(beforeCall.slice(0, -1)), scope, index);
      return usable([type]).map((type) => type + '[]');
    }
    return [];
  }
  if (tokenWord(tokens[groupAt - 1]) === 'in')
    return usable([
      inferExpressionType(tailExpression(tokens.slice(0, groupAt - 1)), scope, index),
    ]);
  if (!path.length) return [];
  const argumentTypes = parts.map((part, at) =>
    at === slot ? 'expression' : inferArgumentType(part, scope, index),
  );
  const current = parts[slot] ?? [];
  const named = current.findIndex((token) => ['=>', ':='].includes(token.text));
  const candidates = matchingRoutineCandidates(path, [], index, true).flatMap((candidate) => {
    const args = candidate.arguments.filter((argument) => argument.mode !== 'out');
    const assigned = new Set<number>();
    const arranged = Array.from({ length: args.length }, () => 'expression');
    let namedSeen = false,
      currentParameter = -1,
      variadicArray = false;
    for (let at = 0; at < parts.length; at++) {
      const part = parts[at];
      const namedAt = part.findIndex((token) => ['=>', ':='].includes(token.text));
      const parameterName = namedAt >= 0 ? tokenName(part[0])?.name : null;
      if (namedSeen && !parameterName) return [];
      namedSeen ||= !!parameterName;
      const parameterAt = parameterName
        ? args.findIndex((argument) => argument.name === parameterName)
        : Math.min(at, args.length - 1);
      const parameter = args[parameterAt];
      const value = namedAt >= 0 ? part.slice(namedAt + 1) : part;
      const explicitArray = tokenWord(value[0]) === 'variadic';
      if (
        !parameter ||
        (assigned.has(parameterAt) && parameter.mode !== 'variadic') ||
        (explicitArray && (parameter.mode !== 'variadic' || at !== parts.length - 1)) ||
        variadicArray
      )
        return [];
      assigned.add(parameterAt);
      variadicArray ||= explicitArray;
      if (at === slot) currentParameter = parameterAt;
      const actual =
        at === slot
          ? 'expression'
          : inferArgumentType(explicitArray ? value.slice(1) : value, scope, index);
      if (parameter.mode === 'variadic' && !explicitArray && at >= args.length)
        arranged.push(actual);
      else arranged[parameterAt] = actual;
    }
    if (currentParameter < 0) return [];
    const match = resolveRoutineArguments(candidate.routine, arranged, index, true, variadicArray);
    if (!match) return [];
    const argument = args[currentParameter];
    const currentValue = named >= 0 ? current.slice(named + 1) : current;
    const type =
      argument.mode === 'variadic' && tokenWord(currentValue[0]) !== 'variadic'
        ? match.parameterTypes[currentParameter].replace(/\[\]$/, '')
        : match.parameterTypes[currentParameter];
    return [{ type, score: match.score, polymorphic: argument.dataType.startsWith('any') }];
  });
  const best = candidates.filter(
    (candidate) => candidate.score === Math.max(...candidates.map((candidate) => candidate.score)),
  );
  const expected = usable(best.map((candidate) => candidate.type));
  if (expected.length > 1 && best.some((candidate) => candidate.polymorphic)) return [];
  if (expected.length) return expected;
  if (index.routinesByName?.has(call ?? '')) return [];
  if (path.length === 1 || path[0] === 'pg_catalog') {
    if (['coalesce', 'greatest', 'least', 'nullif'].includes(call ?? '')) {
      const other = argumentTypes.filter((_, at) => at !== slot);
      return other.some((type) => normalizeSqlType(type)) ? usable([commonSqlType(other)]) : [];
    }
    if (['lower', 'upper', 'length'].includes(call ?? '')) return slot === 0 ? ['text'] : [];
    if (['trim', 'btrim', 'ltrim', 'rtrim'].includes(call ?? '')) return slot < 2 ? ['text'] : [];
    if (['substring', 'substr'].includes(call ?? ''))
      return slot === 0 ? ['text'] : slot < 3 ? ['integer'] : [];
    if (['sum', 'avg', 'abs'].includes(call ?? '')) return slot === 0 ? ['numeric'] : [];
    if (call === 'round') return slot === 0 ? ['numeric'] : slot === 1 ? ['integer'] : [];
  }
  return [];
}
export function completionExpectedTypes(
  scope: SqlScope | undefined,
  position: number,
  index: SchemaIndex,
): string[] {
  if (!scope) return [];
  const layers: { tokens: SqlToken[]; groupAt?: number }[] = [];
  let tokens = clean(scope.tokens);
  for (;;) {
    const groupAt = tokens.findIndex(
      (token) =>
        token.children &&
        token.from < position &&
        (token.to >= position || !/[)\]}]$/.test(token.text)),
    );
    layers.push({ tokens, groupAt: groupAt < 0 ? undefined : groupAt });
    if (groupAt < 0) break;
    tokens = clean(tokens[groupAt].children!);
  }
  for (let at = layers.length - 1; at >= 0; at--) {
    const layer = layers[at];
    const local = localExpected(layer.tokens, position, scope, index);
    if (local.length) return local;
    if (at > 0) {
      const parent = layers[at - 1];
      const argument = argumentExpected(parent.tokens, parent.groupAt!, position, scope, index);
      if (argument.length) return argument;
    }
  }
  if (tokenWord(scope.tokens[0]) === 'insert') {
    const values = scope.tokens.findIndex((token) => tokenWord(token) === 'values');
    const group = scope.tokens
      .slice(values + 1)
      .find((token) => token.children && token.from < position && token.to >= position);
    if (values >= 0 && group?.children) {
      const slot = group.children.filter(
        (token) => token.to <= position && token.text === ',',
      ).length;
      const names = scope.tokens
        .slice(0, values)
        .find((token) => token.children)
        ?.children?.flatMap((token) => (tokenName(token)?.name ? [tokenName(token)!.name] : []));
      const column = names
        ? scope.relations[0]?.columns.find((column) => column.name === names[slot])
        : scope.relations[0]?.columns[slot];
      return usable([column?.dataType ?? 'expression']);
    }
  }
  if (
    scope.parent &&
    tokenWord(scope.tokens[0]) === 'select' &&
    scope.tokens
      .filter((token) => token.to <= position)
      .every((token) => ['select', 'distinct', 'all'].includes(tokenWord(token)))
  ) {
    const parent = scope.parent;
    const groupAt = parent.tokens.findIndex(
      (token) => token.children && token.from < scope.from && token.to >= scope.to,
    );
    if (groupAt >= 0) {
      const before = parent.tokens.slice(0, groupAt);
      const last = before.at(-1);
      if (comparison.has(last?.text ?? '') || tokenWord(last) === 'in')
        return usable([inferExpressionType(tailExpression(before.slice(0, -1)), parent, index)]);
    }
  }
  return [];
}
