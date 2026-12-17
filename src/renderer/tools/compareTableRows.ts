import type { StatementResult } from '../../shared/types';
import type { SchemaTable } from '../../shared/schemaDesign';

export type RowDifference = {
  key: string;
  kind: 'Source only' | 'Target only' | 'Changed';
  source?: unknown[];
  target?: unknown[];
};

export function comparisonKeys(source: SchemaTable, target: SchemaTable) {
  const available = new Set(target.columns.map((column) => column.name));
  const names = source.columns.map((column) => column.name).filter((name) => available.has(name));
  const primary = source.constraints.find((key) => key.kind === 'p')?.columns ?? [];
  const keys = names.map((name) => [name]);
  if (primary.length && primary.every((name) => names.includes(name))) {
    return [primary, ...keys.filter((key) => primary.length !== 1 || key[0] !== primary[0])];
  }
  return keys;
}

export function compareRows(source: StatementResult, target: StatementResult, key: string[]) {
  if (source.truncated || target.truncated) throw new Error('Cannot compare partial results.');
  const targetNames = new Map(target.columns.map((column, index) => [column.name, index]));
  const sourceNames = new Set(source.columns.map((column) => column.name));
  const columns = source.columns.flatMap(({ name }, index) => {
    const other = targetNames.get(name);
    return other === undefined ? [] : [{ name, source: index, target: other }];
  });
  const excluded = [
    ...source.columns.filter((column) => !targetNames.has(column.name)),
    ...target.columns.filter((column) => !sourceNames.has(column.name)),
  ].map((column) => column.name);
  if (!key.length || key.some((name) => !sourceNames.has(name) || !targetNames.has(name)))
    throw new Error('The key changed. Refresh the schema comparison.');
  function indexRows(result: StatementResult, label: string) {
    const indices = key.map((name) => result.columns.findIndex((column) => column.name === name));
    const indexed = new Map<string, unknown[]>();
    for (const row of result.rows) {
      const values = indices.map((index) => row[index]);
      if (values.some((value) => value == null))
        throw new Error(label + ' has a NULL key. Choose a non-null key.');
      const id = JSON.stringify(values);
      if (indexed.has(id)) throw new Error(label + ' has duplicate keys. Choose a unique key.');
      indexed.set(id, row);
    }
    return indexed;
  }
  const left = indexRows(source, 'Source');
  const right = indexRows(target, 'Target');
  const differences: RowDifference[] = [];
  let identical = 0;
  for (const [id, row] of left) {
    const other = right.get(id);
    if (!other) differences.push({ key: id, kind: 'Source only', source: row });
    else if (columns.some((col) => row[col.source] !== other[col.target]))
      differences.push({ key: id, kind: 'Changed', source: row, target: other });
    else identical++;
  }
  for (const [id, row] of right)
    if (!left.has(id)) differences.push({ key: id, kind: 'Target only', target: row });
  differences.sort((a, b) => a.key.localeCompare(b.key));
  return { columns, excluded, identical, differences };
}
