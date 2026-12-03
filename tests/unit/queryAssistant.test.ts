import { describe, expect, it } from 'vitest';
import { assistantRequest } from '../../src/renderer/assistant/QueryAssistant';
import type { SchemaInfo } from '../../src/shared/types';

describe('local query assistant schema context', () => {
  it('includes only chosen tables and relationships whose two ends are selected', () => {
    const schema: SchemaInfo = {
      schemas: ['public'],
      searchPath: ['public'],
      routines: [],
      tables: [
        {
          schema: 'public',
          name: 'customers',
          kind: 'table',
          columns: [{ name: 'id', dataType: 'integer', nullable: false, primaryKey: true }],
        },
        {
          schema: 'public',
          name: 'orders',
          kind: 'table',
          columns: [
            { name: 'customer_id', dataType: 'integer', nullable: false, primaryKey: false },
          ],
        },
      ],
      foreignKeys: [
        {
          schema: 'public',
          table: 'orders',
          columns: ['customer_id'],
          referencedSchema: 'public',
          referencedTable: 'customers',
          referencedColumns: ['id'],
        },
      ],
    };
    const selected = new Set([JSON.stringify(['public', 'orders'])]);
    const one = assistantRequest('Count orders', schema, selected, null, 'captured-session', false);
    expect(one.tables.map((table) => table.name)).toEqual(['orders']);
    expect(one.foreignKeys).toEqual([]);
    selected.add(JSON.stringify(['public', 'customers']));
    expect(
      assistantRequest('Join orders', schema, selected, null, null, false).foreignKeys,
    ).toEqual(schema.foreignKeys);
    expect(one.currentSql).toBeNull();
    expect(one.connectionId).toBe('captured-session');
    expect(one.searchPath).toEqual(['public']);
    expect(Object.keys(one).sort()).toEqual([
      'automatic',
      'connectionId',
      'currentSql',
      'foreignKeys',
      'prompt',
      'searchPath',
      'tables',
    ]);
  });
  it('defaults to automatic discovery without sending cached table selections', () => {
    const request = assistantRequest(
      'Find the biggest buyers',
      { schemas: ['sales'], searchPath: ['sales'], tables: [], routines: [] },
      new Set(),
      null,
      'live-session',
    );
    expect(request.automatic).toBe(true);
    expect(request.tables).toEqual([]);
    expect(request.foreignKeys).toEqual([]);
    expect(request.searchPath).toEqual(['sales']);
    expect(request.connectionId).toBe('live-session');
  });
  it('handles offline SQL drafting without schema or a database connection', () => {
    expect(assistantRequest('Improve this draft', null, new Set(), 'SELECT 1;')).toEqual({
      automatic: true,
      prompt: 'Improve this draft',
      tables: [],
      foreignKeys: [],
      currentSql: 'SELECT 1;',
      connectionId: null,
      searchPath: [],
    });
  });
  it('includes a captured diagnostic only for the explicit fix action', () => {
    const fix = assistantRequest(
      'Fix this query',
      null,
      new Set(),
      'SELECT missing FROM customers;',
      'captured',
      true,
      'fix',
      'SQLSTATE 42703\nColumn does not exist',
    );
    expect(fix.mode).toBe('fix');
    expect(fix.errorContext).toContain('42703');
    const explanation = assistantRequest(
      'Explain this query',
      null,
      new Set(),
      'SELECT 1;',
      null,
      true,
      'explain',
      'Should not be sent',
    );
    expect(explanation.mode).toBe('explain');
    expect(explanation.errorContext).toBeUndefined();
    expect(explanation.currentSql).toBe('SELECT 1;');
  });
});
