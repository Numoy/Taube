import type {
  SchemaColumn,
  SchemaConstraint,
  SchemaIndex,
  SchemaSnapshot,
  SchemaTable,
} from '../../shared/schemaDesign';
import { normalizeSqlType } from '../editor/sqlTypeInference';

export interface SchemaChange {
  id: string;
  table: string;
  kind: 'table' | 'column' | 'index' | 'constraint';
  action: 'add' | 'change' | 'remove';
  name: string;
  sql: string;
  destructive: boolean;
  warning: string | null;
  unsupported: string | null;
  requires: string[];
  order: number;
}
export interface SchemaReview {
  changes: SchemaChange[];
  warnings: string[];
}
export interface ColumnEdit extends SchemaColumn {
  originalName: string | null;
  removed?: boolean;
}
export const schemaIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
export const schemaQualified = (schema: string, name: string) =>
  `${schemaIdentifier(schema)}.${schemaIdentifier(name)}`;
const keys = (names: string[]) => names.map(schemaIdentifier).join(', ');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const validName = (name: string) =>
  !!name && !name.includes('\0') && new TextEncoder().encode(name).length <= 63;
const supportedTable = (table: SchemaTable) =>
  table.kind === 'r' &&
  !table.warnings.some((warning) => /partitions|inheritance|persistence/.test(warning));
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
function validFragment(value: string): boolean {
  if (!value.trim() || value.length > 16_384 || value.includes('\0')) return false;
  let quote = '',
    depth = 0;
  for (let at = 0; at < value.length; at++) {
    const character = value[at];
    if (quote) {
      if (character === quote) {
        if (value[at + 1] === quote) at++;
        else quote = '';
      }
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (
      character === ';' ||
      value.startsWith('--', at) ||
      value.startsWith('/*', at) ||
      character === '$'
    )
      return false;
    else if (character === '(' || character === '[') depth++;
    else if (character === ')' || character === ']') {
      if (--depth < 0) return false;
    }
  }
  return !quote && depth === 0;
}
function columnSql(column: SchemaColumn): string {
  const generated = column.generated
    ? ` GENERATED ALWAYS AS (${column.defaultExpression}) ${column.generated === 'v' ? 'VIRTUAL' : 'STORED'}`
    : column.identity
      ? ` GENERATED ${column.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY${column.identityOptions ? ` (${column.identityOptions})` : ''}`
      : column.defaultExpression !== null
        ? ` DEFAULT ${column.defaultExpression}`
        : '';
  return `${schemaIdentifier(column.name)} ${column.dataType}${column.collation ? ` COLLATE ${column.collation}` : ''}${generated}${column.nullable ? '' : ' NOT NULL'}`;
}
const foreignAction = (code: string) =>
  ({ a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' })[code] ??
  'NO ACTION';
export function constraintSql(
  constraint: SchemaConstraint,
  sourceSchema: string,
  targetSchema: string,
): string | null {
  if (constraint.kind !== 'f')
    return ['p', 'u', 'c'].includes(constraint.kind) ? constraint.definition : null;
  if (/SET\s+(?:NULL|DEFAULT)\s*\(|\bPERIOD\b/i.test(constraint.definition)) return null;
  if (
    !constraint.referencedSchema ||
    !constraint.referencedTable ||
    !constraint.columns.length ||
    constraint.columns.length !== constraint.referencedColumns.length ||
    !['s', 'f'].includes(constraint.match) ||
    !['a', 'r', 'c', 'n', 'd'].includes(constraint.onUpdate) ||
    !['a', 'r', 'c', 'n', 'd'].includes(constraint.onDelete)
  )
    return null;
  const schema =
    constraint.referencedSchema === sourceSchema ? targetSchema : constraint.referencedSchema;
  return `FOREIGN KEY (${keys(constraint.columns)}) REFERENCES ${schemaQualified(schema, constraint.referencedTable)} (${keys(constraint.referencedColumns)})${constraint.match === 'f' ? ' MATCH FULL' : ''} ON UPDATE ${foreignAction(constraint.onUpdate)} ON DELETE ${foreignAction(constraint.onDelete)}${constraint.deferrable ? ` DEFERRABLE INITIALLY ${constraint.initiallyDeferred ? 'DEFERRED' : 'IMMEDIATE'}` : ''}${constraint.validated ? '' : ' NOT VALID'}`;
}
export function indexSql(index: SchemaIndex, table: string, schema: string): string | null {
  if (!index.supported || !index.columns.length) return null;
  return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${schemaIdentifier(index.name)} ON ${schemaQualified(schema, table)} USING ${schemaIdentifier(index.method)} (${keys(index.columns)});`;
}
function changedColumnSql(
  before: SchemaColumn,
  after: SchemaColumn,
  schema: string,
  table: string,
): { sql: string; unsupported: string | null; destructive: boolean } {
  const target = schemaQualified(schema, table),
    column = schemaIdentifier(before.name);
  if (
    before.identity !== after.identity ||
    before.generated !== after.generated ||
    before.identityOptions !== after.identityOptions ||
    before.collation !== after.collation ||
    (before.generated && before.defaultExpression !== after.defaultExpression)
  )
    return {
      sql: '',
      unsupported:
        'Identity options, generated expressions and collation changes require manually reviewed SQL.',
      destructive: false,
    };
  const statements: string[] = [];
  const typeChanged = before.dataType !== after.dataType;
  if (typeChanged && (before.generated || before.identity))
    return {
      sql: '',
      unsupported:
        'Change generated or identity column types manually after reviewing dependencies.',
      destructive: false,
    };
  if (typeChanged && before.defaultExpression !== null)
    statements.push(`ALTER TABLE ${target} ALTER COLUMN ${column} DROP DEFAULT;`);
  if (typeChanged)
    statements.push(
      `ALTER TABLE ${target} ALTER COLUMN ${column} TYPE ${after.dataType} USING ${column}::${after.dataType};`,
    );
  if (
    !before.generated &&
    !before.identity &&
    (before.defaultExpression !== after.defaultExpression ||
      (typeChanged && before.defaultExpression !== null))
  )
    statements.push(
      `ALTER TABLE ${target} ALTER COLUMN ${column} ${after.defaultExpression === null ? 'DROP DEFAULT' : `SET DEFAULT ${after.defaultExpression}`};`,
    );
  if (before.nullable !== after.nullable)
    statements.push(
      `ALTER TABLE ${target} ALTER COLUMN ${column} ${after.nullable ? 'DROP' : 'SET'} NOT NULL;`,
    );
  if (before.name !== after.name)
    statements.push(
      `ALTER TABLE ${target} RENAME COLUMN ${column} TO ${schemaIdentifier(after.name)};`,
    );
  return {
    sql: statements.join('\n'),
    unsupported: null,
    destructive: typeChanged || (before.nullable && !after.nullable),
  };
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

export function nonDestructiveSchemaSelection(changes: SchemaChange[]): Set<string> {
  const selected = new Set<string>();
  for (const change of changes) {
    if (
      !change.destructive &&
      !change.unsupported &&
      change.requires.every((id) => selected.has(id))
    )
      selected.add(change.id);
  }
  return selected;
}

export function selectedSchemaSql(
  changes: SchemaChange[],
  selected: Set<string>,
): { sql: string; errors: string[] } {
  const chosen = changes.filter((change) => selected.has(change.id));
  const errors = chosen.flatMap((change) =>
    change.unsupported
      ? [`${change.table}.${change.name}: ${change.unsupported}`]
      : change.requires
          .filter((id) => !selected.has(id))
          .map((id) => {
            const required = changes.find((change) => change.id === id);
            return `${change.table}.${change.name}: select the required ${required?.kind ?? 'structure'} change${required ? ` “${required.table}.${required.name}”` : ''} first.`;
          }),
  );
  return {
    sql:
      chosen.length && !errors.length
        ? `BEGIN;\n\n${chosen.map((change) => change.sql).join('\n\n')}\n\nCOMMIT;`
        : '',
    errors,
  };
}

export function designTable(
  table: SchemaTable,
  columns: ColumnEdit[],
  indexes: SchemaIndex[],
  foreignKeys: SchemaConstraint[],
): { sql: string; errors: string[]; warnings: string[] } {
  const errors: string[] = [],
    warnings: string[] = [...table.warnings];
  const statements: string[] = [];
  const target = schemaQualified(table.schema, table.name);
  if (!supportedTable(table))
    errors.push(
      'Only ordinary, permanent tables without inheritance or partitioning can be edited here.',
    );
  const remaining = columns.filter((column) => !column.removed);
  if (!remaining.length) errors.push('Keep at least one column.');
  if (new Set(remaining.map((column) => column.name)).size !== remaining.length)
    errors.push('Column names must be unique.');
  for (const column of columns) {
    const before = table.columns.find((value) => value.name === column.originalName);
    if (column.removed) {
      if (before) {
        statements.push(`ALTER TABLE ${target} DROP COLUMN ${schemaIdentifier(before.name)};`);
        warnings.push(
          `Dropping “${before.name}” removes its data and may be blocked by dependent objects.`,
        );
      }
      continue;
    }
    if (!validName(column.name))
      errors.push('Column names must contain 1–63 UTF-8 bytes and no null character.');
    if (
      before &&
      before.name !== column.name &&
      table.columns.some((value) => value.name === column.name)
    )
      errors.push(
        `Renaming “${before.name}” onto an existing column requires manually ordered SQL.`,
      );
    if ((!before || before.dataType !== column.dataType) && !validFragment(column.dataType))
      errors.push(
        `“${column.name}”: enter one SQL type, without comments or statement separators.`,
      );
    if (
      (!before || before.defaultExpression !== column.defaultExpression) &&
      column.defaultExpression !== null &&
      !validFragment(column.defaultExpression)
    )
      errors.push(
        `“${column.name}”: enter one default expression, without comments or statement separators.`,
      );
    if (!before) statements.push(`ALTER TABLE ${target} ADD COLUMN ${columnSql(column)};`);
    else {
      const result = changedColumnSql(before, column, table.schema, table.name);
      if (result.unsupported) errors.push(`${column.name}: ${result.unsupported}`);
      else if (result.sql) statements.push(result.sql);
      if (result.destructive)
        warnings.push(
          `Changing “${before.name}” can rewrite data or fail validation; review existing rows and dependencies.`,
        );
    }
  }
  for (const index of indexes) {
    if (
      !validName(index.name) ||
      table.indexes.some((value) => value.name === index.name) ||
      table.constraints.some((value) => value.name === index.name)
    )
      errors.push(`Index “${index.name}” needs a new valid name.`);
    if (
      !index.columns.length ||
      index.columns.some((name) => !remaining.some((column) => column.name === name))
    )
      errors.push(`Index “${index.name}” must select existing columns.`);
    const sql = indexSql(index, table.name, table.schema);
    if (sql) statements.push(sql);
    else errors.push('Only ordinary column indexes can be added here.');
  }
  for (const foreignKey of foreignKeys) {
    if (
      !validName(foreignKey.name) ||
      table.constraints.some((value) => value.name === foreignKey.name)
    )
      errors.push(`Foreign key “${foreignKey.name}” needs a new valid name.`);
    if (
      foreignKey.columns.some((name) => !remaining.some((column) => column.name === name)) ||
      !foreignKey.referencedColumns.every(validName) ||
      !validName(foreignKey.referencedSchema ?? '') ||
      !validName(foreignKey.referencedTable ?? '')
    )
      errors.push(
        `Foreign key “${foreignKey.name}” must use exact existing column and table names.`,
      );
    const sql = constraintSql(foreignKey, table.schema, table.schema);
    if (sql)
      statements.push(
        `ALTER TABLE ${target} ADD CONSTRAINT ${schemaIdentifier(foreignKey.name)} ${sql};`,
      );
    else errors.push('Foreign keys need matching source and referenced columns.');
  }
  if (
    new Set(indexes.map((index) => index.name)).size !== indexes.length ||
    new Set(foreignKeys.map((constraint) => constraint.name)).size !== foreignKeys.length
  )
    errors.push('New index and constraint names must be unique.');
  if (indexes.length)
    warnings.push('Index creation can block writes. Review table size and maintenance timing.');
  if (foreignKeys.length)
    warnings.push(
      'Referenced columns must have a compatible unique or primary key. Foreign key validation checks existing rows.',
    );
  return {
    sql:
      statements.length && !errors.length ? `BEGIN;\n\n${statements.join('\n\n')}\n\nCOMMIT;` : '',
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
  };
}
