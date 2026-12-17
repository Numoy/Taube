use super::{MAX_DEPTH, decode_ewkb, decode_ewkt, extension_schema};
use crate::database::AppError;
use crate::grid::quote;
use serde_json::{Map, Value, json};
use tokio_postgres::Client;

pub(crate) async fn geojson_query(
    client: &Client,
    sql: String,
    column_count: usize,
    geometry_column: usize,
) -> Result<String, AppError> {
    let Some(schema) = extension_schema(client).await? else {
        return Ok(sql);
    };
    let schema = quote(&schema);
    let mut columns = (0..column_count)
        .map(|i| format!("c{i}"))
        .collect::<Vec<_>>();
    let names = columns.join(", ");
    let raw = &columns[geometry_column];
    columns[geometry_column] = format!(
        "CASE
            WHEN pg_catalog.btrim({raw}) ~ '^(00|01)[0-9A-Fa-f]+$' THEN
                pg_catalog.encode({schema}.st_asewkb({schema}.st_transform(
                    {schema}.st_geomfromewkb(pg_catalog.decode(pg_catalog.btrim({raw}), 'hex')), 4326)), 'hex')
            WHEN pg_catalog.btrim({raw}) ~* '^SRID=[0-9]+;' THEN
                pg_catalog.encode({schema}.st_asewkb({schema}.st_transform(
                    {schema}.st_geomfromewkt(pg_catalog.btrim({raw})), 4326)), 'hex')
            ELSE {raw}
        END"
    );
    let projection = columns.join(", ");
    Ok(format!(
        "SELECT {projection} FROM ({sql}\n) AS taube_geo({names})"
    ))
}

fn position(value: &Value) -> bool {
    let Some(point) = value.as_array() else {
        return false;
    };
    (2..=3).contains(&point.len())
        && point[0]
            .as_f64()
            .is_some_and(|x| (-180.0..=180.0).contains(&x))
        && point[1]
            .as_f64()
            .is_some_and(|y| (-90.0..=90.0).contains(&y))
        && point.iter().all(Value::is_number)
}

fn list(value: &Value, valid: impl Fn(&Value) -> bool) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.iter().all(valid))
}

fn line(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.len() >= 2 && items.iter().all(position))
}

fn ordinates(point: &Value) -> impl Iterator<Item = Option<f64>> {
    point.as_array().into_iter().flatten().map(Value::as_f64)
}

fn polygon(value: &Value) -> bool {
    list(value, |ring| {
        ring.as_array().is_some_and(|points| {
            points.len() >= 4
                && points.iter().all(position)
                && ordinates(&points[0]).eq(ordinates(&points[points.len() - 1]))
        })
    })
}

fn is_geographic(geometry: &Value, depth: usize) -> bool {
    if depth > MAX_DEPTH || geometry.get("crs").is_some() || geometry.get("srid").is_some() {
        return false;
    }
    let coords = &geometry["coordinates"];
    match geometry["type"].as_str() {
        Some("Point") => position(coords) || coords.as_array().is_some_and(Vec::is_empty),
        Some("MultiPoint") => list(coords, position),
        Some("LineString") => line(coords) || coords.as_array().is_some_and(Vec::is_empty),
        Some("MultiLineString") => list(coords, line),
        Some("Polygon") => polygon(coords),
        Some("MultiPolygon") => list(coords, polygon),
        Some("GeometryCollection") => list(&geometry["geometries"], |item| {
            is_geographic(item, depth + 1)
        }),
        _ => false,
    }
}

fn export_geometry(cell: Option<&Value>) -> Result<Value, AppError> {
    let invalid = || {
        AppError::message(
            "Invalid geometry for GeoJSON. Select a WGS84 geometry with valid longitude and latitude, or SQL NULL.",
        )
    };
    let geometry = match cell {
        Some(Value::Null) => return Ok(Value::Null),
        Some(value @ Value::Object(_)) => value.clone(),
        Some(Value::String(raw)) if raw.trim_start().starts_with('{') => {
            serde_json::from_str(raw).map_err(|_| invalid())?
        }
        Some(Value::String(raw)) => {
            let (srid, geometry) = decode_ewkb(raw)
                .or_else(|| decode_ewkt(raw))
                .ok_or_else(invalid)?;
            match srid {
                Some(4326) => (),
                Some(0) | None => {
                    return Err(AppError::message(
                        "The geometry has no known SRID. Select a geometry with its source SRID and transform it to WGS84 (4326) before exporting.",
                    ));
                }
                Some(srid) => {
                    return Err(AppError::message(format!(
                        "GeoJSON requires WGS84, but this geometry uses SRID {srid}. Select ST_Transform(geom, 4326) or use All matching rows with PostGIS."
                    )));
                }
            }
            if geometry.is_null() {
                return Ok(json!({"type":"Point","coordinates":[]}));
            }
            geometry
        }
        _ => return Err(invalid()),
    };
    if !is_geographic(&geometry, 0) {
        return Err(invalid());
    }
    Ok(geometry)
}

pub fn geojson_feature(
    columns: &[String],
    row: &[Value],
    geometry_column: usize,
) -> Result<Value, AppError> {
    let geometry = export_geometry(row.get(geometry_column))?;
    let mut properties = Map::new();
    for (index, column) in columns.iter().enumerate() {
        if index == geometry_column {
            continue;
        }
        let value = row.get(index).cloned().unwrap_or(Value::Null);
        let mut key = column.clone();
        if properties.contains_key(&key) {
            let mut suffix = 2usize;
            while properties.contains_key(&format!("{column}_{suffix}")) {
                suffix += 1;
            }
            key = format!("{column}_{suffix}");
        }
        properties.insert(key, value);
    }
    Ok(json!({
        "type": "Feature",
        "geometry": geometry,
        "properties": properties
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wgs84_geometries_are_checked_at_every_depth() {
        for text in [
            "POINT Z (-180 90 300)",
            "MULTIPOINT ((-180 90),(180 -90))",
            "LINESTRING (-2 0,1 0)",
            "LINESTRING EMPTY",
            "MULTILINESTRING ((-1 0,0 1),(1 1,1 0))",
            "POLYGON ((0 0,1 0,1 1,0 0))",
            "MULTIPOLYGON (((0 0,1 0,1 1,0 0)))",
            "GEOMETRYCOLLECTION (POINT(0 0),LINESTRING(1 1,2 2))",
        ] {
            let raw = json!(format!("srid=4326;{text}"));
            let geometry = export_geometry(Some(&raw)).unwrap();
            assert_eq!(
                export_geometry(Some(&json!(geometry.to_string()))).unwrap(),
                geometry
            );
        }
        let ring = json!({"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0.0,0.0]]]});
        assert_eq!(export_geometry(Some(&ring)).unwrap(), ring);
        let empty = json!({"type":"Point","coordinates":[]});
        for raw in [
            json!("SRID=4326;POINT EMPTY"),
            json!("0101000020E6100000000000000000F87F000000000000F87F"),
            empty.clone(),
        ] {
            assert_eq!(export_geometry(Some(&raw)).unwrap(), empty);
        }
        assert_eq!(export_geometry(Some(&Value::Null)).unwrap(), Value::Null);
    }

    #[test]
    fn malformed_or_ambiguous_values_never_become_null_features() {
        let conflicting =
            "0107000020E6100000010000000101000020110F000000000000000000000000000000000000";
        let empty_child = "0107000020E6100000010000000101000000000000000000F87F000000000000F87F";
        let point_in_multiline =
            "0105000020E610000001000000010100000000000000000000000000000000000000";
        for raw in [
            json!(conflicting),
            json!(empty_child),
            json!(point_in_multiline),
            json!("SRID=0;POINT(1 2)"),
            json!("SRID=;POINT(1 2)"),
            json!("SRID=xy;POINT(1 2)"),
            json!("SRID=4326;GEOMETRYCOLLECTION(POINT EMPTY)"),
            json!("SRID=4326;MULTIPOINT(10 20,30 91)"),
            json!("SRID=4326;POLYGON((0 0,1 0,1 1,0 1))"),
            json!("SRID=4326;LINESTRING(0 0)"),
            json!("é🇩🇪"),
            json!("{bad"),
            json!(false),
            json!({"type":"Feature","geometry":null}),
            json!({"type":"Point","coordinates":[1,2],"crs":{}}),
            json!({"type":"Point","coordinates":[1,2],"srid":3857}),
            json!({"type":"Point","coordinates":[181,30]}),
            json!({"type":"Point","coordinates":[1,2,"altitude"]}),
            json!({"type":"Point","coordinates":"missing"}),
            json!({"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]],[[1,2]]]}),
            json!({"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[-20,-91]}]}),
        ] {
            assert!(export_geometry(Some(&raw)).is_err(), "{raw}");
        }
        assert!(export_geometry(None).is_err());
        let mut nested = json!({"type":"Point","coordinates":[0,0]});
        for _ in 0..=MAX_DEPTH {
            nested = json!({"type":"GeometryCollection","geometries":[nested]});
        }
        assert!(export_geometry(Some(&nested)).is_err());
    }
}
