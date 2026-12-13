use super::cache::metadata_size;
use super::inspection::{unique_rows, validate_snapshot};
use super::results;
use super::sql::{bind_relation, initial_sort};
use super::{
    GridDirection, GridFilter, GridFilterOperator, GridPage, GridRestoreFilter, GridRestoreSort,
    GridRestoreSpec, GridSort, ROW_LIMIT, Snapshot, inspect, pageable_select, quote, token,
};
use crate::database::{AppError, QueryResult, ResultColumn, StatementResult};
use std::collections::BTreeSet;
use std::time::Instant;
use tokio_postgres::Client;
use tokio_postgres::types::ToSql;

async fn prepare_page(
    client: &Client,
    sql: &str,
) -> Result<Option<(Snapshot, Vec<GridSort>)>, AppError> {
    if !pageable_select(sql) {
        return Ok(None);
    }
    let prepared = client.prepare(sql).await?;
    let mut statement = StatementResult {
        columns: prepared
            .columns()
            .iter()
            .map(|column| ResultColumn {
                name: column.name().into(),
                data_type_id: column.type_().oid(),
                data_type: None,
            })
            .collect(),
        ..StatementResult::default()
    };
    let Some(mut snapshot) = inspect(client, sql, &mut statement).await? else {
        return Ok(None);
    };
    let Some(sort) = initial_sort(sql, &snapshot) else {
        return Ok(None);
    };
    snapshot.bound_sql = Some(bind_relation(sql, &snapshot.relation)?);
    Ok(Some((snapshot, sort)))
}

pub(crate) async fn initial_page(
    client: &Client,
    sql: &str,
) -> Result<Option<(QueryResult, Snapshot)>, AppError> {
    let Some((snapshot, sort)) = prepare_page(client, sql).await? else {
        return Ok(None);
    };
    let page = GridPage {
        token: token()?,
        offset: 0,
        limit: 500,
        total_rows: 0,
        has_next: false,
        sort,
        filters: Vec::new(),
    };
    read_page(client, &snapshot, page).await.map(Some)
}

pub(crate) fn restoration_spec(snapshot: &Snapshot) -> Result<GridRestoreSpec, AppError> {
    let page = snapshot.page.as_ref().ok_or_else(|| {
        AppError::message("This result requires running its original query again after restart.")
    })?;
    let spec = GridRestoreSpec {
        sql: snapshot.sql.clone(),
        bound_sql: snapshot
            .bound_sql
            .clone()
            .ok_or_else(|| AppError::message("The original result query is unavailable."))?,
        search_path: snapshot.search_path.clone(),
        offset: page.offset,
        limit: page.limit,
        filters: page
            .filters
            .iter()
            .map(|filter| GridRestoreFilter {
                column: snapshot.attributes[filter.column].column.name.clone(),
                operator: filter.operator.clone(),
                value: filter.value.clone(),
                upper: filter.upper.clone(),
            })
            .collect(),
        sort: page
            .sort
            .iter()
            .map(|order| GridRestoreSort {
                column: snapshot.attributes[order.column].column.name.clone(),
                direction: order.direction.clone(),
            })
            .collect(),
    };
    spec.validate()?;
    Ok(spec)
}

pub(crate) async fn restore_page(
    client: &Client,
    spec: &GridRestoreSpec,
) -> Result<(QueryResult, Snapshot), AppError> {
    spec.validate()?;
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&spec.search_path],
        )
        .await?;
    let (mut snapshot, _) = prepare_page(client, &spec.bound_sql).await?.ok_or_else(|| {
        AppError::message("The saved result no longer identifies a supported table. Run its original query again.")
    })?;
    if bind_relation(&spec.sql, &snapshot.relation)? != spec.bound_sql {
        return Err(AppError::message(
            "The saved result query does not match its original table reference.",
        ));
    }
    let original = client.prepare(&spec.sql).await?;
    if original.columns().len() != snapshot.attributes.len()
        || original
            .columns()
            .iter()
            .zip(&snapshot.attributes)
            .any(|(column, attribute)| {
                column.table_oid() != Some(snapshot.oid)
                    || column.column_id() != Some(attribute.number)
            })
    {
        return Err(AppError::message(
            "The original query now resolves to a different table or column. Verify it before restoring the result.",
        ));
    }
    let sort = spec
        .sort
        .iter()
        .map(|order| {
            let column = snapshot
                .attributes
                .iter()
                .position(|attribute| attribute.column.name == order.column)
                .ok_or_else(|| {
                    AppError::message(
                        "A saved sort column no longer exists. Run the original query again.",
                    )
                })?;
            Ok(GridSort {
                column,
                direction: order.direction.clone(),
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    snapshot.sql = spec.sql.clone();
    snapshot.bound_sql = Some(spec.bound_sql.clone());
    let page = GridPage {
        token: token()?,
        offset: spec.offset,
        limit: spec.limit,
        total_rows: 0,
        has_next: false,
        sort,
        filters: spec
            .filters
            .iter()
            .map(|filter| {
                let column = snapshot
                    .attributes
                    .iter()
                    .position(|attribute| attribute.column.name == filter.column)
                    .ok_or_else(|| {
                        AppError::message(
                            "A saved filter column no longer exists. Run the original query again.",
                        )
                    })?;
                Ok(GridFilter {
                    column,
                    operator: filter.operator.clone(),
                    value: filter.value.clone(),
                    upper: filter.upper.clone(),
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?,
    };
    read_page(client, &snapshot, page).await
}

pub(crate) fn requested_page(
    snapshot: &Snapshot,
    offset: u64,
    limit: u32,
    sort: Vec<GridSort>,
    filters: Option<Vec<GridFilter>>,
) -> Result<GridPage, AppError> {
    if !(1..=ROW_LIMIT as u32).contains(&limit)
        || offset > 1_000_000_000
        || offset.checked_add(u64::from(limit)).is_none()
    {
        return Err(AppError::message(
            "Page size must be between 1 and 5000 rows and offset at most 1000000000.",
        ));
    }
    let mut seen = BTreeSet::new();
    if sort.len() > snapshot.attributes.len()
        || sort
            .iter()
            .any(|order| order.column >= snapshot.attributes.len() || !seen.insert(order.column))
    {
        return Err(AppError::message(
            "Choose each sort column from this result at most once.",
        ));
    }
    let mut page = snapshot
        .page
        .clone()
        .ok_or_else(|| AppError::message("This result does not support server paging."))?;
    page.offset = offset;
    page.limit = limit;
    page.sort = sort;
    if let Some(filters) = filters {
        page.filters = filters;
    }
    filter_clause(snapshot, &page.filters)?;
    Ok(page)
}

pub(crate) async fn read_page(
    client: &Client,
    snapshot: &Snapshot,
    page: GridPage,
) -> Result<(QueryResult, Snapshot), AppError> {
    let previous_path: String = client
        .query_one("SELECT pg_catalog.current_setting('search_path')", &[])
        .await?
        .get(0);
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&snapshot.search_path],
        )
        .await?;
    let result = read_page_inner(client, snapshot, page).await;
    let restored = client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&previous_path],
        )
        .await;
    match result {
        Ok(result) => {
            restored?;
            Ok(result)
        }
        Err(error) => Err(error),
    }
}

pub(super) fn valid_filter_value(
    operator: &GridFilterOperator,
    value: &Option<String>,
    upper: &Option<String>,
) -> bool {
    if value
        .iter()
        .chain(upper)
        .any(|value| value.len() > 64 * 1024 || value.contains('\0'))
    {
        return false;
    }
    match operator {
        GridFilterOperator::IsNull | GridFilterOperator::IsNotNull => {
            value.is_none() && upper.is_none()
        }
        GridFilterOperator::Between => value.is_some() && upper.is_some(),
        _ => value.is_some() && upper.is_none(),
    }
}

fn filter_clause(
    snapshot: &Snapshot,
    filters: &[GridFilter],
) -> Result<(String, Vec<String>), AppError> {
    if filters.len() > 64 {
        return Err(AppError::message("Use at most 64 column filters."));
    }
    let mut predicates = Vec::new();
    let mut values = Vec::new();
    for filter in filters {
        let attribute = snapshot
            .attributes
            .get(filter.column)
            .ok_or_else(|| AppError::message("Choose a filter column from this result."))?;
        if !valid_filter_value(&filter.operator, &filter.value, &filter.upper) {
            return Err(AppError::message(
                "Enter valid filter values (at most 64 KiB each).",
            ));
        }
        let column = format!(
            "taube_source.{}",
            quote(&format!("__taube_{}", filter.column))
        );
        let parameter = values.len() + 1;
        let typed = format!("${parameter}::pg_catalog.text::{}", attribute.sql_type);
        if let Some(value) = &filter.value {
            values.push(value.clone());
        }
        let predicate = match filter.operator {
            GridFilterOperator::Eq => format!("{column} = {typed}"),
            GridFilterOperator::Neq => format!("{column} <> {typed}"),
            GridFilterOperator::Contains => {
                format!(
                    "pg_catalog.strpos({column}::pg_catalog.text, ${parameter}::pg_catalog.text) > 0"
                )
            }
            GridFilterOperator::Gt => format!("{column} > {typed}"),
            GridFilterOperator::Gte => format!("{column} >= {typed}"),
            GridFilterOperator::Lt => format!("{column} < {typed}"),
            GridFilterOperator::Lte => format!("{column} <= {typed}"),
            GridFilterOperator::IsNull => format!("{column} IS NULL"),
            GridFilterOperator::IsNotNull => format!("{column} IS NOT NULL"),
            GridFilterOperator::Between => {
                values.push(filter.upper.clone().unwrap_or_default());
                format!(
                    "{column} BETWEEN {typed} AND ${}::pg_catalog.text::{}",
                    parameter + 1,
                    attribute.sql_type
                )
            }
        };
        predicates.push(predicate);
    }
    let clause = if predicates.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", predicates.join(" AND "))
    };
    Ok((clause, values))
}

fn page_query(
    snapshot: &Snapshot,
    page: &GridPage,
) -> Result<(crate::result_export::ExportQuery, String), AppError> {
    let mut ordering = page.sort.clone();
    for (column, attribute) in snapshot.attributes.iter().enumerate() {
        if attribute.column.primary_key && !ordering.iter().any(|sort| sort.column == column) {
            ordering.push(GridSort {
                column,
                direction: GridDirection::Asc,
            });
        }
    }
    let order = ordering
        .iter()
        .map(|sort| {
            format!(
                "taube_source.{} {} NULLS {}",
                quote(&format!("__taube_{}", sort.column)),
                if sort.direction == GridDirection::Asc {
                    "ASC"
                } else {
                    "DESC"
                },
                if sort.direction == GridDirection::Asc {
                    "LAST"
                } else {
                    "FIRST"
                }
            )
        })
        .collect::<Vec<_>>()
        .join(", ");
    let names = (0..snapshot.attributes.len())
        .map(|index| quote(&format!("__taube_{index}")))
        .collect::<Vec<_>>()
        .join(", ");
    let source = format!(
        "({}\n) AS taube_source({names})",
        snapshot.bound_sql.as_deref().unwrap_or(&snapshot.sql)
    );
    let (predicate, parameters) = filter_clause(snapshot, &page.filters)?;
    let projection = text_projection(snapshot.attributes.len());
    let query = crate::result_export::ExportQuery {
        sql: format!("SELECT {projection} FROM {source}{predicate} ORDER BY {order}"),
        search_path: snapshot.search_path.clone(),
        columns: snapshot.labels.clone(),
        parameters,
        source_sql: None,
    };
    Ok((query, format!("SELECT count(*) FROM {source}{predicate}")))
}

pub(crate) fn text_projection(columns: usize) -> String {
    (0..columns).map(|index| {
        let column = format!("taube_source.{}", quote(&format!("__taube_{index}")));
        format!("CASE WHEN {column} IS NOT DISTINCT FROM NULL THEN NULL ELSE pg_catalog.format('%s', {column}) END")
    }).collect::<Vec<_>>().join(", ")
}

pub(crate) async fn export_query(
    client: &Client,
    snapshot: &Snapshot,
) -> Result<crate::result_export::ExportQuery, AppError> {
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&snapshot.search_path],
        )
        .await?;
    validate_snapshot(client, snapshot, "ACCESS SHARE").await?;
    let page = snapshot.page.as_ref().ok_or_else(|| {
        AppError::message("This result has no export recipe. Execute the query again.")
    })?;
    page_query(snapshot, page).map(|(query, _)| query)
}

async fn read_page_inner(
    client: &Client,
    snapshot: &Snapshot,
    mut page: GridPage,
) -> Result<(QueryResult, Snapshot), AppError> {
    let started = Instant::now();
    validate_snapshot(client, snapshot, "ACCESS SHARE").await?;
    let (query, count_sql) = page_query(snapshot, &page)?;
    let mut parameters: Vec<&(dyn ToSql + Sync)> = query
        .parameters
        .iter()
        .map(|value| value as &(dyn ToSql + Sync))
        .collect();
    let total: i64 = client.query_one(&count_sql, &parameters).await?.get(0);
    if page.offset >= total as u64 {
        page.offset =
            (total as u64).saturating_sub(1) / u64::from(page.limit) * u64::from(page.limit);
    }
    let limit = i64::from(page.limit);
    let offset =
        i64::try_from(page.offset).map_err(|_| AppError::message("Invalid page offset."))?;
    let first = parameters.len() + 1;
    parameters.extend([
        &limit as &(dyn ToSql + Sync),
        &offset as &(dyn ToSql + Sync),
    ]);
    let rows = results::read_page_rows(
        client,
        &format!("{} LIMIT ${first} OFFSET ${}", query.sql, first + 1),
        &parameters,
        metadata_size(snapshot),
    )
    .await?;
    if !unique_rows(&snapshot.attributes, &rows) {
        return Err(AppError::message(
            "This result no longer has unique primary-key identities. Open the table again.",
        ));
    }
    page.total_rows = total as u64;
    page.has_next = page.offset.saturating_add(rows.len() as u64) < page.total_rows;
    let mut refreshed = snapshot.clone();
    refreshed.descriptor.token = token()?;
    refreshed.rows = rows.clone();
    refreshed.page = Some(page.clone());
    let page_token = page.token.clone();
    let result = QueryResult {
        statements: vec![StatementResult {
            command: "SELECT".into(),
            columns: snapshot
                .labels
                .iter()
                .zip(&snapshot.attributes)
                .map(|(label, attribute)| ResultColumn {
                    name: label.clone(),
                    data_type_id: attribute.type_oid,
                    data_type: Some(attribute.column.data_type.clone()),
                })
                .collect(),
            rows,
            row_count: page.total_rows,
            truncated: page.has_next || page.offset > 0,
            edit: Some(refreshed.descriptor.clone()),
            read_only_reason: None,
            page: Some(page),
            paging_unavailable_reason: None,
            export_token: Some(page_token),
            export_unavailable_reason: None,
        }],
        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        notices: Vec::new(),
    };
    Ok((result, refreshed))
}
