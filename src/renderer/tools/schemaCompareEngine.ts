import type { SchemaColumn, SchemaIndex, SchemaSnapshot } from '../../shared/schemaDesign';
import { normalizeSqlType } from '../editor/sqlTypeInference';
import {
  changedColumnSql,
  columnSql,
  constraintSql,
  indexSql,
  same,
  schemaIdentifier,
  schemaQualified,
  supportedTable,
  type SchemaChange,
  type SchemaReview,
} from './schemaDesign';

const portableTypes = new Set(
  'smallint|integer|bigint|numeric|real|double precision|boolean|text|character|character varying|name|bytea|json|jsonb|uuid|xml|date|time without time zone|time with time zone|timestamp without time zone|timestamp with time zone|interval|bit|bit varying|money|oid|inet|cidr|macaddr|macaddr8|point|line|lseg|box|path|polygon|circle'.split(
    '|',
  ),
);

function portableColumn(column: SchemaColumn): boolean {
  const type = normalizeSqlType(column.dataType)?.replace(/\[\]$/, '');
  if (!type || !portableTypes.has(type) || column.collation || column.generated) return false;
  if (column.defaultExpression === null || column.identity) return true;
  const constant =
    /^(?:'(?:[^']|'')*'|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|true|false|null)(?:::\s*(.+))?$/i.exec(
      column.defaultExpression.trim(),
    );
  return (
    !!constant &&
    (!constant[1] || portableTypes.has(normalizeSqlType(constant[1])?.replace(/\[\]$/, '') ?? ''))
  );
}

const changeId = (table: string, kind: string, name: string, action: string) =>
  JSON.stringify([table, kind, name, action]);

export function compareSchemaStructures(
  desired: SchemaSnapshot,
  target: SchemaSnapshot,
): SchemaReview {
  const changes: SchemaChange[] = [];
  const warnings = [
    ...new Set([
      ...desired.warnings,
      ...target.warnings,
      'Renames are shown as additions/removals. Review external dependencies and data before running any generated SQL. No CASCADE is generated.',
    ]),
  ];
  const add = (
    table: string,
    kind: SchemaChange['kind'],
    name: string,
    action: SchemaChange['action'],
    sql: string,
    order: number,
    options: Partial<SchemaChange> = {},
  ) =>
    changes.push({
      id: changeId(table, kind, name, action),
      table,
      kind,
      action,
      name,
      sql,
      order,
      destructive: action === 'remove',
      warning: null,
      unsupported: null,
      requires: [],
      ...options,
    });
  for (const table of desired.tables) {
    const existing = target.tables.find((value) => value.name === table.name);
    const full = schemaQualified(target.schema, table.name);
    const createId = changeId(table.name, 'table', table.name, 'add');
    if (!supportedTable(table) || (existing && !supportedTable(existing))) {
      if (!existing || !same(table, { ...existing, schema: table.schema }))
        add(table.name, 'table', table.name, existing ? 'change' : 'add', '', 10, {
          unsupported:
            'Only ordinary, permanent tables without inheritance or partitioning have generated migrations.',
        });
      continue;
    }
    const crossSchema = desired.schema !== target.schema;
    const unmapped =
      'Cross-schema types, defaults, generated expressions, collations and CHECK expressions require manually mapped SQL.';
    if (!existing)
      add(
        table.name,
        'table',
        table.name,
        'add',
        `CREATE TABLE ${full} (\n${table.columns.map((column) => `  ${columnSql(column)}`).join(',\n')}\n);`,
        10,
        {
          unsupported: table.warnings.length
            ? table.warnings.join(' ')
            : crossSchema &&
                (table.columns.some((column) => !portableColumn(column)) ||
                  table.constraints.some((constraint) => constraint.kind === 'c'))
              ? unmapped
              : table.constraints.some(
                    (constraint) => !constraintSql(constraint, desired.schema, target.schema),
                  )
                ? 'This table contains constraints that require manually reviewed DDL.'
                : null,
          warning:
            'Existing types, sequence defaults and expression dependencies must already exist in the target.',
        },
      );
    else {
      for (const column of table.columns) {
        const prior = existing.columns.find((value) => value.name === column.name);
        if (!prior)
          add(
            table.name,
            'column',
            column.name,
            'add',
            `ALTER TABLE ${full} ADD COLUMN ${columnSql(column)};`,
            20,
            {
              unsupported: crossSchema && !portableColumn(column) ? unmapped : null,
              destructive:
                !column.nullable && column.defaultExpression === null && !column.identity,
              warning: !column.nullable
                ? 'Existing rows must satisfy the new column constraint.'
                : null,
            },
          );
        else if (!same(prior, column)) {
          const result = changedColumnSql(prior, column, target.schema, table.name);
          add(table.name, 'column', column.name, 'change', result.sql, 30, {
            ...result,
            unsupported:
              result.unsupported ?? (crossSchema && !portableColumn(column) ? unmapped : null),
            warning: result.destructive
              ? 'Type conversion or NOT NULL validation can fail, rewrite data, or block other sessions.'
              : null,
          });
        }
      }
      for (const column of existing.columns.filter(
        (column) => !table.columns.some((value) => value.name === column.name),
      ))
        add(
          table.name,
          'column',
          column.name,
          'remove',
          `ALTER TABLE ${full} DROP COLUMN ${schemaIdentifier(column.name)};`,
          40,
          {
            warning:
              'All data in this column will be removed. Dependent objects may block this statement.',
          },
        );
    }
    for (const constraint of table.constraints) {
      const prior = existing?.constraints.find((value) => value.name === constraint.name);
      const definition = constraintSql(constraint, desired.schema, target.schema);
      const priorDefinition = prior ? constraintSql(prior, target.schema, target.schema) : null;
      if (!prior || definition !== priorDefinition || (!definition && !same(constraint, prior))) {
        const action = prior ? 'change' : 'add';
        const requiredTable =
          constraint.kind === 'f' &&
          constraint.referencedSchema === desired.schema &&
          !target.tables.some((table) => table.name === constraint.referencedTable)
            ? changeId(constraint.referencedTable!, 'table', constraint.referencedTable!, 'add')
            : null;
        const addedColumns = existing
          ? constraint.columns
              .filter((name) => !existing.columns.some((column) => column.name === name))
              .map((name) => changeId(table.name, 'column', name, 'add'))
          : [];
        const reference =
          constraint.referencedSchema === desired.schema
            ? desired.tables.find((table) => table.name === constraint.referencedTable)
            : undefined;
        const referenceBefore = reference
          ? target.tables.find((table) => table.name === reference.name)
          : undefined;
        const key = reference?.constraints.find(
          (key) => ['p', 'u'].includes(key.kind) && same(key.columns, constraint.referencedColumns),
        );
        const keyBefore = key
          ? referenceBefore?.constraints.find((value) => value.name === key.name)
          : undefined;
        const requiredKey =
          key &&
          (!keyBefore ||
            constraintSql(keyBefore, target.schema, target.schema) !==
              constraintSql(key, desired.schema, target.schema))
            ? changeId(reference!.name, 'constraint', key.name, 'add')
            : null;
        const referencedKeyChange =
          !!prior &&
          ['p', 'u'].includes(prior.kind) &&
          target.tables.some((table) =>
            table.constraints.some(
              (key) =>
                key.kind === 'f' &&
                key.referencedSchema === target.schema &&
                key.referencedTable === existing?.name &&
                same(key.referencedColumns, prior.columns),
            ),
          );
        const constraintWarning = referencedKeyChange
          ? 'Changing a key referenced by existing foreign keys requires manual dependency ordering.'
          : crossSchema && constraint.kind === 'c'
            ? unmapped
            : null;
        if (prior && definition) {
          const dropId = changeId(table.name, 'constraint', prior.name, 'remove');
          add(
            table.name,
            'constraint',
            prior.name,
            'remove',
            `ALTER TABLE ${full} DROP CONSTRAINT ${schemaIdentifier(prior.name)};`,
            prior.kind === 'f' ? 25 : 35,
            {
              destructive: true,
              unsupported: constraintWarning,
              warning: 'Removing this constraint changes the guarantees enforced on table data.',
            },
          );
          add(
            table.name,
            'constraint',
            constraint.name,
            'add',
            `ALTER TABLE ${full} ADD CONSTRAINT ${schemaIdentifier(constraint.name)} ${definition};`,
            constraint.kind === 'f' ? 70 : 55,
            {
              requires: [
                dropId,
                ...addedColumns,
                ...(requiredTable ? [requiredTable] : []),
                ...(requiredKey ? [requiredKey] : []),
              ],
              unsupported: constraintWarning,
              destructive: false,
              warning:
                'Constraint validation may scan rows and acquire locks. Referenced tables and keys must exist.',
            },
          );
        } else {
          const sql = `${prior ? `ALTER TABLE ${full} DROP CONSTRAINT ${schemaIdentifier(prior.name)};\n` : ''}ALTER TABLE ${full} ADD CONSTRAINT ${schemaIdentifier(constraint.name)} ${definition};`;
          add(
            table.name,
            'constraint',
            constraint.name,
            action,
            definition ? sql : '',
            constraint.kind === 'f' ? 70 : 55,
            {
              requires: [
                ...(!existing ? [createId] : []),
                ...addedColumns,
                ...(requiredTable ? [requiredTable] : []),
                ...(requiredKey ? [requiredKey] : []),
              ],
              unsupported: !definition
                ? 'This constraint kind requires manually reviewed DDL.'
                : constraintWarning,
              destructive: !!prior,
              warning:
                'Constraint validation may scan rows and acquire locks. Referenced tables and keys must exist.',
            },
          );
        }
      }
    }
    for (const constraint of existing?.constraints ?? [])
      if (!table.constraints.some((value) => value.name === constraint.name)) {
        const referenced =
          ['p', 'u'].includes(constraint.kind) &&
          target.tables.some((table) =>
            table.constraints.some(
              (key) =>
                key.kind === 'f' &&
                key.referencedSchema === target.schema &&
                key.referencedTable === existing?.name &&
                same(key.referencedColumns, constraint.columns),
            ),
          );
        add(
          table.name,
          'constraint',
          constraint.name,
          'remove',
          `ALTER TABLE ${full} DROP CONSTRAINT ${schemaIdentifier(constraint.name)};`,
          5,
          {
            unsupported: referenced
              ? 'Removing a key referenced by existing foreign keys requires manual dependency ordering.'
              : null,
            warning: 'Removing this constraint changes the guarantees enforced on table data.',
          },
        );
      }
    for (const index of table.indexes) {
      const prior = existing?.indexes.find((value) => value.name === index.name);
      const comparable = (value: SchemaIndex) => ({
        unique: value.unique,
        method: value.method,
        columns: value.columns,
        predicate: value.predicate,
        supported: value.supported,
      });
      const normalizeIndexDef = (definition: string, schema: string) => {
        const escaped = schema.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const quoted = schemaIdentifier(schema).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return definition.replace(
          new RegExp(`\\bON\\s+(?:${quoted}|${escaped})\\.(?:"((?:[^"]|"")+)"|([^\\s(]+))`, 'i'),
          (_match, q: string | undefined, u: string | undefined) =>
            `ON ${q ? q.replaceAll('""', '"') : u}`,
        );
      };
      if (prior && same(comparable(prior), comparable(index)) && index.supported) continue;
      if (
        prior &&
        !index.supported &&
        normalizeIndexDef(prior.definition, target.schema) ===
          normalizeIndexDef(index.definition, desired.schema)
      )
        continue;
      const sql = indexSql(index, table.name, target.schema);
      const addedIndexColumns = existing
        ? index.columns
            .filter((name) => !existing.columns.some((column) => column.name === name))
            .map((name) => changeId(table.name, 'column', name, 'add'))
        : [createId];
      if (prior && sql) {
        const dropId = changeId(table.name, 'index', prior.name, 'remove');
        add(
          table.name,
          'index',
          prior.name,
          'remove',
          `DROP INDEX ${schemaQualified(target.schema, prior.name)};`,
          35,
          { destructive: true },
        );
        add(table.name, 'index', index.name, 'add', sql, 60, {
          requires: [dropId, ...addedIndexColumns],
          destructive: false,
          warning:
            'A regular index build can block writes. Review table size and maintenance timing.',
        });
      } else {
        add(table.name, 'index', index.name, prior ? 'change' : 'add', sql ?? '', 60, {
          requires: addedIndexColumns,
          unsupported: sql
            ? null
            : 'Expression, partial, INCLUDE, custom ordering/opclass/collation, invalid or storage-specific indexes require manual DDL.',
          destructive: !!prior,
          warning:
            'A regular index build can block writes. Review table size and maintenance timing.',
        });
      }
    }
    for (const index of existing?.indexes ?? [])
      if (!table.indexes.some((value) => value.name === index.name))
        add(
          table.name,
          'index',
          index.name,
          'remove',
          `DROP INDEX ${schemaQualified(target.schema, index.name)};`,
          5,
        );
  }
  const droppedTables = target.tables.filter(
    (table) => !desired.tables.some((value) => value.name === table.name),
  );
  const droppedNames = new Set(droppedTables.map((table) => table.name));
  const droppedByName = new Map(droppedTables.map((table) => [table.name, table]));
  const dropChildren = new Map<string, string[]>();
  for (const table of droppedTables) {
    for (const key of table.constraints) {
      if (
        key.kind === 'f' &&
        key.referencedSchema === target.schema &&
        key.referencedTable &&
        key.referencedTable !== table.name &&
        droppedNames.has(key.referencedTable)
      ) {
        const list = dropChildren.get(key.referencedTable) ?? [];
        list.push(table.name);
        dropChildren.set(key.referencedTable, list);
      }
    }
  }
  const dropDepth = new Map<string, number>();
  const computeDropDepth = (name: string, visiting = new Set<string>()): number => {
    const cached = dropDepth.get(name);
    if (cached !== undefined) return cached;
    if (visiting.has(name) || !droppedByName.has(name)) return 0;
    visiting.add(name);
    const children = dropChildren.get(name) ?? [];
    const depth = children.length
      ? 1 + Math.max(...children.map((child) => computeDropDepth(child, visiting)))
      : 0;
    visiting.delete(name);
    dropDepth.set(name, depth);
    return depth;
  };
  for (const table of droppedTables)
    add(
      table.name,
      'table',
      table.name,
      'remove',
      `DROP TABLE ${schemaQualified(target.schema, table.name)};`,
      90 + computeDropDepth(table.name),
      {
        unsupported: supportedTable(table)
          ? null
          : 'Use manually reviewed DDL for this relation kind.',
        warning:
          'This removes the table and all its rows. External dependencies can prevent the drop.',
      },
    );
  return {
    changes: changes.sort(
      (a, b) => a.order - b.order || a.table.localeCompare(b.table) || a.name.localeCompare(b.name),
    ),
    warnings,
  };
}
