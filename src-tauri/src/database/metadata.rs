use super::{
    AppError, CatalogLoadRequest, ColumnInfo, Connected, ConnectionConfig, DatabaseExtensionInfo,
    DatabaseService, DatabaseTypeInfo, ForeignKeyInfo, METADATA_TIMEOUT, Operation, OperationGuard,
    RoutineInfo, SchemaInfo, TableInfo, catalog,
};
use std::collections::BTreeMap;
use tokio::time::timeout;

struct CatalogLease {
    operation: Option<OperationGuard>,
    connection: Connected,
    transaction_open: bool,
}

impl CatalogLease {
    async fn finish(&mut self) -> Result<(), AppError> {
        let rollback = timeout(
            METADATA_TIMEOUT,
            self.connection.control.client.batch_execute("ROLLBACK"),
        )
        .await;
        self.transaction_open = false;
        if !matches!(rollback, Ok(Ok(()))) {
            self.connection.control.driver.abort();
            return Err(AppError::message(
                "The catalog connection could not be reset. Your SQL transaction was left untouched; roll it back before reconnecting.",
            ));
        }
        Ok(())
    }
}

impl Drop for CatalogLease {
    fn drop(&mut self) {
        if !self.transaction_open {
            return;
        }
        let Some(operation) = self.operation.take() else {
            return;
        };
        let connection = self.connection.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                if !matches!(
                    timeout(
                        METADATA_TIMEOUT,
                        connection.control.client.batch_execute("ROLLBACK")
                    )
                    .await,
                    Ok(Ok(()))
                ) {
                    connection.control.driver.abort();
                }
                drop(operation);
            });
        }
    }
}

impl DatabaseService {
    pub async fn schema_structure(
        config: ConnectionConfig,
        schema: String,
    ) -> Result<crate::schema_design::SchemaSnapshot, AppError> {
        crate::schema_design::validate_schema(&schema)?;
        let (_, connection) = Self::connect_one_shot(config, "Inspect Schema Structure").await?;
        timeout(METADATA_TIMEOUT, async {
            connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'; SET LOCAL lock_timeout = '2s'").await?;
            let result = crate::schema_design::snapshot(&connection.control.client, schema).await;
            let finished = connection.control.client.batch_execute("ROLLBACK").await;
            let snapshot = result?;
            finished?;
            Ok::<_, AppError>(snapshot)
        }).await.map_err(|_| AppError::message("Inspecting schema structure timed out."))?
    }

    pub async fn table_comparison_rows(
        config: ConnectionConfig,
        schema: String,
        table: String,
    ) -> Result<super::StatementResult, AppError> {
        if [&schema, &table]
            .iter()
            .any(|name| name.is_empty() || name.len() > 63 || name.contains('\0'))
        {
            return Err(AppError::message(
                "Choose an exact PostgreSQL schema and table name.",
            ));
        }
        let (_, connection) = Self::connect_one_shot(config, "Compare Table Rows").await?;
        let client = &connection.control.client;
        timeout(METADATA_TIMEOUT, async {
            client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'; SET LOCAL lock_timeout = '2s'; SET LOCAL search_path = pg_catalog; SET LOCAL TimeZone = 'UTC'; SET LOCAL DateStyle = 'ISO, YMD'; SET LOCAL IntervalStyle = 'iso_8601'; SET LOCAL bytea_output = 'hex'; SET LOCAL extra_float_digits = 3").await?;
            let result = crate::schema_design::comparison_rows(client, &schema, &table).await;
            let finished = client.batch_execute("ROLLBACK").await;
            let rows = result?;
            finished?;
            Ok::<_, AppError>(rows)
        }).await.map_err(|_| AppError::message("Reading table rows for comparison timed out."))?
    }

    pub async fn object_definition(
        config: ConnectionConfig,
        target: crate::definitions::ObjectDefinitionTarget,
    ) -> Result<crate::definitions::ObjectDefinition, AppError> {
        target.validate()?;
        let (_, connection) = Self::connect_one_shot(config, "Load Definition").await?;
        timeout(METADATA_TIMEOUT, async {
            connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'").await?;
            let result = crate::definitions::definition(&connection.control.client, target).await;
            let finished = connection.control.client.batch_execute("ROLLBACK").await;
            let definition = result?;
            finished?;
            Ok::<_, AppError>(definition)
        }).await.map_err(|_| AppError::message("Loading definition source timed out."))?
    }
    pub async fn object_usages(
        config: ConnectionConfig,
        target: crate::definitions::ObjectDefinitionTarget,
    ) -> Result<crate::definitions::ObjectUsages, AppError> {
        target.validate()?;
        let (_, connection) = Self::connect_one_shot(config, "Find Catalog Dependencies").await?;
        timeout(METADATA_TIMEOUT, async {
            connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'").await?;
            let result = crate::definitions::usages(&connection.control.client, target).await;
            let finished = connection.control.client.batch_execute("ROLLBACK").await;
            let usages = result?;
            finished?;
            Ok::<_, AppError>(usages)
        }).await.map_err(|_| AppError::message("Finding catalog dependencies timed out."))?
    }
    pub async fn introspect_source(config: ConnectionConfig) -> Result<SchemaInfo, AppError> {
        Self::introspect_catalog(config, CatalogLoadRequest::Full).await
    }

    pub async fn introspect_catalog(
        config: ConnectionConfig,
        request: CatalogLoadRequest,
    ) -> Result<SchemaInfo, AppError> {
        request.validate()?;
        let (_, connection) = Self::connect_one_shot(config, "Introspect").await?;
        timeout(METADATA_TIMEOUT, async {
            connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'; SET LOCAL lock_timeout = '2s'").await?;
            let result = catalog::load(&connection, request).await;
            let finished = connection.control.client.batch_execute("ROLLBACK").await;
            let schema = result?;
            finished?;
            Ok::<_, AppError>(schema)
        })
        .await
        .map_err(|_| AppError::message("Schema refresh timed out."))?
    }

    pub async fn introspect_table(
        config: ConnectionConfig,
        schema: String,
        table: String,
    ) -> Result<Option<TableInfo>, AppError> {
        if schema.is_empty()
            || table.is_empty()
            || schema.contains('\0')
            || table.contains('\0')
            || schema.len() > 512
            || table.len() > 512
        {
            return Err(AppError::message(
                "Select a valid table from the database explorer.",
            ));
        }
        let (_, connection) = Self::connect_one_shot(config, "Refresh Selected Object").await?;
        let tables = timeout(
            METADATA_TIMEOUT,
            introspect_relations(&connection, Some((&schema, &table))),
        )
        .await
        .map_err(|_| AppError::message("Selected object refresh timed out."))??;
        Ok(tables.into_iter().next())
    }

    pub async fn schema(&self) -> Result<SchemaInfo, AppError> {
        self.catalog(CatalogLoadRequest::Full).await
    }

    pub async fn catalog(&self, request: CatalogLoadRequest) -> Result<SchemaInfo, AppError> {
        request.validate()?;
        let (operation, connection) = self.begin(Operation::Refresh)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let mut lease = CatalogLease {
            operation: Some(operation),
            connection: connection.clone(),
            transaction_open: true,
        };
        let result = timeout(METADATA_TIMEOUT, async {
            connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'; SET LOCAL lock_timeout = '2s'").await?;
            catalog::load(&connection, request).await
        }).await.map_err(|_| AppError::message("Schema refresh timed out."));
        lease.finish().await?;
        result?
    }
}

pub(super) async fn session_search_path(connection: &Connected) -> Result<Vec<String>, AppError> {
    if let Ok(row) = connection
        .query
        .client
        .query_one("SELECT pg_catalog.current_schemas(false)::text[]", &[])
        .await
    {
        return Ok(row.get(0));
    }
    Ok(connection
        .control
        .client
        .query_one("SELECT pg_catalog.current_schemas(false)::text[]", &[])
        .await?
        .get(0))
}

pub(super) async fn introspect_extensions(
    connection: &Connected,
) -> Result<Vec<DatabaseExtensionInfo>, AppError> {
    let rows = connection
        .control
        .client
        .query(
            "SELECT e.extname::text, n.nspname::text, e.extversion::text,
            NULLIF(pg_catalog.left(pg_catalog.obj_description(e.oid, 'pg_extension'), 512), '') ||
                CASE WHEN pg_catalog.length(pg_catalog.obj_description(e.oid, 'pg_extension')) > 512 THEN '…' ELSE '' END
            FROM pg_catalog.pg_extension e
            JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
            ORDER BY e.extname",
            &[],
        )
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| DatabaseExtensionInfo {
            name: row.get(0),
            schema: row.get(1),
            version: row.get(2),
            comment: row.get(3),
        })
        .collect())
}

pub(super) async fn introspect(connection: &Connected) -> Result<SchemaInfo, AppError> {
    let search_path = session_search_path(connection).await?;
    let schemas = connection.control.client.query(
        "SELECT nspname::text FROM pg_catalog.pg_namespace WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(oid, 'USAGE') ORDER BY nspname", &[],
    ).await?.iter().map(|row| row.get(0)).collect();
    let extensions = introspect_extensions(connection).await?;
    let tables = introspect_relations(connection, None).await?;
    let routines = connection.control.client.query(
        "SELECT n.nspname::text, p.proname::text, pg_catalog.pg_get_function_identity_arguments(p.oid),
        COALESCE(pg_catalog.pg_get_function_result(p.oid), 'void'), p.prokind::text FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
        AND pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
        AND (n.nspname <> 'pg_catalog' OR p.prokind IN ('f', 'a', 'w'))
        ORDER BY n.nspname, p.proname, p.oid", &[],
    ).await?.iter().map(|row| RoutineInfo {
        schema: row.get(0), name: row.get(1), arguments: row.get(2), return_type: row.get(3),
        kind: Some(match row.get::<_, String>(4).as_str() {
            "p" => "procedure", "a" => "aggregate", "w" => "window", _ => "function",
        }.to_owned()),
    }).collect();
    let foreign_keys = connection.control.client.query(
        "SELECT ns.nspname::text, rel.relname::text,
        pg_catalog.array_agg(src.attname::text ORDER BY keys.ordinality),
        target_ns.nspname::text, target.relname::text,
        pg_catalog.array_agg(dst.attname::text ORDER BY keys.ordinality)
        FROM pg_catalog.pg_constraint fk
        JOIN pg_catalog.pg_class rel ON rel.oid = fk.conrelid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = rel.relnamespace
        JOIN pg_catalog.pg_class target ON target.oid = fk.confrelid
        JOIN pg_catalog.pg_namespace target_ns ON target_ns.oid = target.relnamespace
        CROSS JOIN LATERAL ROWS FROM (pg_catalog.unnest(fk.conkey), pg_catalog.unnest(fk.confkey)) WITH ORDINALITY AS keys(src, dst, ordinality)
        JOIN pg_catalog.pg_attribute src ON src.attrelid = rel.oid AND src.attnum = keys.src
        JOIN pg_catalog.pg_attribute dst ON dst.attrelid = target.oid AND dst.attnum = keys.dst
        WHERE fk.contype = 'f'
        AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
        AND ns.nspname NOT LIKE 'pg_toast%' AND ns.nspname NOT LIKE 'pg_temp_%'
        AND pg_catalog.has_schema_privilege(ns.oid, 'USAGE') AND pg_catalog.has_schema_privilege(target_ns.oid, 'USAGE')
        GROUP BY fk.oid, ns.nspname, rel.relname, target_ns.nspname, target.relname
        ORDER BY ns.nspname, rel.relname, fk.oid", &[],
    ).await?.iter().map(|row| ForeignKeyInfo {
        schema: row.get(0), table: row.get(1), columns: row.get(2),
        referenced_schema: row.get(3), referenced_table: row.get(4), referenced_columns: row.get(5),
    }).collect();
    let types = connection.control.client.query(
        "SELECT n.nspname::text, t.typname::text,
        CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'c' THEN 'composite'
        WHEN 'r' THEN 'range' WHEN 'm' THEN 'multirange' WHEN 'p' THEN 'pseudo' ELSE 'type' END,
        ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder)
        FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
        AND pg_catalog.has_type_privilege(t.oid, 'USAGE') AND t.typisdefined
        AND (t.typelem = 0 OR t.typlen <> -1) AND (t.typtype <> 'c' OR c.relkind = 'c')
        ORDER BY n.nspname, t.typname", &[],
    ).await?.iter().map(|row| DatabaseTypeInfo {
        schema: row.get(0), name: row.get(1), kind: row.get(2), values: row.get(3),
    }).collect();
    Ok(SchemaInfo {
        catalog: None,
        schemas,
        search_path,
        tables,
        routines,
        foreign_keys,
        types,
        extensions,
    })
}

pub(super) async fn introspect_relations(
    connection: &Connected,
    relation: Option<(&str, &str)>,
) -> Result<Vec<TableInfo>, AppError> {
    let catalog = "SELECT n.nspname::text, c.relname::text, c.relkind::text,
        a.attname::text, pg_catalog.format_type(a.atttypid, a.atttypmod),
        NOT a.attnotnull,
        EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid = a.attrelid AND pk.contype = 'p' AND a.attnum = ANY(pk.conkey)),
        NULLIF(pg_catalog.left(pg_catalog.obj_description(c.oid, 'pg_class'), 1024), '') ||
            CASE WHEN pg_catalog.length(pg_catalog.obj_description(c.oid, 'pg_class')) > 1024 THEN '…' ELSE '' END,
        NULLIF(pg_catalog.left(pg_catalog.col_description(c.oid, a.attnum), 1024), '') ||
            CASE WHEN pg_catalog.length(pg_catalog.col_description(c.oid, a.attnum)) > 1024 THEN '…' ELSE '' END,
        ARRAY(
            WITH RECURSIVE column_type(oid, depth) AS (
                SELECT a.atttypid, 0
                UNION ALL
                SELECT CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.typelem END, ct.depth + 1
                FROM column_type ct JOIN pg_catalog.pg_type t ON t.oid = ct.oid
                WHERE ct.depth < 8 AND (t.typtype = 'd' OR (t.typcategory = 'A' AND t.typelem <> 0))
            )
            SELECT e.enumlabel::text FROM pg_catalog.pg_enum e
            JOIN column_type ct ON ct.oid = e.enumtypid
            ORDER BY e.enumsortorder LIMIT 65
        ), c.oid
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
        AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')";
    let scoped = if relation.is_some() {
        " AND n.nspname::text = $1 AND c.relname::text = $2"
    } else {
        ""
    };
    let query = format!("{catalog}{scoped} ORDER BY n.nspname, c.relname, a.attnum");
    let rows = match relation {
        Some((schema, table)) => {
            connection
                .control
                .client
                .query(&query, &[&schema, &table])
                .await?
        }
        None => connection.control.client.query(&query, &[]).await?,
    };
    let mut tables = BTreeMap::new();
    let mut relation_ids = BTreeMap::new();
    for row in rows {
        let schema: String = row.get(0);
        let name: String = row.get(1);
        let kind: String = row.get(2);
        relation_ids.insert(row.get::<_, u32>(10), (schema.clone(), name.clone()));
        let table = tables
            .entry((schema.clone(), name.clone()))
            .or_insert_with(|| TableInfo {
                schema,
                name,
                kind: match kind.as_str() {
                    "v" => "view",
                    "m" => "materialized view",
                    "f" => "foreign table",
                    "p" => "partitioned table",
                    _ => "table",
                }
                .to_owned(),
                columns: Vec::new(),
                comment: row.get(7),
                unique_keys: Vec::new(),
                unique_keys_truncated: false,
            });
        if let Some(name) = row.get::<_, Option<String>>(3) {
            let mut enum_values: Vec<String> = row.get(9);
            let enum_values_truncated = enum_values.len() > 64;
            enum_values.truncate(64);
            table.columns.push(ColumnInfo {
                name,
                data_type: row.get(4),
                nullable: row.get(5),
                primary_key: row.get(6),
                comment: row.get(8),
                enum_values,
                enum_values_truncated,
            });
        }
    }
    if !relation_ids.is_empty() {
        let ids: Vec<_> = relation_ids.keys().copied().collect();
        let constraints = connection.control.client.query(
            "SELECT selected.oid, keys.columns, keys.column_count
            FROM pg_catalog.unnest($1::oid[]) AS selected(oid)
            CROSS JOIN LATERAL (
                SELECT ARRAY(
                    SELECT a.attname::text
                    FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS key(attnum, ord)
                    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = key.attnum AND NOT a.attisdropped
                    ORDER BY key.ord LIMIT 65
                ) AS columns, pg_catalog.cardinality(c.conkey) AS column_count
                FROM pg_catalog.pg_constraint c
                JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
                WHERE c.conrelid = selected.oid AND c.contype = 'u' AND c.convalidated
                    AND i.indisunique AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL
                ORDER BY pg_catalog.cardinality(c.conkey), c.conname, c.oid LIMIT 17
            ) AS keys",
            &[&ids],
        ).await?;
        for constraint in constraints {
            let id: u32 = constraint.get(0);
            let Some(table) = relation_ids.get(&id).and_then(|key| tables.get_mut(key)) else {
                continue;
            };
            let columns: Vec<String> = constraint.get(1);
            let column_count: i32 = constraint.get(2);
            if table.unique_keys.len() >= 16
                || columns.is_empty()
                || columns.len() > 64
                || column_count as usize != columns.len()
                || serde_json::to_vec(&table.unique_keys)
                    .map_or(usize::MAX, |value| value.len())
                    .saturating_add(
                        serde_json::to_vec(&columns).map_or(usize::MAX, |value| value.len()),
                    )
                    .saturating_add(1)
                    > 8192
            {
                table.unique_keys_truncated = true;
            } else {
                table.unique_keys.push(columns);
            }
        }
    }
    Ok(tables.into_values().collect())
}
