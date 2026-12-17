use super::sql::bind_relation;
use super::{
    Attribute, GridColumn, GridDescriptor, SNAPSHOT_BYTES, Snapshot, editable_select, quote, token,
};
use crate::database::{AppError, StatementResult};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use tokio_postgres::Client;

pub(crate) async fn inspect(
    client: &Client,
    sql: &str,
    result: &mut StatementResult,
) -> Result<Option<Snapshot>, AppError> {
    if result.read_only_reason.is_some() {
        return Ok(None);
    }
    if result
        .rows
        .iter()
        .flatten()
        .map(|value| value.as_str().map_or(4, str::len))
        .sum::<usize>()
        > SNAPSHOT_BYTES
    {
        result.read_only_reason = Some("This result is too large to retain a safe editing snapshot. Select fewer rows or columns.".into());
        return Ok(None);
    }
    if !editable_select(sql) {
        result.read_only_reason = Some("Only a single-table SELECT with direct columns and the complete primary key can be edited. Open a table to edit its rows.".into());
        return Ok(None);
    }
    let prepared = client.prepare(sql).await?;
    let columns = prepared.columns();
    if columns.len() != result.columns.len() || columns.is_empty() {
        result.read_only_reason = Some("This result does not identify a writable table.".into());
        return Ok(None);
    }
    let oid = columns[0].table_oid().unwrap_or(0);
    if oid == 0
        || columns
            .iter()
            .any(|column| column.table_oid() != Some(oid) || column.column_id().unwrap_or(0) <= 0)
    {
        result.read_only_reason =
            Some("Computed columns and results from multiple tables are read-only.".into());
        return Ok(None);
    }
    let catalog = client.query(
        "SELECT n.nspname, c.relname, c.relkind::text, a.attnum, a.attname, NOT a.attnotnull,
         a.atthasdef OR a.attidentity <> '', a.attgenerated <> '' OR a.attidentity = 'a',
         EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid = a.attrelid AND pk.contype = 'p' AND a.attnum = ANY(pk.conkey)),
         tn.nspname, t.typname, t.oid, c.relhassubclass, pg_catalog.format_type(a.atttypid, a.atttypmod), ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e WHERE e.enumtypid = COALESCE(NULLIF(t.typbasetype, 0), t.oid) ORDER BY e.enumsortorder LIMIT 65),
         element.typdelim
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
         JOIN pg_catalog.pg_type t ON t.oid = a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace
         LEFT JOIN pg_catalog.pg_type element ON element.oid = t.typelem AND element.typarray = t.oid
         WHERE c.oid = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum", &[&oid]).await?;
    let Some(first) = catalog.first() else {
        result.read_only_reason = Some("The original table no longer exists.".into());
        return Ok(None);
    };
    let kind: String = first.get(2);
    if kind != "r" && kind != "p" {
        result.read_only_reason =
            Some("Views, foreign tables, and derived results are read-only.".into());
        return Ok(None);
    }
    if kind == "r" && first.get::<_, bool>(12) {
        result.read_only_reason = Some("Tables with ordinary inheritance children do not have a globally unique primary key. Open an individual child table to edit or page rows safely.".into());
        return Ok(None);
    }
    let schema: String = first.get(0);
    let table: String = first.get(1);
    let attributes: BTreeMap<i16, Attribute> = catalog
        .iter()
        .map(|row| {
            let number = row.get(3);
            (
                number,
                Attribute {
                    number,
                    column: GridColumn {
                        name: row.get(4),
                        nullable: row.get(5),
                        has_default: row.get(6),
                        generated: row.get(7),
                        primary_key: row.get(8),
                        data_type: row.get(13),
                        enum_values: row.get(14),
                        array_delimiter: row.get::<_, Option<i8>>(15).map(|c| char::from(c as u8)),
                    },
                    type_oid: row.get(11),
                    sql_type: format!(
                        "{}.{}",
                        quote(&row.get::<_, String>(9)),
                        quote(&row.get::<_, String>(10))
                    ),
                },
            )
        })
        .collect();
    let keys: BTreeSet<i16> = attributes
        .values()
        .filter(|attribute| attribute.column.primary_key)
        .map(|attribute| attribute.number)
        .collect();
    let projected: BTreeSet<i16> = columns
        .iter()
        .filter_map(|column| column.column_id())
        .collect();
    if keys.is_empty() || !keys.is_subset(&projected) || projected.len() != columns.len() {
        result.read_only_reason =
            Some("Include each primary-key column exactly once to edit this table safely.".into());
        return Ok(None);
    }
    let aligned: Vec<Attribute> = columns
        .iter()
        .filter_map(|column| attributes.get(&column.column_id()?).cloned())
        .collect();
    if aligned.len() != columns.len() || !unique_rows(&aligned, &result.rows) {
        result.read_only_reason =
            Some("The result does not have unique primary-key identities.".into());
        return Ok(None);
    }
    for (column, (prepared, attribute)) in
        result.columns.iter_mut().zip(columns.iter().zip(&aligned))
    {
        column.data_type_id = prepared.type_().oid();
        column.data_type = Some(attribute.column.data_type.clone());
    }
    let result_id = token()?;
    let descriptor = GridDescriptor {
        read_only: false,
        token: result_id.clone(),
        result_id,
        schema: schema.clone(),
        table: table.clone(),
        columns: aligned
            .iter()
            .map(|attribute| attribute.column.clone())
            .collect(),
    };
    let schemas: Vec<String> = client
        .query_one("SELECT pg_catalog.current_schemas(true)", &[])
        .await?
        .get(0);
    result.edit = Some(descriptor.clone());
    result.read_only_reason = None;
    Ok(Some(Snapshot {
        sql: sql.to_owned(),
        bound_sql: Some(bind_relation(
            sql,
            &format!("{}.{}", quote(&schema), quote(&table)),
        )?),
        search_path: schemas
            .iter()
            .map(|schema| quote(schema))
            .collect::<Vec<_>>()
            .join(", "),
        relation: format!("{}.{}", quote(&schema), quote(&table)),
        oid,
        descriptor,
        attributes: aligned,
        rows: result.rows.clone(),
        page: None,
        labels: result
            .columns
            .iter()
            .map(|column| column.name.clone())
            .collect(),
    }))
}

pub(super) async fn validate_snapshot(
    client: &Client,
    snapshot: &Snapshot,
    lock: &str,
) -> Result<(), AppError> {
    client
        .batch_execute(&format!(
            "LOCK TABLE {} IN {} MODE",
            snapshot.relation, lock
        ))
        .await?;
    let row = client
        .query_one(
            "SELECT pg_catalog.to_regclass($1)::oid",
            &[&snapshot.relation],
        )
        .await?;
    if row.get::<_, Option<u32>>(0) != Some(snapshot.oid) {
        return Err(AppError::message(
            "The table was replaced. Open it again before paging.",
        ));
    }
    let relation_kind = client
        .query_one(
            "SELECT relkind::text, relhassubclass FROM pg_catalog.pg_class WHERE oid = $1",
            &[&snapshot.oid],
        )
        .await?;
    if relation_kind.get::<_, String>(0) == "r" && relation_kind.get::<_, bool>(1) {
        return Err(AppError::message(
            "The table now has inheritance children. Open an individual child table before paging.",
        ));
    }
    let attributes = client.query("SELECT a.attnum, a.attname, tn.nspname, t.typname, EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid = a.attrelid AND pk.contype = 'p' AND a.attnum = ANY(pk.conkey)), t.oid FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped", &[&snapshot.oid]).await?;
    let current_keys: BTreeSet<i16> = attributes
        .iter()
        .filter(|row| row.get::<_, bool>(4))
        .map(|row| row.get(0))
        .collect();
    let original_keys: BTreeSet<i16> = snapshot
        .attributes
        .iter()
        .filter(|attribute| attribute.column.primary_key)
        .map(|attribute| attribute.number)
        .collect();
    if current_keys != original_keys {
        return Err(AppError::message(
            "The primary-key definition changed. Open the table again before paging.",
        ));
    }
    if snapshot.attributes.iter().any(|original| {
        attributes
            .iter()
            .find(|row| row.get::<_, i16>(0) == original.number)
            .is_none_or(|row| {
                row.get::<_, String>(1) != original.column.name
                    || format!(
                        "{}.{}",
                        quote(&row.get::<_, String>(2)),
                        quote(&row.get::<_, String>(3))
                    ) != original.sql_type
                    || row.get::<_, bool>(4) != original.column.primary_key
                    || row.get::<_, u32>(5) != original.type_oid
            })
    }) {
        return Err(AppError::message(
            "The table or primary-key definition changed. Open it again before paging.",
        ));
    }
    let prepared = client
        .prepare(snapshot.bound_sql.as_deref().unwrap_or(&snapshot.sql))
        .await?;
    if prepared.columns().len() != snapshot.attributes.len()
        || prepared
            .columns()
            .iter()
            .zip(&snapshot.attributes)
            .any(|(column, attribute)| {
                column.table_oid() != Some(snapshot.oid)
                    || column.column_id() != Some(attribute.number)
            })
    {
        return Err(AppError::message(
            "The result now refers to a replaced table or column definition. Refresh it before editing.",
        ));
    }
    Ok(())
}

pub(super) fn unique_rows(attributes: &[Attribute], rows: &[Vec<Value>]) -> bool {
    let key_indices: Vec<usize> = attributes
        .iter()
        .enumerate()
        .filter(|(_, attribute)| attribute.column.primary_key)
        .map(|(index, _)| index)
        .collect();
    let mut seen = BTreeSet::new();
    rows.iter().all(|row| {
        if row.len() != attributes.len() {
            return false;
        }
        let keys: Option<Vec<String>> = key_indices
            .iter()
            .map(|index| row[*index].as_str().map(str::to_owned))
            .collect();
        keys.is_some_and(|keys| seen.insert(keys))
    })
}

pub(crate) async fn describe_result_columns(
    client: &Client,
    sql: &str,
    result: &mut StatementResult,
) -> Result<(), AppError> {
    if result.columns.is_empty() {
        return Ok(());
    }
    let prepared = client.prepare(sql).await?;
    let columns = prepared.columns();
    if columns.len() != result.columns.len() {
        return Ok(());
    }
    let mut type_oids = BTreeSet::new();
    let mut table_columns: Vec<(u32, i16)> = Vec::new();
    for (column, prepared_column) in result.columns.iter_mut().zip(columns) {
        let type_oid = prepared_column.type_().oid();
        column.data_type_id = type_oid;
        type_oids.insert(type_oid);
        if let (Some(table_oid), Some(column_id)) =
            (prepared_column.table_oid(), prepared_column.column_id())
            && table_oid > 0
            && column_id > 0
        {
            table_columns.push((table_oid, column_id));
        }
    }
    let mut type_names: BTreeMap<u32, String> = BTreeMap::new();
    if !type_oids.is_empty() {
        let oids: Vec<u32> = type_oids.into_iter().collect();
        let rows = client
            .query(
                "SELECT t.oid, CASE WHEN n.nspname = 'pg_catalog' THEN pg_catalog.format_type(t.oid, -1) ELSE pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(t.typname) END
                 FROM pg_catalog.pg_type t
                 JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
                 WHERE t.oid = ANY($1::oid[])",
                &[&oids],
            )
            .await?;
        for row in rows {
            type_names.insert(row.get(0), row.get(1));
        }
    }
    let mut attribute_types: BTreeMap<(u32, i16), String> = BTreeMap::new();
    if !table_columns.is_empty() {
        let relids: Vec<u32> = table_columns.iter().map(|(relid, _)| *relid).collect();
        let attnums: Vec<i16> = table_columns.iter().map(|(_, attnum)| *attnum).collect();
        let rows = client
            .query(
                "SELECT a.attrelid, a.attnum, pg_catalog.format_type(a.atttypid, a.atttypmod)
                 FROM ROWS FROM (pg_catalog.unnest($1::oid[]), pg_catalog.unnest($2::int2[])) AS col(relid, attnum)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid = col.relid AND a.attnum = col.attnum AND NOT a.attisdropped",
                &[&relids, &attnums],
            )
            .await?;
        for row in rows {
            attribute_types.insert((row.get(0), row.get(1)), row.get(2));
        }
    }
    for (column, prepared_column) in result.columns.iter_mut().zip(columns) {
        let resolved = prepared_column
            .table_oid()
            .zip(prepared_column.column_id())
            .and_then(|key| attribute_types.get(&key).cloned())
            .or_else(|| type_names.get(&column.data_type_id).cloned());
        if let Some(data_type) = resolved {
            column.data_type = Some(data_type);
        }
    }
    Ok(())
}
