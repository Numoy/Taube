import type { ObjectDefinitionTarget, TableInfo } from '../../shared/types';

export type AssistantReference = Pick<ObjectDefinitionTarget, 'schema' | 'name'> &
  ({ kind: 'table'; table?: undefined } | { kind: 'column'; table: string });

const part = /(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{M}\p{N}_$]*)/gu;
const prosePath = new RegExp(`${part.source}(?:\\.${part.source})*`, 'gu');
const codePath = new RegExp(`${part.source}(?:\\s*\\.\\s*${part.source})*`, 'gu');

export function indexAssistantReferences(tables: TableInfo[], complete: boolean) {
  const references = new Map<string, AssistantReference | null>();
  const add = (names: string[], ref: AssistantReference | null) => {
    const key = JSON.stringify(names);
    references.set(key, references.has(key) ? null : ref);
  };
  for (const table of tables) {
    const ref = { kind: 'table', schema: table.schema, name: table.name } as const;
    add([table.schema, table.name], ref);
    if (complete) add([table.name], ref);
    for (const column of table.columns) {
      const ref = {
        kind: 'column',
        schema: table.schema,
        table: table.name,
        name: column.name,
      } as const;
      add([table.schema, table.name, column.name], ref);
      add([table.name, column.name], complete ? ref : null);
      if (complete) add([column.name], ref);
    }
  }
  return references;
}

export function assistantReferenceSpans(
  text: string,
  references: ReturnType<typeof indexAssistantReferences>,
  code: boolean,
) {
  const spans = [];
  const candidate = code && text.startsWith('\\"') ? text.replaceAll('\\"', '"') : text;
  for (const match of candidate.matchAll(code ? codePath : prosePath)) {
    const from = match.index,
      to = from + match[0].length;
    if (code && (from !== 0 || to !== candidate.length)) continue;
    if (
      /[/@.$:"#\p{L}\p{N}_]/u.test(candidate[from - 1] ?? '') ||
      /[/@"$\p{L}\p{N}_]/u.test(candidate[to] ?? '')
    )
      continue;
    const names = Array.from(match[0].matchAll(part), ([name]) =>
      name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name,
    );
    if (!code && names.length < 2) continue;
    const ref = references.get(JSON.stringify(names));
    if (ref) spans.push({ from, to: code ? text.length : to, ref });
  }
  return spans;
}
