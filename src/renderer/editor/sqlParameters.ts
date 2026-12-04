export interface SqlParameter {
  name: string;
  from: number;
  to: number;
}
export type ParameterMode = 'value' | 'sql' | 'null';
export interface ParameterBinding {
  mode: ParameterMode;
  text: string;
}

const TOKEN =
  /--[^\n]*|\/\*|'|"(?:[^"]|"")*(?:"|$)|\$(?:[A-Za-z_\u0080-\uffff][A-Za-z_0-9\u0080-\uffff]*)?\$|:([A-Za-z_]\w*)/g;
const PLAIN_STRING = /(?:[^']|'')*'/y;
const ESCAPE_STRING = /(?:[^'\\]|\\[\s\S]|'')*'/y;

function blockCommentEnd(sql: string, from: number): number {
  let depth = 1;
  let at = from;
  while (depth && at < sql.length) {
    if (sql.startsWith('/*', at)) {
      depth++;
      at += 2;
    } else if (sql.startsWith('*/', at)) {
      depth--;
      at += 2;
    } else at++;
  }
  return at;
}

function stringEnd(sql: string, quote: number): number {
  const escaped = /[eE]/.test(sql[quote - 1] ?? '') && !/\w/.test(sql[quote - 2] ?? '');
  const body = escaped ? ESCAPE_STRING : PLAIN_STRING;
  body.lastIndex = quote + 1;
  return body.test(sql) ? body.lastIndex : quote + 1;
}

export function sqlParameters(sql: string): SqlParameter[] {
  const found: SqlParameter[] = [];
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(sql); match; match = TOKEN.exec(sql)) {
    const text = match[0];
    const end = match.index + text.length;
    if (text === '/*') TOKEN.lastIndex = blockCommentEnd(sql, end);
    else if (text === "'") TOKEN.lastIndex = stringEnd(sql, match.index);
    else if (text.startsWith('$')) {
      if (/[\w$\u0080-\uffff]/.test(sql[match.index - 1] ?? '')) continue;
      const close = sql.indexOf(text, end);
      TOKEN.lastIndex = close < 0 ? sql.length : close + text.length;
    } else if (match[1] && !/[\w:$\])"'[.]/.test(sql[match.index - 1] ?? ''))
      found.push({ name: match[1], from: match.index, to: end });
  }
  return found;
}

export function parameterSql(binding: ParameterBinding): string {
  if (binding.mode === 'null') return 'NULL';
  if (binding.mode === 'sql') return binding.text;
  const quoted = binding.text.replaceAll("'", "''");
  return binding.text.includes('\\') ? ` E'${quoted.replaceAll('\\', '\\\\')}'` : `'${quoted}'`;
}

export function bindSqlParameters(sql: string, bindings: Record<string, ParameterBinding>): string {
  return sqlParameters(sql).reduceRight((bound, parameter) => {
    const binding = bindings[parameter.name];
    return binding
      ? bound.slice(0, parameter.from) + parameterSql(binding) + bound.slice(parameter.to)
      : bound;
  }, sql);
}
