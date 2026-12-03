import type { ForeignKeyInfo, GridFilter, SchemaInfo, StatementResult } from '../../shared/types';
import type { GridDisplayRow, GridDraft } from './gridDrafts';

export interface RelatedRecordRequest {
  originSessionId: string;
  origin: { schema: string; table: string; row: number };
  direction: 'referenced' | 'referencing';
  target: { schema: string; table: string };
  filters: { column: string; value: string }[];
  title: string;
}

export interface RelatedRecordChoice {
  id: string;
  label: string;
  detail: string;
  direction: RelatedRecordRequest['direction'];
  sourceColumns: number[];
  unavailable: string | null;
  request: RelatedRecordRequest | null;
}

export function relatedRecordChoices(
  statement: StatementResult,
  row: GridDisplayRow,
  draft: GridDraft,
  schema: SchemaInfo | null | undefined,
  originSessionId: string,
): RelatedRecordChoice[] {
  const descriptor = statement.edit;
  if (!descriptor || descriptor.columns.length !== statement.columns.length || !schema?.foreignKeys)
    return [];
  const choices: RelatedRecordChoice[] = [];
  const seen = new Set<string>();
  function add(key: ForeignKeyInfo, direction: RelatedRecordRequest['direction']) {
    const incoming = direction === 'referencing';
    const sourceNames = incoming ? key.referencedColumns : key.columns;
    const targetNames = incoming ? key.columns : key.referencedColumns;
    if (
      !sourceNames.length ||
      sourceNames.length !== targetNames.length ||
      new Set(sourceNames).size !== sourceNames.length ||
      new Set(targetNames).size !== targetNames.length
    )
      return;
    const target = incoming
      ? { schema: key.schema, table: key.table }
      : { schema: key.referencedSchema, table: key.referencedTable };
    const id = JSON.stringify([direction, target, sourceNames, targetNames]);
    if (seen.has(id)) return;
    seen.add(id);
    const sourceColumns = sourceNames.map((name) =>
      descriptor!.columns.filter((column) => column.name === name).length === 1
        ? descriptor!.columns.findIndex((column) => column.name === name)
        : -1,
    );
    let unavailable: string | null = row.deleted
      ? 'Revert this row deletion before browsing its relationships.'
      : row.inserted || row.sourceIndex === null
        ? 'Submit this new row before browsing its relationships.'
        : sourceColumns.some((column) => column < 0)
          ? `Include ${sourceNames.join(', ')} in the result to browse this relationship.`
          : null;
    const filters: RelatedRecordRequest['filters'] = [];
    if (!unavailable)
      for (const [index, column] of sourceColumns.entries()) {
        if (draft.updated[row.sourceIndex!]?.[column]) {
          unavailable = 'Submit or revert changes to the relationship columns first.';
          break;
        }
        const value = statement.rows[row.sourceIndex!]?.[column];
        if (value == null) {
          unavailable = 'This relationship has a NULL key and does not identify related rows.';
          break;
        }
        if (
          typeof value !== 'string' &&
          typeof value !== 'boolean' &&
          !(typeof value === 'number' && Number.isFinite(value))
        ) {
          unavailable = 'This key type cannot be used for related-row navigation.';
          break;
        }
        if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
          unavailable = 'This numeric key cannot be represented precisely.';
          break;
        }
        filters.push({ column: targetNames[index], value: String(value) });
      }
    const label = `${target.schema}.${target.table}`;
    choices.push({
      id,
      label,
      detail: `${sourceNames.join(', ')} → ${targetNames.join(', ')}`,
      direction,
      sourceColumns,
      unavailable,
      request: unavailable
        ? null
        : {
            originSessionId,
            origin: { schema: descriptor!.schema, table: descriptor!.table, row: row.sourceIndex! },
            direction,
            target,
            filters,
            title: `${label} · ${incoming ? 'referencing' : 'referenced'} rows`,
          },
    });
  }
  for (const key of schema.foreignKeys) {
    if (key.schema === descriptor.schema && key.table === descriptor.table) add(key, 'referenced');
    if (key.referencedSchema === descriptor.schema && key.referencedTable === descriptor.table)
      add(key, 'referencing');
  }
  return choices;
}

export function relatedRecordFilters(
  request: RelatedRecordRequest,
  statement: StatementResult,
): GridFilter[] {
  const descriptor = statement.edit;
  if (
    !statement.page ||
    !descriptor ||
    descriptor.schema !== request.target.schema ||
    descriptor.table !== request.target.table ||
    descriptor.columns.length !== statement.columns.length
  )
    throw new Error(
      'The related table does not expose a safe database filter. Open it directly to inspect its rows.',
    );
  if (
    !request.filters.length ||
    new Set(request.filters.map((filter) => filter.column)).size !== request.filters.length
  )
    throw new Error(
      'The relationship has no unambiguous key mapping. Refresh the schema and try again.',
    );
  return request.filters.map((filter) => {
    const columns = descriptor.columns.flatMap((column, index) =>
      column.name === filter.column ? [index] : [],
    );
    if (columns.length !== 1)
      throw new Error(
        `The related column ${filter.column} is unavailable. Refresh the schema and try again.`,
      );
    return { column: columns[0], operator: 'eq', value: filter.value };
  });
}

export function relatedQuerySql(request: RelatedRecordRequest): string {
  const quoteIdentifier = (value: string) => {
    if (!value || value.includes('\0'))
      throw new Error('The relationship contains an invalid PostgreSQL identifier.');
    return `"${value.replace(/"/g, '""')}"`;
  };
  const quoteValue = (value: string) => {
    if (value.includes('\0')) throw new Error('PostgreSQL key values cannot contain a zero byte.');
    return `E'${Array.from(value, (character) => (character === '\\' ? '\\\\' : character === "'" ? "''" : character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}` : character)).join('')}'`;
  };
  if (
    !request.filters.length ||
    new Set(request.filters.map((filter) => filter.column)).size !== request.filters.length
  )
    throw new Error('The relationship has no unambiguous key mapping.');
  return `SELECT *\nFROM ${quoteIdentifier(request.target.schema)}.${quoteIdentifier(request.target.table)}\nWHERE ${request.filters.map((filter) => `${quoteIdentifier(filter.column)} = ${quoteValue(filter.value)}`).join('\n  AND ')};`;
}
