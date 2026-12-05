import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  SchemaColumn,
  SchemaConstraint,
  SchemaIndex,
  SchemaSnapshot,
  SchemaTable,
} from '../../src/shared/schemaDesign';
import { compareSchemaStructures } from '../../src/renderer/tools/schemaCompareEngine';
import {
  constraintSql,
  designTable,
  nonDestructiveSchemaSelection,
  selectedSchemaSql,
  type ColumnEdit,
} from '../../src/renderer/tools/schemaDesign';

const column = (
  name: string,
  dataType = 'integer',
  patch: Partial<SchemaColumn> = {},
): SchemaColumn => ({
  name,
  dataType,
  nullable: true,
  defaultExpression: null,
  identity: '',
  identityOptions: null,
  generated: '',
  collation: null,
  ...patch,
});
const table = (name: string, columns: SchemaColumn[] = [column('id')]): SchemaTable => ({
  schema: 'Design Target',
  name,
  kind: 'r',
  columns,
  constraints: [],
  indexes: [],
  warnings: [],
});
const snapshot = (schema: string, tables: SchemaTable[]): SchemaSnapshot => ({
  schema,
  database: 'fixture',
  serverVersion: '14',
  capturedAt: 'now',
  tables: tables.map((table) => ({ ...table, schema })),
  warnings: [],
});
const index = (name: string, columns: string[]): SchemaIndex => ({
  name,
  columns,
  unique: false,
  method: 'btree',
  definition: '',
  predicate: null,
  supported: true,
});
const constraint = (name: string, kind = 'p', columns = ['id']): SchemaConstraint => ({
  name,
  kind,
  definition: 'PRIMARY KEY (id)',
  columns,
  referencedSchema: null,
  referencedTable: null,
  referencedColumns: [],
  onUpdate: 'a',
  onDelete: 'a',
  match: 's',
  deferrable: false,
  initiallyDeferred: false,
  validated: true,
});

describe('reviewable schema design SQL', () => {
  it('generates the exact migration exercised against an isolated real PostgreSQL catalog', () => {
    const original = table('items', [
      column('id', 'integer', { nullable: false }),
      column('title', 'text', { defaultExpression: "'old'" }),
      column('obsolete'),
    ]);
    const columns: ColumnEdit[] = [
      { ...original.columns[0], originalName: 'id' },
      {
        ...original.columns[1],
        originalName: 'title',
        dataType: 'character varying(100)',
        defaultExpression: "'new'",
        nullable: false,
      },
      { ...original.columns[2], originalName: 'obsolete', removed: true },
      {
        ...column('active', 'boolean', { nullable: false, defaultExpression: 'true' }),
        originalName: null,
      },
      { ...column('parent_id'), originalName: null },
    ];
    const foreign = {
      ...constraint('items_parent', 'f', ['parent_id']),
      referencedSchema: 'Design Target',
      referencedTable: 'parents',
      referencedColumns: ['id'],
      onDelete: 'c',
    };
    const review = designTable(original, columns, [index('items_title', ['title'])], [foreign]);
    expect(review.errors).toEqual([]);
    expect(review.sql + '\n').toBe(
      readFileSync(new URL('../fixtures/schema-design.sql', import.meta.url), 'utf8'),
    );
    expect(review.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('removes its data'),
        expect.stringContaining('rewrite data'),
      ]),
    );
  });
  it('quotes exact Unicode and punctuation names and rejects extra statements in editable fragments', () => {
    const original = table('A";🚀', [column('old"name', 'text')]);
    const renamed = designTable(
      original,
      [
        {
          ...original.columns[0],
          originalName: 'old"name',
          name: 'new"name',
          defaultExpression: "'a;b'",
        },
      ],
      [],
      [],
    );
    expect(renamed.errors).toEqual([]);
    expect(renamed.sql).toContain('ALTER TABLE "Design Target"."A"";🚀"');
    expect(renamed.sql).toContain('RENAME COLUMN "old""name" TO "new""name"');
    for (const defaultExpression of ['1; DROP TABLE items', '1 -- nope', '1 /* nope */', '(', '\0'])
      expect(
        designTable(
          original,
          [{ ...original.columns[0], originalName: 'old"name', defaultExpression }],
          [],
          [],
        ).errors.length,
      ).toBeGreaterThan(0);
    expect(
      designTable(
        original,
        [{ ...original.columns[0], originalName: 'old"name', name: '🚀'.repeat(16) }],
        [],
        [],
      ).errors,
    ).toContain('Column names must contain 1–63 UTF-8 bytes and no null character.');
  });
  it('preserves identity and generated metadata and rejects unsupported edits', () => {
    const original = table('items', [
      column('id', 'bigint', { identity: 'a', identityOptions: 'START WITH 7 INCREMENT BY 5' }),
      column('double_id', 'bigint', { generated: 's', defaultExpression: '(id * 2)' }),
    ]);
    expect(
      designTable(
        original,
        original.columns.map((column) => ({ ...column, originalName: column.name })),
        [],
        [],
      ).sql,
    ).toBe('');
    expect(
      designTable(
        original,
        original.columns.map((column) => ({
          ...column,
          originalName: column.name,
          dataType: 'text',
        })),
        [],
        [],
      ).errors,
    ).toHaveLength(2);
    const compared = compareSchemaStructures(
      snapshot('source', [original]),
      snapshot('target', []),
    );
    expect(compared.changes[0].sql).toContain(
      'GENERATED ALWAYS AS IDENTITY (START WITH 7 INCREMENT BY 5)',
    );
    expect(compared.changes[0].sql).toContain('GENERATED ALWAYS AS ((id * 2)) STORED');
  });
  it('remaps local foreign-key schemas structurally and preserves external schemas and match semantics', () => {
    const foreign = {
      ...constraint('fk', 'f', ['a', 'b']),
      referencedSchema: 'source',
      referencedTable: 'Parent"',
      referencedColumns: ['Id', 'Other'],
      match: 'f',
      onDelete: 'c',
      deferrable: true,
      initiallyDeferred: true,
      validated: false,
    };
    expect(constraintSql(foreign, 'source', 'target')).toBe(
      'FOREIGN KEY ("a", "b") REFERENCES "target"."Parent""" ("Id", "Other") MATCH FULL ON UPDATE NO ACTION ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED NOT VALID',
    );
    expect(
      constraintSql({ ...foreign, referencedSchema: 'external' }, 'source', 'target'),
    ).toContain('"external"."Parent"""');
  });
  it('classifies supported changes and requires selected table, column and key dependencies', () => {
    const parent = {
      ...table('parents', [column('id', 'integer', { nullable: false })]),
      constraints: [constraint('parents_pkey')],
    };
    const child = {
      ...table('children', [column('parent_id')]),
      constraints: [
        {
          ...constraint('children_fk', 'f', ['parent_id']),
          referencedSchema: 'source',
          referencedTable: 'parents',
          referencedColumns: ['id'],
        },
      ],
    };
    const review = compareSchemaStructures(
      snapshot('source', [parent, child]),
      snapshot('target', []),
    );
    const foreign = review.changes.find((change) => change.name === 'children_fk')!;
    expect(foreign.requires).toHaveLength(3);
    expect(selectedSchemaSql(review.changes, new Set([foreign.id])).errors).toHaveLength(3);
    const generated = selectedSchemaSql(
      review.changes,
      new Set(review.changes.map((change) => change.id)),
    );
    expect(generated.errors).toEqual([]);
    expect(generated.sql + '\n').toBe(
      readFileSync(new URL('../fixtures/schema-comparison.sql', import.meta.url), 'utf8'),
    );
    expect(generated.sql.indexOf('CREATE TABLE "target"."parents"')).toBeLessThan(
      generated.sql.indexOf('ADD CONSTRAINT "parents_pkey"'),
    );
    expect(generated.sql.indexOf('ADD CONSTRAINT "parents_pkey"')).toBeLessThan(
      generated.sql.indexOf('ADD CONSTRAINT "children_fk"'),
    );
    const changed = {
      ...table('items', [column('id'), column('note', 'text')]),
      indexes: [index('items_note', ['note'])],
    };
    const columnReview = compareSchemaStructures(
      snapshot('source', [changed]),
      snapshot('target', [table('items')]),
    );
    const newIndex = columnReview.changes.find((change) => change.kind === 'index')!;
    expect(selectedSchemaSql(columnReview.changes, new Set([newIndex.id])).errors[0]).toContain(
      'required column change',
    );
  });
  it('does not silently treat advanced structures as supported or emit CASCADE drops', () => {
    const original = table('items');
    const advanced = {
      ...original,
      indexes: [
        {
          ...index('expr', []),
          supported: false,
          definition: 'CREATE INDEX expr ON source.items ((id + 1))',
        },
      ],
    };
    const review = compareSchemaStructures(
      snapshot('source', [advanced]),
      snapshot('target', [original, table('gone')]),
    );
    expect(review.changes.find((change) => change.kind === 'index')?.unsupported).toContain(
      'Expression',
    );
    const drop = review.changes.find((change) => change.action === 'remove')!;
    expect(drop.destructive).toBe(true);
    expect(drop.sql).toBe('DROP TABLE "target"."gone";');
    expect(
      compareSchemaStructures(
        snapshot('source', [{ ...original, kind: 'p' }]),
        snapshot('target', []),
      ).changes[0].unsupported,
    ).toBeTruthy();
    const before = {
      ...original,
      constraints: [
        { ...constraint('exclusion', 'x'), definition: 'EXCLUDE USING gist (id WITH =)' },
      ],
    };
    const after = {
      ...original,
      constraints: [
        { ...constraint('exclusion', 'x'), definition: 'EXCLUDE USING gist (id WITH &&)' },
      ],
    };
    const changed = compareSchemaStructures(
      snapshot('public', [after]),
      snapshot('public', [before]),
    );
    expect(changed.changes[0].unsupported).toContain('manually reviewed DDL');
    expect(changed.changes[0].action).toBe('change');
  });
  it('blocks cross-schema fragments instead of binding target objects to source sequences, types or functions', () => {
    for (const unsafe of [
      column('id', 'integer', { defaultExpression: "nextval('source.items_id_seq'::regclass)" }),
      column('status', 'source.status'),
      column('created', 'timestamp with time zone', { defaultExpression: 'source.clock()' }),
      column('computed', 'integer', { generated: 's', defaultExpression: 'source.calculate(id)' }),
      column('name', 'text', { collation: 'source.custom' }),
    ]) {
      const review = compareSchemaStructures(
        snapshot('source', [table('items', [unsafe])]),
        snapshot('target', [table('items', [])]),
      );
      expect(review.changes[0].unsupported).toContain('manually mapped SQL');
      expect(
        selectedSchemaSql(review.changes, new Set(review.changes.map((change) => change.id))).sql,
      ).toBe('');
      expect(
        compareSchemaStructures(
          snapshot('source', [table('items', [unsafe])]),
          snapshot('target', []),
        ).changes[0].unsupported,
      ).toContain('manually mapped SQL');
    }
    const checked = {
      ...table('items'),
      constraints: [{ ...constraint('check_id', 'c'), definition: 'CHECK (source.check_id(id))' }],
    };
    expect(
      compareSchemaStructures(snapshot('source', [checked]), snapshot('target', [table('items')]))
        .changes[0].unsupported,
    ).toContain('manually mapped SQL');
    const previous = {
      ...table('items'),
      constraints: [{ ...constraint('check_id', 'c'), definition: 'CHECK (id > 0)' }],
    };
    const replacement = compareSchemaStructures(
      snapshot('source', [checked]),
      snapshot('target', [previous]),
    );
    expect(replacement.changes.map((change) => change.action)).toEqual(['remove', 'add']);
    for (const change of replacement.changes) {
      expect(change.unsupported).toContain('manually mapped SQL');
      expect(selectedSchemaSql(replacement.changes, new Set([change.id])).sql).toBe('');
    }
    const safe = compareSchemaStructures(
      snapshot('source', [
        table('items', [column('title', 'text', { defaultExpression: "'hello'::text" })]),
      ]),
      snapshot('target', []),
    );
    expect(safe.changes[0].unsupported).toBeNull();
  });
  it('blocks referenced key removals and replacements until their dependencies are manually ordered', () => {
    const parent = { ...table('a_parent'), constraints: [constraint('parent_key')] };
    const child = {
      ...table('z_child'),
      constraints: [
        {
          ...constraint('child_fk', 'f'),
          referencedSchema: 'target',
          referencedTable: 'a_parent',
          referencedColumns: ['id'],
        },
      ],
    };
    const removed = compareSchemaStructures(
      snapshot('source', [table('a_parent'), table('z_child')]),
      snapshot('target', [parent, child]),
    );
    expect(removed.changes.find((change) => change.name === 'parent_key')?.unsupported).toContain(
      'manual dependency ordering',
    );
  });

  it('selects independent additions without selecting the add half of index or constraint replacements', () => {
    const before = {
      ...table('items', [column('id'), column('price')]),
      indexes: [index('item_idx', ['id'])],
      constraints: [constraint('item_key', 'u', ['id'])],
    };
    const after = {
      ...before,
      columns: [...before.columns, column('quantity')],
      indexes: [index('item_idx', ['price'])],
      constraints: [constraint('item_key', 'u', ['price'])],
    };
    const { changes } = compareSchemaStructures(
      snapshot('target', [after]),
      snapshot('target', [before]),
    );
    const selected = nonDestructiveSchemaSelection(changes);
    const { sql, errors } = selectedSchemaSql(changes, selected);
    expect(
      changes.filter((change) => selected.has(change.id)).map((change) => change.name),
    ).toEqual(['quantity']);
    expect(errors).toEqual([]);
    expect(sql).toContain('ADD COLUMN "quantity" integer');
  });

  it('orders dropped child tables before parents, drops modified indexes before DROP COLUMN, and normalizes cross-schema index definitions', () => {
    const parent = { ...table('a_parent'), constraints: [constraint('pk_parent')] };
    const child = {
      ...table('z_child'),
      constraints: [
        {
          ...constraint('fk_child', 'f'),
          referencedSchema: 'target',
          referencedTable: 'a_parent',
          referencedColumns: ['id'],
        },
      ],
    };
    const drops = compareSchemaStructures(
      snapshot('source', []),
      snapshot('target', [parent, child]),
    );
    const dropSql = selectedSchemaSql(drops.changes, new Set(drops.changes.map((c) => c.id))).sql;
    expect(dropSql.indexOf('DROP TABLE "target"."z_child"')).toBeLessThan(
      dropSql.indexOf('DROP TABLE "target"."a_parent"'),
    );

    const before = {
      ...table('items', [column('id'), column('old_col')]),
      indexes: [index('idx_items', ['old_col'])],
    };
    const after = {
      ...table('items', [column('id')]),
      indexes: [index('idx_items', ['id'])],
    };
    const modified = compareSchemaStructures(
      snapshot('source', [after]),
      snapshot('target', [before]),
    );
    const modSql = selectedSchemaSql(
      modified.changes,
      new Set(modified.changes.map((c) => c.id)),
    ).sql;
    expect(modSql.indexOf('DROP INDEX "target"."idx_items"')).toBeLessThan(
      modSql.indexOf('DROP COLUMN "old_col"'),
    );
    expect(modSql.indexOf('DROP COLUMN "old_col"')).toBeLessThan(
      modSql.indexOf('CREATE INDEX "idx_items"'),
    );

    const exprSrc = {
      ...table('items'),
      indexes: [
        {
          ...index('expr_idx', []),
          supported: false,
          definition: 'CREATE INDEX expr_idx ON "source"."items" USING btree ((id + 1))',
        },
      ],
    };
    const exprDst = {
      ...table('items'),
      indexes: [
        {
          ...index('expr_idx', []),
          supported: false,
          definition: 'CREATE INDEX expr_idx ON target.items USING btree ((id + 1))',
        },
      ],
    };
    expect(
      compareSchemaStructures(snapshot('source', [exprSrc]), snapshot('target', [exprDst])).changes,
    ).toEqual([]);
  });
});
