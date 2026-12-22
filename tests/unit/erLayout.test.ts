import { describe, expect, it } from 'vitest';
import type { ForeignKeyInfo, TableInfo } from '../../src/shared/types';
import {
  edgePath,
  filterErNeighborhood,
  layoutErGraph,
  tableNodeId,
} from '../../src/renderer/tools/erLayout';
import { designNewTable, designTable } from '../../src/renderer/tools/schemaDesign';
import type { SchemaTable } from '../../src/shared/schemaDesign';

describe('ER diagram layout and enhanced Table Designer SQL generation', () => {
  const tables: TableInfo[] = [
    {
      schema: 'public',
      name: 'users',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'bigint', nullable: false, primaryKey: true },
        { name: 'email', dataType: 'text', nullable: false, primaryKey: false },
      ],
    },
    {
      schema: 'public',
      name: 'orders',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'bigint', nullable: false, primaryKey: true },
        { name: 'user_id', dataType: 'bigint', nullable: false, primaryKey: false },
        { name: 'parent_id', dataType: 'bigint', nullable: true, primaryKey: false },
      ],
    },
    {
      schema: 'public',
      name: 'order_items',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'bigint', nullable: false, primaryKey: true },
        { name: 'order_id', dataType: 'bigint', nullable: false, primaryKey: false },
      ],
    },
    {
      schema: 'public',
      name: 'standalone',
      kind: 'table',
      columns: [{ name: 'id', dataType: 'integer', nullable: false, primaryKey: true }],
    },
  ];
  const fks: ForeignKeyInfo[] = [
    {
      schema: 'public',
      table: 'orders',
      columns: ['user_id'],
      referencedSchema: 'public',
      referencedTable: 'users',
      referencedColumns: ['id'],
    },
    {
      schema: 'public',
      table: 'orders',
      columns: ['parent_id'],
      referencedSchema: 'public',
      referencedTable: 'orders',
      referencedColumns: ['id'],
    },
    {
      schema: 'public',
      table: 'order_items',
      columns: ['order_id'],
      referencedSchema: 'public',
      referencedTable: 'orders',
      referencedColumns: ['id'],
    },
  ];

  it('computes layered positions, self-referencing loops, and N-hop neighborhoods', () => {
    const graph = layoutErGraph(tables, fks);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('public.users')!.layer).toBe(0);
    expect(byId.get('public.orders')!.layer).toBe(1);
    expect(byId.get('public.order_items')!.layer).toBe(2);
    expect(graph.edges.some((e) => e.selfReferencing)).toBe(true);

    const normal = edgePath(byId.get('public.orders')!, byId.get('public.users')!, false);
    expect(normal.d).toContain('C ');
    const loop = edgePath(byId.get('public.orders')!, byId.get('public.orders')!, true);
    expect(loop.labelX).toBeGreaterThan(byId.get('public.orders')!.x);

    const oneHop = filterErNeighborhood(tables, fks, tableNodeId('public', 'users'), 1);
    expect(oneHop.tables.map((t) => t.name).sort()).toEqual(['orders', 'users']);
    const twoHop = filterErNeighborhood(tables, fks, tableNodeId('public', 'users'), 2);
    expect(twoHop.tables.map((t) => t.name).sort()).toEqual(['order_items', 'orders', 'users']);
    const fromChild = filterErNeighborhood(tables, fks, tableNodeId('public', 'order_items'), 1);
    expect(fromChild.tables.map((t) => t.name).sort()).toEqual(['order_items', 'orders']);
  });

  it('generates CREATE TABLE DDL with PKs, CHECK/UNIQUE constraints, partial/GIN indexes, and comments', () => {
    const review = designNewTable({
      schema: 'public',
      tableName: 'invoices',
      columns: [
        {
          name: 'id',
          dataType: 'bigint',
          nullable: false,
          defaultExpression: null,
          identity: 'a',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
        {
          name: 'amount',
          dataType: 'numeric',
          nullable: false,
          defaultExpression: '0',
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
        {
          name: 'tags',
          dataType: 'text[]',
          nullable: true,
          defaultExpression: null,
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
      ],
      primaryKeyColumns: ['id'],
      indexes: [
        {
          name: 'idx_invoices_tags',
          columns: ['tags'],
          method: 'gin',
          unique: false,
          definition: '',
          predicate: 'tags IS NOT NULL',
          supported: true,
        },
      ],
      foreignKeys: [],
      extraConstraints: [
        {
          name: 'chk_amount_positive',
          kind: 'c',
          definition: 'amount >= 0',
          columns: [],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
      tableComment: 'Customer invoices',
      existingTableNames: ['users'],
    });
    expect(review.errors).toEqual([]);
    expect(review.sql).toContain('CREATE TABLE "public"."invoices"');
    expect(review.sql).toContain('PRIMARY KEY ("id")');
    expect(review.sql).toContain('CONSTRAINT "chk_amount_positive" CHECK (amount >= 0)');
    expect(review.sql).toContain(
      'CREATE INDEX "idx_invoices_tags" ON "public"."invoices" USING "gin" ("tags") WHERE (tags IS NOT NULL);',
    );
    expect(review.sql).toContain('COMMENT ON TABLE "public"."invoices" IS \'Customer invoices\';');

    const baseTable: SchemaTable = {
      schema: 'public',
      name: 'users',
      kind: 'r',
      columns: [
        {
          name: 'id',
          dataType: 'bigint',
          nullable: false,
          defaultExpression: null,
          identity: 'a',
          identityOptions: null,
          generated: '',
          collation: null,
        },
        {
          name: 'email',
          dataType: 'text',
          nullable: false,
          defaultExpression: null,
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
        },
      ],
      constraints: [],
      indexes: [],
      warnings: [],
    };
    const altered = designTable(
      baseTable,
      baseTable.columns.map((c) => ({ ...c, originalName: c.name })),
      [],
      [],
      [
        {
          name: 'uq_users_email',
          kind: 'u',
          definition: '',
          columns: ['email'],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
      { tableComment: 'Registered accounts' },
    );
    expect(altered.errors).toEqual([]);
    expect(altered.sql).toContain(
      'ALTER TABLE "public"."users" ADD CONSTRAINT "uq_users_email" UNIQUE ("email");',
    );
    expect(altered.sql).toContain('COMMENT ON TABLE "public"."users" IS \'Registered accounts\';');

    const baseWithCheck: SchemaTable = {
      ...baseTable,
      constraints: [
        {
          name: 'existing_chk',
          kind: 'c',
          definition: 'id > 0',
          columns: [],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
    };
    const alteredWithComments = designTable(
      baseWithCheck,
      baseWithCheck.columns.map((c) => ({ ...c, originalName: c.name })),
      [],
      [],
      [
        {
          name: 'chk_email_nonempty',
          kind: 'c',
          definition: "email <> ''",
          columns: [],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
      {
        tableComment: null,
        columnComments: { email: 'Primary email', missing_col: 'Ignored', id: null },
      },
    );
    expect(alteredWithComments.errors).toEqual([]);
    expect(alteredWithComments.sql).toContain("CHECK (email <> '')");
    expect(alteredWithComments.sql).toContain('COMMENT ON TABLE "public"."users" IS NULL;');
    expect(alteredWithComments.sql).toContain(
      'COMMENT ON COLUMN "public"."users"."email" IS \'Primary email\';',
    );
    expect(alteredWithComments.sql).toContain('COMMENT ON COLUMN "public"."users"."id" IS NULL;');

    const alterErrors = designTable(
      baseWithCheck,
      baseWithCheck.columns.map((c) => ({ ...c, originalName: c.name })),
      [],
      [],
      [
        {
          name: 'existing_chk',
          kind: 'u',
          definition: '',
          columns: ['missing'],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
        {
          name: 'bad_chk',
          kind: 'c',
          definition: '1=1; DROP TABLE users',
          columns: [],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
    );
    expect(alterErrors.errors.length).toBeGreaterThanOrEqual(3);

    const validNewWithUniqueAndFk = designNewTable({
      schema: 'public',
      tableName: 'child_rows',
      columns: [
        {
          name: 'id',
          dataType: 'bigint',
          nullable: false,
          defaultExpression: null,
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
        {
          name: 'user_id',
          dataType: 'bigint',
          nullable: false,
          defaultExpression: null,
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
      ],
      primaryKeyColumns: ['id'],
      indexes: [],
      foreignKeys: [
        {
          name: 'fk_child_user',
          kind: 'f',
          definition: '',
          columns: ['user_id'],
          referencedSchema: 'public',
          referencedTable: 'users',
          referencedColumns: ['id'],
          onUpdate: 'a',
          onDelete: 'c',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
      extraConstraints: [
        {
          name: 'uq_child_user',
          kind: 'u',
          definition: '',
          columns: ['user_id'],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
    });
    expect(validNewWithUniqueAndFk.errors).toEqual([]);
    expect(validNewWithUniqueAndFk.sql).toContain('CONSTRAINT "uq_child_user" UNIQUE ("user_id")');
    expect(validNewWithUniqueAndFk.sql).toContain('CONSTRAINT "fk_child_user" FOREIGN KEY');

    const invalidNew = designNewTable({
      schema: '',
      tableName: '',
      columns: [
        {
          name: 'dup',
          dataType: 'bad;type',
          nullable: true,
          defaultExpression: '1;2',
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
        {
          name: 'dup',
          dataType: 'text',
          nullable: true,
          defaultExpression: null,
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
        {
          name: '',
          dataType: 'text',
          nullable: true,
          defaultExpression: null,
          identity: '',
          identityOptions: null,
          generated: '',
          collation: null,
          originalName: null,
        },
      ],
      primaryKeyColumns: ['missing_pk'],
      indexes: [
        {
          name: '',
          columns: ['missing_col'],
          method: 'btree',
          unique: false,
          definition: '',
          predicate: '1=1; DROP',
          supported: true,
        },
      ],
      foreignKeys: [
        {
          name: '',
          kind: 'f',
          definition: '',
          columns: ['missing_fk'],
          referencedSchema: '',
          referencedTable: '',
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
        {
          name: 'fk_mismatch',
          kind: 'f',
          definition: '',
          columns: ['dup'],
          referencedSchema: 'public',
          referencedTable: 'users',
          referencedColumns: ['id', 'email'],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
      extraConstraints: [
        {
          name: '',
          kind: 'u',
          definition: '',
          columns: ['missing_u'],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
        {
          name: 'bad_new_chk',
          kind: 'c',
          definition: '1=1 /* bad */',
          columns: [],
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onUpdate: 'a',
          onDelete: 'a',
          match: 's',
          deferrable: false,
          initiallyDeferred: false,
          validated: true,
        },
      ],
      existingTableNames: [''],
    });
    expect(invalidNew.sql).toBe('');
    expect(invalidNew.errors.length).toBeGreaterThanOrEqual(8);
  });
});
