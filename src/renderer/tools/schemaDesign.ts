import type {
  SchemaColumn,
  SchemaConstraint,
  SchemaIndex,
  SchemaTable,
} from '../../shared/schemaDesign';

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
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const validName = (name: string) =>
  !!name && !name.includes('\0') && new TextEncoder().encode(name).length <= 63;
export const supportedTable = (table: SchemaTable) =>
  table.kind === 'r' &&
  !table.warnings.some((warning) => /partitions|inheritance|persistence/.test(warning));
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
export function columnSql(column: SchemaColumn): string {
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
  const predicate = index.predicate?.trim();
  if (predicate && !validFragment(predicate)) return null;
  return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${schemaIdentifier(index.name)} ON ${schemaQualified(schema, table)} USING ${schemaIdentifier(index.method)} (${keys(index.columns)})${predicate ? ` WHERE (${predicate})` : ''};`;
}
export function changedColumnSql(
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

export interface TableCommentChange {
  tableComment?: string | null;
  columnComments?: Record<string, string | null>;
}

function sqlStringLiteral(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

export function designTable(
  table: SchemaTable,
  columns: ColumnEdit[],
  indexes: SchemaIndex[],
  foreignKeys: SchemaConstraint[],
  extraConstraints: SchemaConstraint[] = [],
  comments?: TableCommentChange,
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
  for (const constraint of extraConstraints) {
    if (
      !validName(constraint.name) ||
      table.constraints.some((value) => value.name === constraint.name)
    )
      errors.push(`Constraint “${constraint.name}” needs a new valid name.`);
    if (constraint.kind === 'u') {
      if (
        !constraint.columns.length ||
        constraint.columns.some((name) => !remaining.some((column) => column.name === name))
      )
        errors.push(`Unique constraint “${constraint.name}” must select existing columns.`);
      else
        statements.push(
          `ALTER TABLE ${target} ADD CONSTRAINT ${schemaIdentifier(constraint.name)} UNIQUE (${keys(constraint.columns)});`,
        );
    } else if (constraint.kind === 'c') {
      if (!validFragment(constraint.definition))
        errors.push(
          `Check constraint “${constraint.name}”: enter a valid SQL expression without comments or semicolons.`,
        );
      else
        statements.push(
          `ALTER TABLE ${target} ADD CONSTRAINT ${schemaIdentifier(constraint.name)} CHECK (${constraint.definition});`,
        );
    }
  }
  if (comments?.tableComment !== undefined) {
    statements.push(
      `COMMENT ON TABLE ${target} IS ${comments.tableComment === null ? 'NULL' : sqlStringLiteral(comments.tableComment)};`,
    );
  }
  if (comments?.columnComments) {
    for (const [colName, colComment] of Object.entries(comments.columnComments)) {
      if (!remaining.some((column) => column.name === colName)) continue;
      statements.push(
        `COMMENT ON COLUMN ${target}.${schemaIdentifier(colName)} IS ${colComment === null ? 'NULL' : sqlStringLiteral(colComment)};`,
      );
    }
  }
  const allNewConstraints = [...foreignKeys, ...extraConstraints];
  if (
    new Set(indexes.map((index) => index.name)).size !== indexes.length ||
    new Set(allNewConstraints.map((constraint) => constraint.name)).size !==
      allNewConstraints.length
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

export function designNewTable(input: {
  schema: string;
  tableName: string;
  columns: ColumnEdit[];
  primaryKeyColumns: string[];
  indexes: SchemaIndex[];
  foreignKeys: SchemaConstraint[];
  extraConstraints?: SchemaConstraint[];
  tableComment?: string | null;
  existingTableNames?: string[];
}): { sql: string; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!validName(input.schema)) errors.push('Choose a valid schema name.');
  if (!validName(input.tableName))
    errors.push('Table name must contain 1–63 UTF-8 bytes and no null character.');
  if (input.existingTableNames?.includes(input.tableName))
    errors.push(`Table “${input.tableName}” already exists in ${input.schema}.`);
  const activeColumns = input.columns.filter((col) => !col.removed);
  if (!activeColumns.length) errors.push('Add at least one column.');
  if (new Set(activeColumns.map((col) => col.name)).size !== activeColumns.length)
    errors.push('Column names must be unique.');
  const columnDefs: string[] = [];
  for (const col of activeColumns) {
    if (!validName(col.name))
      errors.push('Column names must contain 1–63 UTF-8 bytes and no null character.');
    if (!validFragment(col.dataType))
      errors.push(`“${col.name}”: enter one SQL type, without comments or statement separators.`);
    if (col.defaultExpression !== null && !validFragment(col.defaultExpression))
      errors.push(
        `“${col.name}”: enter one default expression, without comments or statement separators.`,
      );
    columnDefs.push(`    ${columnSql(col)}`);
  }
  const activeNames = new Set(activeColumns.map((col) => col.name));
  if (input.primaryKeyColumns.length) {
    if (input.primaryKeyColumns.some((name) => !activeNames.has(name)))
      errors.push('Primary key columns must match defined columns.');
    else columnDefs.push(`    PRIMARY KEY (${keys(input.primaryKeyColumns)})`);
  }
  const extraConstraints = input.extraConstraints ?? [];
  for (const constraint of extraConstraints) {
    if (!validName(constraint.name))
      errors.push(`Constraint “${constraint.name}” needs a valid name.`);
    if (constraint.kind === 'u') {
      if (!constraint.columns.length || constraint.columns.some((n) => !activeNames.has(n)))
        errors.push(`Unique constraint “${constraint.name}” must select defined columns.`);
      else
        columnDefs.push(
          `    CONSTRAINT ${schemaIdentifier(constraint.name)} UNIQUE (${keys(constraint.columns)})`,
        );
    } else if (constraint.kind === 'c') {
      if (!validFragment(constraint.definition))
        errors.push(`Check constraint “${constraint.name}” needs a valid SQL expression.`);
      else
        columnDefs.push(
          `    CONSTRAINT ${schemaIdentifier(constraint.name)} CHECK (${constraint.definition})`,
        );
    }
  }
  for (const fk of input.foreignKeys) {
    if (!validName(fk.name)) errors.push(`Foreign key “${fk.name}” needs a valid name.`);
    if (
      fk.columns.some((n) => !activeNames.has(n)) ||
      !fk.referencedColumns.every(validName) ||
      !validName(fk.referencedSchema ?? '') ||
      !validName(fk.referencedTable ?? '')
    ) {
      errors.push(`Foreign key “${fk.name}” must use exact column and table names.`);
    } else {
      const def = constraintSql(fk, input.schema, input.schema);
      if (def) columnDefs.push(`    CONSTRAINT ${schemaIdentifier(fk.name)} ${def}`);
      else errors.push('Foreign keys need matching source and referenced columns.');
    }
  }
  const target = schemaQualified(input.schema, input.tableName);
  const statements = [`CREATE TABLE ${target} (\n${columnDefs.join(',\n')}\n);`];
  for (const index of input.indexes) {
    if (!validName(index.name)) errors.push(`Index “${index.name}” needs a valid name.`);
    if (!index.columns.length || index.columns.some((n) => !activeNames.has(n)))
      errors.push(`Index “${index.name}” must select defined columns.`);
    const sql = indexSql(index, input.tableName, input.schema);
    if (sql) statements.push(sql);
    else errors.push(`Index “${index.name}” has an unsupported definition or predicate.`);
  }
  if (input.tableComment?.trim()) {
    statements.push(
      `COMMENT ON TABLE ${target} IS ${sqlStringLiteral(input.tableComment.trim())};`,
    );
  }
  return {
    sql: !errors.length ? `BEGIN;\n\n${statements.join('\n\n')}\n\nCOMMIT;` : '',
    errors: [...new Set(errors)],
    warnings,
  };
}
