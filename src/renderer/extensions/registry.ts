import type { GridColumn, SchemaInfo, StatementResult } from '../../shared/types';
import { hstoreExtension } from './hstore';
import { ltreeExtension } from './ltree';
import { pgCronExtension } from './pg_cron';
import { pgStatStatementsExtension } from './pg_stat_statements';
import { pgTrgmExtension } from './pg_trgm';
import { pgvectorExtension } from './pgvector';
import { postgisExtension } from './postgis';
import { timescaledbExtension } from './timescaledb';
import type {
  ExtensionColumnContext,
  ExtensionColumnSqlAction,
  ExtensionExportFormat,
  ExtensionResultView,
  PostgresExtensionPlugin,
} from './types';

export interface ExtensionRegistry {
  list(): PostgresExtensionPlugin[];
  findByName(pgExtensionName: string): PostgresExtensionPlugin | null;
  installed(schema?: SchemaInfo | null): PostgresExtensionPlugin[];
  findColumnExtension(context: ExtensionColumnContext): PostgresExtensionPlugin | null;
  findGridColumnExtension(
    column: GridColumn,
    schema?: SchemaInfo | null,
  ): PostgresExtensionPlugin | null;
  findResultExtensionViews(
    statement: StatementResult,
    schema?: SchemaInfo | null,
  ): ExtensionResultView[];
  findResultExportFormats(
    statement: StatementResult,
    schema?: SchemaInfo | null,
  ): ExtensionExportFormat[];
  findColumnSqlActions(
    column: { dataType?: string | null; name: string },
    schema?: SchemaInfo | null,
  ): Array<{ plugin: PostgresExtensionPlugin; actions: ExtensionColumnSqlAction[] }>;
  unqualifiedTypes(): Set<string>;
}

export function createExtensionRegistry(
  initialPlugins: readonly PostgresExtensionPlugin[] = [],
): ExtensionRegistry {
  const plugins = [...initialPlugins];

  function findByName(pgExtensionName: string): PostgresExtensionPlugin | null {
    const normalized = pgExtensionName.trim().toLowerCase();
    return (
      plugins.find((plugin) =>
        plugin.pgExtensionNames.some((name) => name.toLowerCase() === normalized),
      ) ?? null
    );
  }

  function installed(schema?: SchemaInfo | null): PostgresExtensionPlugin[] {
    if (!schema?.extensions?.length) return [];
    const installedNames = new Set(schema.extensions.map((ext) => ext.name.toLowerCase()));
    return plugins.filter((plugin) =>
      plugin.pgExtensionNames.some((name) => installedNames.has(name.toLowerCase())),
    );
  }

  function findColumnExtension(context: ExtensionColumnContext): PostgresExtensionPlugin | null {
    return plugins.find((plugin) => plugin.matchesColumn(context)) ?? null;
  }

  function findGridColumnExtension(
    column: GridColumn,
    schema?: SchemaInfo | null,
  ): PostgresExtensionPlugin | null {
    return (
      plugins.find((plugin) =>
        plugin.matchesGridColumn
          ? plugin.matchesGridColumn(column, schema)
          : plugin.matchesColumn({
              column: { name: column.name, dataTypeId: 0, dataType: column.dataType },
              gridColumn: column,
              schema,
            }),
      ) ?? null
    );
  }

  function findResultExtensionViews(
    statement: StatementResult,
    schema?: SchemaInfo | null,
  ): ExtensionResultView[] {
    return plugins.flatMap((plugin) =>
      (plugin.resultViews ?? []).filter((view) => view.supports(statement, schema)),
    );
  }

  function findResultExportFormats(
    statement: StatementResult,
    schema?: SchemaInfo | null,
  ): ExtensionExportFormat[] {
    return plugins.flatMap((plugin) =>
      (plugin.exportFormats ?? []).filter((format) => format.supports(statement, schema)),
    );
  }

  function findColumnSqlActions(
    column: { dataType?: string | null; name: string },
    schema?: SchemaInfo | null,
  ): Array<{ plugin: PostgresExtensionPlugin; actions: ExtensionColumnSqlAction[] }> {
    const context: ExtensionColumnContext = {
      column: { name: column.name, dataTypeId: 0, dataType: column.dataType ?? undefined },
      schema,
    };
    return plugins.flatMap((plugin) =>
      plugin.columnSqlActions?.length && plugin.matchesColumn(context)
        ? [{ plugin, actions: plugin.columnSqlActions }]
        : [],
    );
  }

  function unqualifiedTypes(): Set<string> {
    const types = new Set<string>();
    for (const plugin of plugins) {
      for (const name of plugin.completion?.unqualifiedTypes ?? []) {
        types.add(name.toLowerCase());
      }
    }
    return types;
  }

  return {
    list: () => [...plugins],
    findByName,
    installed,
    findColumnExtension,
    findGridColumnExtension,
    findResultExtensionViews,
    findResultExportFormats,
    findColumnSqlActions,
    unqualifiedTypes,
  };
}

export const extensionRegistry = createExtensionRegistry([
  postgisExtension,
  pgvectorExtension,
  timescaledbExtension,
  pgCronExtension,
  ltreeExtension,
  hstoreExtension,
  pgTrgmExtension,
  pgStatStatementsExtension,
]);

export const registeredExtensions = extensionRegistry.list();

export const findExtensionByName = (pgExtensionName: string) =>
  extensionRegistry.findByName(pgExtensionName);

export const installedExtensionPlugins = (schema?: SchemaInfo | null) =>
  extensionRegistry.installed(schema);

export const findColumnExtension = (context: ExtensionColumnContext) =>
  extensionRegistry.findColumnExtension(context);

export const findGridColumnExtension = (column: GridColumn, schema?: SchemaInfo | null) =>
  extensionRegistry.findGridColumnExtension(column, schema);

export const findResultExtensionViews = (statement: StatementResult, schema?: SchemaInfo | null) =>
  extensionRegistry.findResultExtensionViews(statement, schema);

export const findResultExportFormats = (statement: StatementResult, schema?: SchemaInfo | null) =>
  extensionRegistry.findResultExportFormats(statement, schema);

export const findColumnSqlActions = (
  column: { dataType?: string | null; name: string },
  schema?: SchemaInfo | null,
) => extensionRegistry.findColumnSqlActions(column, schema);

export const registeredExtensionUnqualifiedTypes = () => extensionRegistry.unqualifiedTypes();
