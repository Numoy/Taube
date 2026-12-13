use crate::database::AppError;
use crate::grid::quote;
use serde_json::{Map, Value, json};
use tokio_postgres::Client;

const EWKB_Z: u32 = 0x8000_0000;
const EWKB_M: u32 = 0x4000_0000;
const EWKB_SRID: u32 = 0x2000_0000;
const MAX_COORDS: usize = 500_000;
const MAX_DEPTH: usize = 16;

struct WkbCursor<'a> {
    bytes: &'a [u8],
    offset: usize,
    coords_read: usize,
}

impl<'a> WkbCursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            offset: 0,
            coords_read: 0,
        }
    }

    fn read_bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.offset.checked_add(len)?;
        if end > self.bytes.len() {
            return None;
        }
        let slice = &self.bytes[self.offset..end];
        self.offset = end;
        Some(slice)
    }

    fn read_u8(&mut self) -> Option<u8> {
        Some(self.read_bytes(1)?[0])
    }

    fn read_u32(&mut self, le: bool) -> Option<u32> {
        let bytes: [u8; 4] = self.read_bytes(4)?.try_into().ok()?;
        Some(if le {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    }

    fn read_f64(&mut self, le: bool) -> Option<f64> {
        let bytes: [u8; 8] = self.read_bytes(8)?.try_into().ok()?;
        Some(if le {
            f64::from_le_bytes(bytes)
        } else {
            f64::from_be_bytes(bytes)
        })
    }

    fn read_coord(&mut self, le: bool, has_z: bool, has_m: bool) -> Option<Option<Vec<Value>>> {
        self.coords_read += 1;
        if self.coords_read > MAX_COORDS {
            return None;
        }
        let x = self.read_f64(le)?;
        let y = self.read_f64(le)?;
        let z = if has_z {
            Some(self.read_f64(le)?)
        } else {
            None
        };
        if has_m {
            let _ = self.read_f64(le)?;
        }
        if !x.is_finite() || !y.is_finite() {
            return Some(None);
        }
        let mut coord = Vec::with_capacity(3);
        coord.push(json!(x));
        coord.push(json!(y));
        if let Some(z) = z
            && z.is_finite()
        {
            coord.push(json!(z));
        }
        Some(Some(coord))
    }

    fn read_ring(&mut self, le: bool, has_z: bool, has_m: bool) -> Option<Vec<Value>> {
        let count = self.read_u32(le)? as usize;
        let mut ring = Vec::with_capacity(count.min(1024));
        for _ in 0..count {
            if let Some(coord) = self.read_coord(le, has_z, has_m)? {
                ring.push(Value::Array(coord));
            }
        }
        Some(ring)
    }
}

fn decode_wkb_header(cursor: &mut WkbCursor<'_>) -> Option<(bool, u32, bool, bool)> {
    let endian = cursor.read_u8()?;
    let le = match endian {
        0 => false,
        1 => true,
        _ => return None,
    };
    let raw_type = cursor.read_u32(le)?;
    let mut has_z = (raw_type & EWKB_Z) != 0;
    let mut has_m = (raw_type & EWKB_M) != 0;
    let has_srid = (raw_type & EWKB_SRID) != 0;
    let masked = raw_type & 0x1FFF_FFFF;
    let base_type = match masked {
        1..=7 => masked,
        1001..=1007 => {
            has_z = true;
            masked - 1000
        }
        2001..=2007 => {
            has_m = true;
            masked - 2000
        }
        3001..=3007 => {
            has_z = true;
            has_m = true;
            masked - 3000
        }
        _ => return None,
    };
    if has_srid {
        let _ = cursor.read_u32(le)?;
    }
    Some((le, base_type, has_z, has_m))
}

fn parse_wkb_parts(
    cursor: &mut WkbCursor<'_>,
    le: bool,
    depth: usize,
    expected_type: &str,
) -> Option<Vec<Value>> {
    let count = cursor.read_u32(le)? as usize;
    let mut parts = Vec::with_capacity(count.min(1024));
    for _ in 0..count {
        let child = parse_wkb_geometry(cursor, depth + 1)?;
        if let Value::Object(mut obj) = child
            && obj.get("type").and_then(Value::as_str) == Some(expected_type)
            && let Some(coords) = obj.remove("coordinates")
        {
            parts.push(coords);
        }
    }
    Some(parts)
}

fn parse_wkb_geometry(cursor: &mut WkbCursor<'_>, depth: usize) -> Option<Value> {
    if depth > MAX_DEPTH {
        return None;
    }
    let (le, base_type, has_z, has_m) = decode_wkb_header(cursor)?;
    match base_type {
        1 => match cursor.read_coord(le, has_z, has_m)? {
            Some(coord) => Some(json!({ "type": "Point", "coordinates": coord })),
            None => Some(Value::Null),
        },
        2 => {
            let coords = cursor.read_ring(le, has_z, has_m)?;
            Some(json!({ "type": "LineString", "coordinates": coords }))
        }
        3 => {
            let rings_count = cursor.read_u32(le)? as usize;
            let mut rings = Vec::with_capacity(rings_count.min(128));
            for _ in 0..rings_count {
                rings.push(Value::Array(cursor.read_ring(le, has_z, has_m)?));
            }
            Some(json!({ "type": "Polygon", "coordinates": rings }))
        }
        4 => Some(json!({
            "type": "MultiPoint",
            "coordinates": parse_wkb_parts(cursor, le, depth, "Point")?
        })),
        5 => Some(json!({
            "type": "MultiLineString",
            "coordinates": parse_wkb_parts(cursor, le, depth, "LineString")?
        })),
        6 => Some(json!({
            "type": "MultiPolygon",
            "coordinates": parse_wkb_parts(cursor, le, depth, "Polygon")?
        })),
        7 => {
            let count = cursor.read_u32(le)? as usize;
            let mut geometries = Vec::with_capacity(count.min(1024));
            for _ in 0..count {
                let child = parse_wkb_geometry(cursor, depth + 1)?;
                if !child.is_null() {
                    geometries.push(child);
                }
            }
            Some(json!({ "type": "GeometryCollection", "geometries": geometries }))
        }
        _ => None,
    }
}

pub fn ewkb_hex_to_geojson(hex: &str) -> Option<Value> {
    let trimmed = hex.trim();
    if trimmed.len() < 18
        || !trimmed.len().is_multiple_of(2)
        || !trimmed.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(trimmed.len() / 2);
    for &[hi_byte, lo_byte] in trimmed.as_bytes().as_chunks::<2>().0 {
        let hi = hex_nibble(hi_byte)?;
        let lo = hex_nibble(lo_byte)?;
        bytes.push((hi << 4) | lo);
    }
    let mut cursor = WkbCursor::new(&bytes);
    let geometry = parse_wkb_geometry(&mut cursor, 0)?;
    if cursor.offset != bytes.len() {
        return None;
    }
    Some(geometry)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

struct WktParser<'a> {
    input: &'a str,
    pos: usize,
    coords_read: usize,
}

impl<'a> WktParser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            input,
            pos: 0,
            coords_read: 0,
        }
    }

    fn skip_ws(&mut self) {
        while let Some(ch) = self.input[self.pos..].chars().next() {
            if ch.is_ascii_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn rest(&self) -> &'a str {
        &self.input[self.pos..]
    }

    fn eat_char(&mut self, expected: char) -> bool {
        self.skip_ws();
        if self.rest().starts_with(expected) {
            self.pos += expected.len_utf8();
            true
        } else {
            false
        }
    }

    fn read_word(&mut self) -> Option<String> {
        self.skip_ws();
        let start = self.pos;
        while let Some(ch) = self.input[self.pos..].chars().next() {
            if ch.is_ascii_alphanumeric() || ch == '_' {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if self.pos > start {
            Some(self.input[start..self.pos].to_ascii_uppercase())
        } else {
            None
        }
    }

    fn read_number(&mut self) -> Option<f64> {
        self.skip_ws();
        let start = self.pos;
        while let Some(ch) = self.input[self.pos..].chars().next() {
            if ch.is_ascii_digit() || matches!(ch, '+' | '-' | '.' | 'e' | 'E') {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if self.pos == start {
            return None;
        }
        let parsed: f64 = self.input[start..self.pos].parse().ok()?;
        parsed.is_finite().then_some(parsed)
    }

    fn read_coord(&mut self, has_z: bool, has_m: bool) -> Option<Vec<Value>> {
        self.coords_read += 1;
        if self.coords_read > MAX_COORDS {
            return None;
        }
        let x = self.read_number()?;
        let y = self.read_number()?;
        let z = if has_z {
            Some(self.read_number()?)
        } else {
            None
        };
        if has_m {
            let _ = self.read_number()?;
        }
        if !has_z && !has_m {
            self.skip_ws();
            if let Some(ch) = self.rest().chars().next()
                && (ch.is_ascii_digit() || matches!(ch, '+' | '-' | '.'))
            {
                let extra = self.read_number()?;
                self.skip_ws();
                if let Some(next_ch) = self.rest().chars().next()
                    && (next_ch.is_ascii_digit() || matches!(next_ch, '+' | '-' | '.'))
                {
                    let _ = self.read_number()?;
                }
                return Some(vec![json!(x), json!(y), json!(extra)]);
            }
        }
        let mut out = vec![json!(x), json!(y)];
        if let Some(z) = z {
            out.push(json!(z));
        }
        Some(out)
    }

    fn read_coord_list(&mut self, has_z: bool, has_m: bool) -> Option<Vec<Value>> {
        if !self.eat_char('(') {
            return None;
        }
        let mut coords = Vec::new();
        loop {
            let coord = self.read_coord(has_z, has_m)?;
            coords.push(Value::Array(coord));
            if !self.eat_char(',') {
                break;
            }
        }
        self.eat_char(')').then_some(coords)
    }

    fn read_nested_lists(&mut self, has_z: bool, has_m: bool) -> Option<Vec<Value>> {
        if !self.eat_char('(') {
            return None;
        }
        let mut items = Vec::new();
        loop {
            items.push(Value::Array(self.read_coord_list(has_z, has_m)?));
            if !self.eat_char(',') {
                break;
            }
        }
        self.eat_char(')').then_some(items)
    }

    fn try_empty(&mut self) -> bool {
        let saved = self.pos;
        if self.read_word().as_deref() == Some("EMPTY") {
            true
        } else {
            self.pos = saved;
            false
        }
    }

    fn parse_geometry(&mut self, depth: usize) -> Option<Value> {
        if depth > MAX_DEPTH {
            return None;
        }
        let kind = self.read_word()?;
        let saved = self.pos;
        let (has_z, has_m) = match self.read_word().as_deref() {
            Some("Z") => (true, false),
            Some("M") => (false, true),
            Some("ZM") => (true, true),
            _ => {
                self.pos = saved;
                (false, false)
            }
        };
        if self.try_empty() {
            return match kind.as_str() {
                "POINT" => Some(Value::Null),
                "LINESTRING" => Some(json!({ "type": "LineString", "coordinates": [] })),
                "POLYGON" => Some(json!({ "type": "Polygon", "coordinates": [] })),
                "MULTIPOINT" => Some(json!({ "type": "MultiPoint", "coordinates": [] })),
                "MULTILINESTRING" => Some(json!({ "type": "MultiLineString", "coordinates": [] })),
                "MULTIPOLYGON" => Some(json!({ "type": "MultiPolygon", "coordinates": [] })),
                "GEOMETRYCOLLECTION" => {
                    Some(json!({ "type": "GeometryCollection", "geometries": [] }))
                }
                _ => None,
            };
        }
        match kind.as_str() {
            "POINT" => {
                if !self.eat_char('(') {
                    return None;
                }
                let coord = self.read_coord(has_z, has_m)?;
                self.eat_char(')')
                    .then(|| json!({ "type": "Point", "coordinates": coord }))
            }
            "LINESTRING" => {
                let coords = self.read_coord_list(has_z, has_m)?;
                Some(json!({ "type": "LineString", "coordinates": coords }))
            }
            "POLYGON" => {
                let rings = self.read_nested_lists(has_z, has_m)?;
                Some(json!({ "type": "Polygon", "coordinates": rings }))
            }
            "MULTIPOINT" => {
                if !self.eat_char('(') {
                    return None;
                }
                let mut points = Vec::new();
                loop {
                    self.skip_ws();
                    if self.rest().starts_with('(') {
                        self.eat_char('(');
                        points.push(Value::Array(self.read_coord(has_z, has_m)?));
                        if !self.eat_char(')') {
                            return None;
                        }
                    } else {
                        points.push(Value::Array(self.read_coord(has_z, has_m)?));
                    }
                    if !self.eat_char(',') {
                        break;
                    }
                }
                self.eat_char(')')
                    .then(|| json!({ "type": "MultiPoint", "coordinates": points }))
            }
            "MULTILINESTRING" => {
                let lines = self.read_nested_lists(has_z, has_m)?;
                Some(json!({ "type": "MultiLineString", "coordinates": lines }))
            }
            "MULTIPOLYGON" => {
                if !self.eat_char('(') {
                    return None;
                }
                let mut polygons = Vec::new();
                loop {
                    polygons.push(Value::Array(self.read_nested_lists(has_z, has_m)?));
                    if !self.eat_char(',') {
                        break;
                    }
                }
                self.eat_char(')')
                    .then(|| json!({ "type": "MultiPolygon", "coordinates": polygons }))
            }
            "GEOMETRYCOLLECTION" => {
                if !self.eat_char('(') {
                    return None;
                }
                let mut geometries = Vec::new();
                loop {
                    let item = self.parse_geometry(depth + 1)?;
                    if !item.is_null() {
                        geometries.push(item);
                    }
                    if !self.eat_char(',') {
                        break;
                    }
                }
                self.eat_char(')')
                    .then(|| json!({ "type": "GeometryCollection", "geometries": geometries }))
            }
            _ => None,
        }
    }
}

pub fn wkt_to_geojson(text: &str) -> Option<Value> {
    let mut trimmed = text.trim();
    if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("SRID=") {
        let semicolon = trimmed.find(';')?;
        if !trimmed[5..semicolon]
            .bytes()
            .all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        trimmed = trimmed[semicolon + 1..].trim();
    }
    let mut parser = WktParser::new(trimmed);
    let geometry = parser.parse_geometry(0)?;
    parser.skip_ws();
    if parser.pos != trimmed.len() {
        return None;
    }
    Some(geometry)
}

pub fn geometry_value_to_geojson(raw: &str) -> Option<Value> {
    if let Some(geometry) = ewkb_hex_to_geojson(raw) {
        return Some(geometry);
    }
    if let Some(geometry) = wkt_to_geojson(raw) {
        return Some(geometry);
    }
    let trimmed = raw.trim();
    if trimmed.starts_with('{')
        && let Ok(value) = serde_json::from_str::<Value>(trimmed)
        && matches!(
            value.get("type").and_then(Value::as_str),
            Some(
                "Point"
                    | "LineString"
                    | "Polygon"
                    | "MultiPoint"
                    | "MultiLineString"
                    | "MultiPolygon"
                    | "GeometryCollection"
            )
        )
    {
        return Some(value);
    }
    None
}

pub fn geojson_feature(
    columns: &[String],
    row: &[Value],
    geometry_column: usize,
) -> Result<Value, AppError> {
    let geometry = match row.get(geometry_column) {
        Some(Value::String(text)) => geometry_value_to_geojson(text).unwrap_or(Value::Null),
        Some(Value::Object(_)) => row[geometry_column].clone(),
        _ => Value::Null,
    };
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

pub(crate) async fn transform_geometries(
    client: &Client,
    geometries: &[String],
    target_srid: i32,
) -> Result<Vec<Option<String>>, AppError> {
    let row = client
        .query_opt(
            "SELECT n.nspname::text
             FROM pg_catalog.pg_extension e
             JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
             WHERE e.extname = 'postgis'
             LIMIT 1",
            &[],
        )
        .await?;
    let Some(row) = row else {
        return Err(AppError::message(
            "PostGIS is not installed in this database.",
        ));
    };
    transform_geometries_in_schema(client, &row.get::<_, String>(0), geometries, target_srid).await
}

pub async fn transform_geometries_in_schema(
    client: &Client,
    schema_name: &str,
    geometries: &[String],
    target_srid: i32,
) -> Result<Vec<Option<String>>, AppError> {
    let schema = quote(schema_name);
    let sql = format!(
        "WITH parsed AS (
            SELECT
                item.ord,
                CASE
                    WHEN item.raw ~ '^[0-9A-Fa-f]+$' AND pg_catalog.length(item.raw) >= 18
                        THEN {schema}.\"st_geomfromewkb\"(pg_catalog.decode(item.raw, 'hex'))
                    WHEN item.raw ~* '^SRID=[0-9]+;'
                        THEN {schema}.\"st_geomfromewkt\"(item.raw)
                    ELSE NULL
                END AS geom
            FROM pg_catalog.unnest($1::text[]) WITH ORDINALITY AS item(raw, ord)
        )
        SELECT
            CASE
                WHEN geom IS NOT NULL AND {schema}.\"st_srid\"(geom) > 0
                    THEN pg_catalog.encode({schema}.\"st_asewkb\"({schema}.\"st_transform\"(geom, $2::integer)), 'hex')
                ELSE NULL
            END AS transformed
        FROM parsed
        ORDER BY ord"
    );
    let rows = client.query(&sql, &[&geometries, &target_srid]).await?;
    Ok(rows.into_iter().map(|row| row.get(0)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_ewkb_points_lines_polygons_collections_and_empty_geometries() {
        let point_4326 = "0101000020E610000000000000000059C00000000000004040";
        assert_eq!(
            ewkb_hex_to_geojson(point_4326).unwrap(),
            json!({"type": "Point", "coordinates": [-100.0, 32.0]})
        );

        let point_be_z = "0080000001400800000000000040100000000000004024000000000000";
        assert_eq!(
            ewkb_hex_to_geojson(point_be_z).unwrap(),
            json!({"type": "Point", "coordinates": [3.0, 4.0, 10.0]})
        );

        let point_iso_zm =
            "01B90B0000000000000000F03F000000000000004000000000000008400000000000001040";
        assert_eq!(
            ewkb_hex_to_geojson(point_iso_zm).unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0, 3.0]})
        );

        let empty_point = "0101000000000000000000F87F000000000000F87F";
        assert_eq!(ewkb_hex_to_geojson(empty_point).unwrap(), Value::Null);

        let line =
            "01020000000200000000000000000000000000000000000000000000000000F03F000000000000F03F";
        assert_eq!(
            ewkb_hex_to_geojson(line).unwrap(),
            json!({"type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]]})
        );

        let collection = format!("010700000002000000{point_4326}{line}");
        assert_eq!(
            ewkb_hex_to_geojson(&collection).unwrap(),
            json!({
                "type": "GeometryCollection",
                "geometries": [
                    {"type": "Point", "coordinates": [-100.0, 32.0]},
                    {"type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]]}
                ]
            })
        );

        let poly = "0103000000010000000400000000000000000000000000000000000000000000000000F03F0000000000000000000000000000F03F000000000000F03F00000000000000000000000000000000";
        assert_eq!(
            ewkb_hex_to_geojson(poly).unwrap(),
            json!({
                "type": "Polygon",
                "coordinates": [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]
            })
        );

        let point_2d = "010100000000000000000000000000000000000000";
        let multipoint = format!("010400000002000000{point_2d}{point_4326}");
        assert_eq!(
            ewkb_hex_to_geojson(&multipoint).unwrap(),
            json!({"type": "MultiPoint", "coordinates": [[0.0, 0.0], [-100.0, 32.0]]})
        );

        let multiline = format!("010500000001000000{line}");
        assert_eq!(
            ewkb_hex_to_geojson(&multiline).unwrap(),
            json!({"type": "MultiLineString", "coordinates": [[[0.0, 0.0], [1.0, 1.0]]]})
        );

        let multipoly = format!("010600000001000000{poly}");
        assert_eq!(
            ewkb_hex_to_geojson(&multipoly).unwrap(),
            json!({
                "type": "MultiPolygon",
                "coordinates": [[[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]]
            })
        );

        let iso_z = "01E9030000000000000000F03F00000000000000400000000000000840";
        assert_eq!(
            ewkb_hex_to_geojson(iso_z).unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0, 3.0]})
        );

        let iso_m = "01D1070000000000000000F03F00000000000000400000000000000840";
        assert_eq!(
            ewkb_hex_to_geojson(iso_m).unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0]})
        );
    }

    #[test]
    fn rejects_malformed_and_over_nested_ewkb() {
        assert!(ewkb_hex_to_geojson("").is_none());
        assert!(ewkb_hex_to_geojson("01010000").is_none());
        assert!(ewkb_hex_to_geojson("zzzz").is_none());
        assert!(ewkb_hex_to_geojson("020100000000000000000000000000000000000000").is_none());
        assert!(ewkb_hex_to_geojson("016300000000000000000000000000000000000000").is_none());
        assert!(
            ewkb_hex_to_geojson("0101000020E610000000000000000059C0000000000000404000").is_none()
        );

        let mut nested = "010100000000000000000000000000000000000000".to_string();
        for _ in 0..20 {
            nested = format!("010700000001000000{nested}");
        }
        assert!(ewkb_hex_to_geojson(&nested).is_none());
    }

    #[test]
    fn parses_wkt_and_ewkt_to_geojson() {
        assert_eq!(
            wkt_to_geojson("SRID=4326;POINT (-122.4194 37.7749)").unwrap(),
            json!({"type": "Point", "coordinates": [-122.4194, 37.7749]})
        );
        assert_eq!(
            wkt_to_geojson("POINT Z (1 2 3)").unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0, 3.0]})
        );
        assert_eq!(
            wkt_to_geojson("POINT M (1 2 4)").unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0]})
        );
        assert_eq!(
            wkt_to_geojson("POINT ZM (1 2 3 4)").unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0, 3.0]})
        );
        assert_eq!(
            wkt_to_geojson("POINT (1 2 3 4)").unwrap(),
            json!({"type": "Point", "coordinates": [1.0, 2.0, 3.0]})
        );
        assert_eq!(
            wkt_to_geojson("LINESTRING (0 0, 1 1)").unwrap(),
            json!({"type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]]})
        );
        assert_eq!(
            wkt_to_geojson("POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))").unwrap(),
            json!({"type": "Polygon", "coordinates": [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]]})
        );
        assert_eq!(
            wkt_to_geojson("MULTIPOINT ((10 40), (40 30))").unwrap(),
            json!({"type": "MultiPoint", "coordinates": [[10.0, 40.0], [40.0, 30.0]]})
        );
        assert_eq!(
            wkt_to_geojson("MULTIPOINT (10 40, 40 30)").unwrap(),
            json!({"type": "MultiPoint", "coordinates": [[10.0, 40.0], [40.0, 30.0]]})
        );
        assert_eq!(
            wkt_to_geojson("MULTILINESTRING ((0 0, 1 1), (2 2, 3 3))").unwrap(),
            json!({"type": "MultiLineString", "coordinates": [[[0.0, 0.0], [1.0, 1.0]], [[2.0, 2.0], [3.0, 3.0]]]})
        );
        assert_eq!(
            wkt_to_geojson("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))").unwrap(),
            json!({"type": "MultiPolygon", "coordinates": [[[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]]})
        );
        assert_eq!(
            wkt_to_geojson("GEOMETRYCOLLECTION (POINT(1 2), LINESTRING(0 0, 1 1))").unwrap(),
            json!({
                "type": "GeometryCollection",
                "geometries": [
                    {"type": "Point", "coordinates": [1.0, 2.0]},
                    {"type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]]}
                ]
            })
        );
        assert_eq!(wkt_to_geojson("POINT EMPTY").unwrap(), Value::Null);
        assert_eq!(
            wkt_to_geojson("LINESTRING EMPTY").unwrap(),
            json!({"type": "LineString", "coordinates": []})
        );
        assert_eq!(
            wkt_to_geojson("POLYGON EMPTY").unwrap(),
            json!({"type": "Polygon", "coordinates": []})
        );
        assert_eq!(
            wkt_to_geojson("MULTIPOINT EMPTY").unwrap(),
            json!({"type": "MultiPoint", "coordinates": []})
        );
        assert_eq!(
            wkt_to_geojson("MULTILINESTRING EMPTY").unwrap(),
            json!({"type": "MultiLineString", "coordinates": []})
        );
        assert_eq!(
            wkt_to_geojson("MULTIPOLYGON EMPTY").unwrap(),
            json!({"type": "MultiPolygon", "coordinates": []})
        );
        assert_eq!(
            wkt_to_geojson("GEOMETRYCOLLECTION EMPTY").unwrap(),
            json!({"type": "GeometryCollection", "geometries": []})
        );
        assert!(wkt_to_geojson("SRID=abc;POINT(1 2)").is_none());
        assert!(wkt_to_geojson("UNKNOWN(1 2)").is_none());
        assert!(wkt_to_geojson("POINT(1 2").is_none());
        assert!(wkt_to_geojson("MULTIPOINT((1 2)").is_none());
        assert!(wkt_to_geojson("POINT(1 2) trailing").is_none());
    }

    #[test]
    fn converts_geojson_and_features_with_duplicate_properties() {
        let pt = geometry_value_to_geojson(r#"{"type":"Point","coordinates":[1,2]}"#).unwrap();
        assert_eq!(pt, json!({"type": "Point", "coordinates": [1, 2]}));
        assert!(geometry_value_to_geojson(r#"{"type":"Unknown"}"#).is_none());
        assert!(geometry_value_to_geojson("not-geometry").is_none());

        let feat = geojson_feature(
            &["name".into(), "name".into(), "name".into(), "geom".into()],
            &[json!("A"), json!("B"), json!("C"), json!("POINT(1 2)")],
            3,
        )
        .unwrap();
        assert_eq!(
            feat["geometry"],
            json!({"type": "Point", "coordinates": [1.0, 2.0]})
        );
        assert_eq!(feat["properties"]["name"], json!("A"));
        assert_eq!(feat["properties"]["name_2"], json!("B"));
        assert_eq!(feat["properties"]["name_3"], json!("C"));

        let gc = "010700000001000000010100000000000000000000000000000000000000";
        assert_eq!(
            ewkb_hex_to_geojson(gc).unwrap(),
            json!({"type": "GeometryCollection", "geometries": [{"type": "Point", "coordinates": [0.0, 0.0]}]})
        );
        assert_eq!(
            ewkb_hex_to_geojson("0101000000000000000000F87F0000000000000000"),
            Some(Value::Null)
        );
        assert!(ewkb_hex_to_geojson("01010000000000000000").is_none());

        let obj_feat = geojson_feature(
            &["geom".into()],
            &[json!({"type": "Point", "coordinates": [3, 4]})],
            0,
        )
        .unwrap();
        assert_eq!(
            obj_feat["geometry"],
            json!({"type": "Point", "coordinates": [3, 4]})
        );

        let null_feat = geojson_feature(&["geom".into()], &[Value::Null], 0).unwrap();
        assert_eq!(null_feat["geometry"], Value::Null);
    }
}
