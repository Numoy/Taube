pub mod postgis;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtensionDescriptor {
    pub id: &'static str,
    pub pg_extension_names: &'static [&'static str],
    pub label: &'static str,
    pub summary: &'static str,
}

pub const BUILTIN_EXTENSIONS: &[ExtensionDescriptor] = &[
    ExtensionDescriptor {
        id: "postgis",
        pg_extension_names: &[
            "postgis",
            "postgis_topology",
            "postgis_raster",
            "postgis_sfcgal",
        ],
        label: "PostGIS",
        summary: "Spatial geometry/geography decoding, coordinate transforms, map views, and GeoJSON export.",
    },
    ExtensionDescriptor {
        id: "pgvector",
        pg_extension_names: &["vector"],
        label: "pgvector",
        summary: "Embedding inspection, nearest neighbors, and vector search SQL.",
    },
    ExtensionDescriptor {
        id: "timescaledb",
        pg_extension_names: &["timescaledb"],
        label: "TimescaleDB",
        summary: "Time-series view, time_bucket aggregations, and hypertable SQL helpers.",
    },
    ExtensionDescriptor {
        id: "pg_cron",
        pg_extension_names: &["pg_cron"],
        label: "pg_cron",
        summary: "Inspect cron.job schedules and run history with decoded cron expressions.",
    },
    ExtensionDescriptor {
        id: "ltree",
        pg_extension_names: &["ltree"],
        label: "ltree",
        summary: "Inspect hierarchical label paths and generate ancestor/descendant SQL.",
    },
    ExtensionDescriptor {
        id: "hstore",
        pg_extension_names: &["hstore"],
        label: "hstore",
        summary: "Inspect key-value hstore cells, copy as JSON, and filter keys.",
    },
    ExtensionDescriptor {
        id: "pg_trgm",
        pg_extension_names: &["pg_trgm"],
        label: "pg_trgm",
        summary: "Fuzzy trigram similarity SQL helpers and function completion.",
    },
    ExtensionDescriptor {
        id: "pg_stat_statements",
        pg_extension_names: &["pg_stat_statements"],
        label: "pg_stat_statements",
        summary: "SQL execution statistics surfaced in Database Monitor Slow Queries.",
    },
];

pub fn find_extension(pg_name: &str) -> Option<&'static ExtensionDescriptor> {
    let normalized = pg_name.trim().to_ascii_lowercase();
    BUILTIN_EXTENSIONS.iter().find(|ext| {
        ext.pg_extension_names
            .iter()
            .any(|candidate| *candidate == normalized)
    })
}

#[cfg(test)]
mod tests {
    use super::{BUILTIN_EXTENSIONS, find_extension};

    #[test]
    fn finds_builtin_plugins_by_pg_extension_name() {
        assert!(!BUILTIN_EXTENSIONS.is_empty());
        assert_eq!(find_extension("postgis").map(|e| e.id), Some("postgis"));
        assert_eq!(
            find_extension("PostGIS_Topology").map(|e| e.id),
            Some("postgis")
        );
        assert_eq!(find_extension(" VECTOR ").map(|e| e.id), Some("pgvector"));
        assert_eq!(
            find_extension("timescaledb").map(|e| e.id),
            Some("timescaledb")
        );
        assert_eq!(find_extension("pg_cron").map(|e| e.id), Some("pg_cron"));
        assert_eq!(find_extension("ltree").map(|e| e.id), Some("ltree"));
        assert_eq!(find_extension("hstore").map(|e| e.id), Some("hstore"));
        assert_eq!(find_extension("pg_trgm").map(|e| e.id), Some("pg_trgm"));
        assert_eq!(
            find_extension("pg_stat_statements").map(|e| e.id),
            Some("pg_stat_statements")
        );
        assert!(find_extension("unknown_extension").is_none());
    }
}
