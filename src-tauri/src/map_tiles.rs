use crate::database::AppError;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

const MAX_CACHE_ENTRIES: usize = 256;
const MAX_CACHE_BYTES: usize = 16 * 1024 * 1024;
const MAX_TILE_BYTES: usize = 512 * 1024;
const MAX_ZOOM: u8 = 19;

#[derive(Default)]
struct CacheStore {
    entries: HashMap<String, String>,
    order: VecDeque<(String, usize)>,
    total_bytes: usize,
}

impl CacheStore {
    fn get(&mut self, key: &str) -> Option<String> {
        let value = self.entries.get(key)?.clone();
        if let Some(position) = self.order.iter().position(|(item, _)| item == key)
            && let Some(item) = self.order.remove(position)
        {
            self.order.push_back(item);
        }
        Some(value)
    }

    fn insert(&mut self, key: String, value: String) {
        let bytes = value.len();
        if bytes > MAX_CACHE_BYTES {
            return;
        }
        if let Some(previous) = self.entries.remove(&key)
            && let Some(position) = self.order.iter().position(|(item, _)| item == &key)
        {
            self.order.remove(position);
            self.total_bytes = self.total_bytes.saturating_sub(previous.len());
        }
        while (self.entries.len() >= MAX_CACHE_ENTRIES
            || self.total_bytes.saturating_add(bytes) > MAX_CACHE_BYTES)
            && let Some((oldest_key, oldest_bytes)) = self.order.pop_front()
        {
            self.entries.remove(&oldest_key);
            self.total_bytes = self.total_bytes.saturating_sub(oldest_bytes);
        }
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.order.push_back((key.clone(), bytes));
        self.entries.insert(key, value);
    }
}

pub struct MapTileCache {
    store: Mutex<CacheStore>,
    client: reqwest::Client,
}

impl Default for MapTileCache {
    fn default() -> Self {
        let user_agent = format!(
            "Taube/{} (+https://marvinmaerz.com/projects/taube/)",
            env!("CARGO_PKG_VERSION")
        );
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent(user_agent)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            store: Mutex::new(CacheStore::default()),
            client,
        }
    }
}

pub(crate) fn tile_url(provider: &str, z: u8, x: u32, y: u32) -> Result<String, AppError> {
    if z > MAX_ZOOM {
        return Err(AppError::message("Map tile zoom level is out of range."));
    }
    let limit = 1u32 << z;
    if x >= limit || y >= limit {
        return Err(AppError::message("Map tile coordinates are out of range."));
    }
    match provider {
        "osm" => Ok(format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png")),
        "carto-light" => Ok(format!(
            "https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png"
        )),
        "carto-dark" => Ok(format!(
            "https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png"
        )),
        _ => Err(AppError::message("Unsupported map tile provider.")),
    }
}

pub(crate) fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = chunk.get(1).copied().unwrap_or(0) as usize;
        let b2 = chunk.get(2).copied().unwrap_or(0) as usize;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(triple >> 18) & 0x3F] as char);
        out.push(TABLE[(triple >> 12) & 0x3F] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(triple >> 6) & 0x3F] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[triple & 0x3F] as char
        } else {
            '='
        });
    }
    out
}

impl MapTileCache {
    pub async fn fetch_tile(
        &self,
        provider: &str,
        z: u8,
        x: u32,
        y: u32,
    ) -> Result<String, AppError> {
        let url = tile_url(provider, z, x, y)?;
        let cache_key = format!("{provider}/{z}/{x}/{y}");
        self.fetch_tile_url(&cache_key, &url).await
    }

    pub(crate) async fn fetch_tile_url(
        &self,
        cache_key: &str,
        url: &str,
    ) -> Result<String, AppError> {
        if let Ok(mut store) = self.store.lock()
            && let Some(cached) = store.get(cache_key)
        {
            return Ok(cached);
        }
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|error| AppError::message(format!("Failed to load map tile: {error}")))?;
        if !response.status().is_success() {
            return Err(AppError::message(format!(
                "Map tile server returned HTTP {}.",
                response.status().as_u16()
            )));
        }
        if response
            .content_length()
            .is_some_and(|len| len > MAX_TILE_BYTES as u64)
        {
            return Err(AppError::message(
                "Map tile exceeds the 512 KiB size limit.",
            ));
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|error| AppError::message(format!("Failed to read map tile: {error}")))?;
        if bytes.len() > MAX_TILE_BYTES {
            return Err(AppError::message(
                "Map tile exceeds the 512 KiB size limit.",
            ));
        }
        let mime = detect_image_mime(&bytes).ok_or_else(|| {
            AppError::message("Map tile is not a valid PNG, JPEG, or WebP image.")
        })?;
        let data_url = format!("data:{mime};base64,{}", encode_base64(&bytes));
        if let Ok(mut store) = self.store.lock() {
            store.insert(cache_key.to_string(), data_url.clone());
        }
        Ok(data_url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_tile_providers_and_coordinates() {
        assert_eq!(
            tile_url("osm", 2, 1, 3).unwrap(),
            "https://tile.openstreetmap.org/2/1/3.png"
        );
        assert_eq!(
            tile_url("carto-light", 0, 0, 0).unwrap(),
            "https://a.basemaps.cartocdn.com/light_all/0/0/0.png"
        );
        assert_eq!(
            tile_url("carto-dark", 1, 1, 0).unwrap(),
            "https://a.basemaps.cartocdn.com/dark_all/1/1/0.png"
        );
        assert!(tile_url("custom", 1, 0, 0).is_err());
        assert!(tile_url("osm", 20, 0, 0).is_err());
        assert!(tile_url("osm", 2, 4, 0).is_err());
        assert!(tile_url("osm", 2, 0, 4).is_err());
    }

    #[test]
    fn detects_image_magic_bytes_and_encodes_base64() {
        assert_eq!(
            detect_image_mime(b"\x89PNG\r\n\x1a\nrest"),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]),
            Some("image/jpeg")
        );
        assert_eq!(
            detect_image_mime(b"RIFF\x00\x00\x00\x00WEBP"),
            Some("image/webp")
        );
        assert_eq!(detect_image_mime(b"<svg></svg>"), None);
        assert_eq!(encode_base64(b"hello"), "aGVsbG8=");
        assert_eq!(encode_base64(b"Man"), "TWFu");
    }

    #[test]
    fn lru_cache_hits_updates_and_evicts_by_count_and_bytes() {
        let mut store = CacheStore::default();
        store.insert("too-big".into(), "x".repeat(MAX_CACHE_BYTES + 1));
        assert!(store.get("too-big").is_none());

        store.insert("dup".into(), "first".into());
        store.insert("dup".into(), "second".into());
        assert_eq!(store.get("dup").as_deref(), Some("second"));

        for index in 0..260 {
            store.insert(format!("k{index}"), format!("v{index}"));
        }
        assert!(store.get("k0").is_none());
        assert_eq!(store.get("k259").as_deref(), Some("v259"));
    }

    async fn serve_once(status: &str, content_type: &str, body: Vec<u8>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let status = status.to_string();
        let content_type = content_type.to_string();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut req_buf = [0u8; 512];
                let _ = socket.read(&mut req_buf).await;
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(header.as_bytes()).await;
                let _ = socket.write_all(&body).await;
                let _ = socket.shutdown().await;
            }
        });
        format!("http://{addr}/tile.png")
    }

    #[tokio::test]
    async fn fetch_tile_url_caches_valid_tiles_and_rejects_invalid_responses() {
        let cache = MapTileCache::default();
        let png = b"\x89PNG\r\n\x1a\npayload".to_vec();
        let ok_url = serve_once("200 OK", "image/png", png).await;
        let data_url = cache.fetch_tile_url("test/0/0/0", &ok_url).await.unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        let cached = cache
            .fetch_tile_url("test/0/0/0", "http://127.0.0.1:1/unreachable")
            .await
            .unwrap();
        assert_eq!(cached, data_url);

        let err_url = serve_once("404 Not Found", "text/plain", b"missing".to_vec()).await;
        assert!(
            cache
                .fetch_tile_url("test/0/0/1", &err_url)
                .await
                .unwrap_err()
                .message
                .contains("404")
        );

        let big_url = serve_once("200 OK", "image/png", vec![0u8; MAX_TILE_BYTES + 1]).await;
        assert!(
            cache
                .fetch_tile_url("test/0/0/2", &big_url)
                .await
                .unwrap_err()
                .message
                .contains("512 KiB")
        );

        let svg_url = serve_once("200 OK", "image/svg+xml", b"<svg/>".to_vec()).await;
        assert!(
            cache
                .fetch_tile_url("test/0/0/3", &svg_url)
                .await
                .unwrap_err()
                .message
                .contains("PNG, JPEG, or WebP")
        );

        assert!(cache.fetch_tile("invalid", 0, 0, 0).await.is_err());
    }
}
