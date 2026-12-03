import { describe, expect, it } from 'vitest';
import type { ObjectDefinition, ObjectDefinitionTarget, SchemaInfo } from '../../src/shared/types';
import {
  definitionDeclarations,
  definitionKey,
  definitionSymbol,
  definitionTarget,
} from '../../src/renderer/editor/definitionNavigation';

const table: ObjectDefinitionTarget = { kind: 'table', schema: 'public', name: 'birds' };
const column: ObjectDefinitionTarget = {
  kind: 'column',
  schema: 'public',
  table: 'birds',
  name: 'band_id',
};
const metadata: SchemaInfo = {
  schemas: ['archive', 'public'],
  searchPath: ['public'],
  tables: [
    { schema: 'archive', name: 'birds', kind: 'table', columns: [] },
    {
      schema: 'public',
      name: 'birds',
      kind: 'table',
      columns: [{ name: 'band_id', dataType: 'uuid', nullable: false, primaryKey: true }],
    },
  ],
  routines: [
    { schema: 'archive', name: 'tag', arguments: 'text', returnType: 'text' },
    { schema: 'public', name: 'tag', arguments: 'integer', returnType: 'text' },
    { schema: 'public', name: 'tag', arguments: 'text', returnType: 'uuid' },
  ],
  types: [{ schema: 'public', name: 'plumage', kind: 'enum', values: ['juvenile', 'adult'] }],
};

describe('DDL source navigation', () => {
  it('opens aliases and result-column labels at the canonical relation and shares its DDL tab', () => {
    const relation = definitionSymbol(table, metadata);
    expect(relation.tableInfo).toBe(metadata.tables[1]);
    expect(definitionTarget({ ...relation, kind: 'alias', name: 'b' })).toEqual(table);
    const field = definitionSymbol(column, metadata);
    expect(field).toMatchObject({
      tableInfo: metadata.tables[1],
      columnInfo: metadata.tables[1].columns[0],
      dataType: 'uuid',
    });
    expect(definitionTarget({ ...field, name: 'tag' })).toEqual(column);
    expect(definitionKey('staging', column)).toBe(definitionKey('staging', table));
    expect(definitionKey('production', column)).not.toBe(definitionKey('staging', table));
    expect(definitionKey('staging', { ...table, schema: 'archive' })).not.toBe(
      definitionKey('staging', table),
    );
  });

  it('distinguishes overloaded routines and preserves a procedure signature without catalog metadata', () => {
    const target: ObjectDefinitionTarget = {
      kind: 'routine',
      schema: 'public',
      name: 'tag',
      arguments: 'text',
    };
    const exact = definitionSymbol(target, metadata);
    expect(exact.routineInfo).toBe(metadata.routines[2]);
    expect(exact.dataType).toBe('uuid');
    expect(definitionTarget(exact)).toEqual({ ...target, routineKind: 'function' });
    const procedure = { ...target, routineKind: 'procedure' } as const;
    expect(definitionTarget(definitionSymbol(procedure, metadata))).toEqual(procedure);
    expect(definitionSymbol(procedure, null).dataType).toBe('unknown');
    expect(definitionKey('staging', target)).not.toBe(
      definitionKey('staging', { ...target, arguments: 'integer' }),
    );
    expect(definitionKey('staging', target)).not.toBe(definitionKey('staging', procedure));
  });

  it('keeps valid declaration offsets after a Unicode comment through the end of the document', () => {
    const type: ObjectDefinitionTarget = { kind: 'type', schema: 'public', name: 'plumage' };
    const sql = '-- 🦆\nCREATE TYPE public.plumage';
    const from = sql.indexOf('plumage'),
      to = sql.length;
    const declaration = { target: type, from, to };
    const definition: ObjectDefinition = {
      target: type,
      title: 'public.plumage',
      sql,
      origin: 'catalog',
      warnings: [],
      declarations: [
        declaration,
        ...[
          [-1, to],
          [from, from],
          [to, from],
          [from, to + 1],
          [from + 0.5, to],
        ].map(([from, to]) => ({ target: type, from, to })),
      ],
    };
    const links = definitionDeclarations(definition, metadata);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ from, to, symbol: { typeInfo: metadata.types![0] } });
    expect(definitionTarget(links[0].symbol)).toEqual(type);
    expect(definitionSymbol(column, null).columnInfo).toBeUndefined();
  });

  it('leaves unresolved names and query-local symbols in the editor', () => {
    const symbol = { id: 'q', name: 'q', schema: 'public' };
    expect(definitionTarget({ ...symbol, kind: 'table', schema: undefined })).toBeNull();
    for (const kind of ['alias', 'column', 'routine', 'cte'] as const) {
      expect(definitionTarget({ ...symbol, kind })).toBeNull();
    }
  });
});
