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
        assert!(find_extension("unknown_extension").is_none());
    }
}
