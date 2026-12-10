//! Hydra-compatible Download Sources & 8-connection parallel HTTP range downloader.
//! Ships zero built-in sources: users add their own source JSON URLs in Settings.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::hosts;
use crate::models::{DownloadItem, DownloadOption, DownloadSource};

const PARALLEL_CONNECTIONS: usize = 8;
const CHUNK_SIZE: u64 = 8 * 1024 * 1024; // 8 MiB per range job

fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .pool_max_idle_per_host(16)
            .tcp_nodelay(true)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build download http client")
    })
}

struct ActiveJob {
    cancel: Arc<AtomicBool>,
    pause_mode: Arc<AtomicBool>, // true = pause, false = cancel
    downloaded: Arc<AtomicU64>,
    total: Arc<AtomicU64>,
    speed_bps: Arc<AtomicI64>,
}

fn active_jobs() -> &'static Mutex<HashMap<i64, Arc<ActiveJob>>> {
    static JOBS: OnceLock<Mutex<HashMap<i64, Arc<ActiveJob>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

// ---------------------------------------------------------------------------
// Hydra Download Source JSON parsing & title matching
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct RawSource {
    name: String,
    #[serde(default)]
    downloads: Vec<RawSourceEntry>,
}

#[derive(Debug, Deserialize)]
struct RawSourceEntry {
    title: String,
    #[serde(default)]
    uris: Vec<String>,
    #[serde(alias = "file_size", alias = "fileSize")]
    file_size: Option<String>,
    #[serde(alias = "upload_date", alias = "uploadDate")]
    upload_date: Option<String>,
}

pub fn normalize_title(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut paren_depth = 0u32;
    let mut bracket_depth = 0u32;

    for ch in raw.chars() {
        match ch {
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            _ if paren_depth > 0 || bracket_depth > 0 => {}
            '™' | '®' | '©' => {}
            c if c.is_ascii_alphanumeric() => out.push(c.to_ascii_lowercase()),
            _ => {
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
        }
    }
    out.trim().to_string()
}

pub async fn fetch_and_store_source(
    db: &Arc<Mutex<Connection>>,
    url: &str,
) -> Result<DownloadSource, String> {
    let url = url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Source URL must start with http:// or https://".into());
    }

    let res = http_client()
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
        .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("Could not fetch download source: {e}"))?;

    if res.status().as_u16() == 403 || res.status().as_u16() == 503 {
        let is_cf_header = res
            .headers()
            .get("cf-mitigated")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.eq_ignore_ascii_case("challenge"))
            .unwrap_or(false);

        // Retry with Windows system curl (Schannel TLS) in case the host blocked rustls's TLS fingerprint.
        if let Ok(parsed) = fetch_source_via_system_curl(url).await {
            return store_parsed_source(db, url, parsed);
        }

        let body = res.text().await.unwrap_or_default();
        if is_cf_header
            || body.contains("Just a moment")
            || body.contains("cf-browser-verification")
            || body.contains("cloudflare")
        {
            return Err("CLOUDFLARE_CHALLENGE".into());
        }
        return Err(format!("Download source returned HTTP {}", 403));
    }

    if !res.status().is_success() {
        return Err(format!(
            "Download source returned HTTP {}",
            res.status().as_u16()
        ));
    }

    let parsed: RawSource = res
        .json()
        .await
        .map_err(|e| format!("Invalid Hydra download source JSON: {e}"))?;

    store_parsed_source(db, url, parsed)
}

async fn fetch_source_via_system_curl(url: &str) -> Result<RawSource, String> {
    let url_owned = url.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let output = std::process::Command::new("curl.exe")
                .args([
                    "-sSL",
                    "--max-time",
                    "25",
                    "-A",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                    "-H",
                    "Accept: application/json, text/plain, */*",
                    "-H",
                    "Accept-Language: en-US,en;q=0.9",
                    &url_owned,
                ])
                .creation_flags(0x0800_0000)
                .output()
                .map_err(|e| format!("curl.exe failed: {e}"))?;

            if !output.status.success() {
                return Err("curl.exe returned non-zero status".into());
            }
            serde_json::from_slice::<RawSource>(&output.stdout)
                .map_err(|e| format!("Invalid JSON from curl: {e}"))
        }
        #[cfg(not(windows))]
        {
            let _ = url_owned;
            Err("Not on Windows".into())
        }
    })
    .await
    .map_err(|e| format!("curl task failed: {e}"))?
}

pub fn open_source_verification_window(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    url: &str,
) -> Result<(), String> {
    use std::io::Read;
    use std::net::TcpListener;
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    let parsed_url: reqwest::Url = url
        .trim()
        .parse()
        .map_err(|e| format!("Invalid URL: {e}"))?;

    if let Some(existing) = app.get_webview_window("source-verify") {
        let _ = existing.destroy();
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not start local import receiver: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Could not start local import receiver: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not read local port: {e}"))?
        .port();

    // Only a request that carries this token in its path is accepted.
    let token = format!(
        "{:x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let thread_token = token.clone();

    let app_handle = app.clone();
    let db_arc = db.clone();
    let source_url = url.trim().to_string();

    std::thread::spawn(move || {
        // Wait up to 5 minutes for the single POST from the verification window,
        // then give the port back instead of blocking forever.
        let deadline = std::time::Instant::now() + Duration::from_secs(300);
        let mut accepted = None;
        while std::time::Instant::now() < deadline {
            match listener.accept() {
                Ok(pair) => {
                    accepted = Some(pair);
                    break;
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(_) => return,
            }
        }
        let Some((mut stream, _)) = accepted else {
            return;
        };
        let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));

        // Read HTTP headers + body
        let mut buf = Vec::with_capacity(64 * 1024);
        let mut tmp = [0u8; 16384];
        let mut header_end = None;
        let mut content_length = 0usize;

        while let Ok(n) = stream.read(&mut tmp) {
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    let hdr = String::from_utf8_lossy(&buf[..pos]);
                    for line in hdr.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                content_length = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(end) = header_end {
                if buf.len() >= end + content_length {
                    break;
                }
            }
        }

        let head_text = String::from_utf8_lossy(&buf[..header_end.unwrap_or(0)]).to_string();
        if !head_text.contains(&format!("/{thread_token} ")) {
            let _ = stream
                .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            let _ = stream.flush();
            return;
        }

        if let Some(end) = header_end {
            let body_bytes = &buf[end..buf.len().min(end + content_length)];
            let body_str = String::from_utf8_lossy(body_bytes);
            let encoded = body_str.strip_prefix("json=").unwrap_or(&body_str);
            if let Ok(decoded) = percent_decode_form(encoded) {
                if let Ok(parsed) = serde_json::from_str::<RawSource>(&decoded) {
                    if let Ok(added) = store_parsed_source(&db_arc, &source_url, parsed) {
                        let _ = app_handle.emit("sources-updated", &added);
                    }
                }
            }
        }

        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK");
        let _ = stream.flush();

        let h = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            if let Some(w) = h.get_webview_window("source-verify") {
                let _ = w.destroy();
            }
        });
    });

    let init_script = format!(
        r#"
(function() {{
  if (window.__kestrelSourceWatcher) return;
  window.__kestrelSourceWatcher = true;
  var sent = false;
  var timer = setInterval(function() {{
    if (sent) return;
    try {{
      var text = (document.body && (document.body.innerText || document.body.textContent) || "").trim();
      if (text.startsWith("{{") && text.indexOf('"downloads"') !== -1) {{
        var obj = JSON.parse(text);
        if (obj && typeof obj.name === "string" && Array.isArray(obj.downloads)) {{
          sent = true;
          clearInterval(timer);
          var form = document.createElement("form");
          form.method = "POST";
          form.action = "http://127.0.0.1:{port}/{token}";
          var input = document.createElement("textarea");
          input.name = "json";
          input.value = text;
          form.appendChild(input);
          form.style.display = "none";
          document.body.appendChild(form);
          form.submit();
        }}
      }}
    }} catch (e) {{}}
  }}, 500);
}})();
"#
    );

    WebviewWindowBuilder::new(
        app,
        "source-verify",
        WebviewUrl::External(parsed_url),
    )
    .title("Verify Source — Complete check to import")
    .inner_size(900.0, 680.0)
    .center()
    .initialization_script(&init_script)
    .build()
    .map_err(|e| format!("Could not open verification window: {e}"))?;

    Ok(())
}

fn percent_decode_form(input: &str) -> Result<String, ()> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16).ok_or(())?;
            let lo = (bytes[i + 2] as char).to_digit(16).ok_or(())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

pub fn import_source_file(
    db: &Arc<Mutex<Connection>>,
    path: &str,
) -> Result<DownloadSource, String> {
    let content = fs::read_to_string(path.trim())
        .map_err(|e| format!("Could not read JSON file: {e}"))?;
    let parsed: RawSource = serde_json::from_str(&content)
        .map_err(|e| format!("Invalid Hydra download source JSON: {e}"))?;
    let source_key = format!("file://{}", path.trim());
    store_parsed_source(db, &source_key, parsed)
}

fn store_parsed_source(
    db: &Arc<Mutex<Connection>>,
    url: &str,
    parsed: RawSource,
) -> Result<DownloadSource, String> {

    let name = parsed.name.trim().to_string();
    if name.is_empty() {
        return Err("Download source JSON is missing a name.".into());
    }

    let now = chrono::Utc::now().timestamp();
    let count = parsed.downloads.len() as i64;

    let mut conn = db.lock().unwrap_or_else(|e| e.into_inner());
    let tx = conn.transaction().map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT INTO download_sources (name, url, download_count, synced_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(url) DO UPDATE SET
            name = excluded.name,
            download_count = excluded.download_count,
            synced_at = excluded.synced_at",
        params![name, url, count, now],
    )
    .map_err(|e| e.to_string())?;

    let source_id: i64 = tx
        .query_row(
            "SELECT id FROM download_sources WHERE url = ?1",
            [url],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    tx.execute(
        "DELETE FROM download_source_items WHERE source_id = ?1",
        [source_id],
    )
    .map_err(|e| e.to_string())?;

    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO download_source_items
                    (source_id, title, norm_title, uris_json, file_size, upload_date)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|e| e.to_string())?;

        for entry in &parsed.downloads {
            let title = entry.title.trim();
            if title.is_empty() || entry.uris.is_empty() {
                continue;
            }
            let norm = normalize_title(title);
            let uris_json = serde_json::to_string(&entry.uris).unwrap_or_else(|_| "[]".into());
            stmt.execute(params![
                source_id,
                title,
                norm,
                uris_json,
                entry.file_size,
                entry.upload_date
            ])
            .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().map_err(|e| e.to_string())?;

    Ok(DownloadSource {
        id: source_id,
        name,
        url: url.to_string(),
        download_count: count,
        synced_at: now,
    })
}

pub fn match_download_options(conn: &Connection, game_title: &str) -> Result<Vec<DownloadOption>, String> {
    let norm = normalize_title(game_title);
    if norm.is_empty() {
        return Ok(Vec::new());
    }

    let pattern = format!("%{norm}%");
    let prefix = format!("{norm}%");
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.name, i.title, i.uris_json, i.file_size, i.upload_date
             FROM download_source_items i
             JOIN download_sources s ON s.id = i.source_id
             WHERE i.norm_title LIKE ?1
             ORDER BY (i.norm_title = ?2) DESC, (i.norm_title LIKE ?3) DESC, LENGTH(i.title) ASC
             LIMIT 40",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![pattern, norm, prefix], |row| {
            let uris_raw: String = row.get(3)?;
            let uris: Vec<String> = serde_json::from_str(&uris_raw).unwrap_or_default();
            Ok(DownloadOption {
                source_id: row.get(0)?,
                source_name: row.get(1)?,
                title: row.get(2)?,
                uris,
                file_size: row.get(4)?,
                upload_date: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// High-speed Parallel Byte-Range Downloader
// ---------------------------------------------------------------------------

pub fn default_download_dir() -> PathBuf {
    let base = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\Users\\Public"));
    base.join("Downloads").join("Kestrel")
}

fn sanitize_filename(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = clean.trim().trim_matches('.');
    if trimmed.is_empty() {
        "download.bin".to_string()
    } else {
        trimmed.to_string()
    }
}

fn has_usable_extension(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| !e.is_empty() && e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or(false)
}

fn last_segment(value: &str) -> String {
    value
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(value)
        .trim()
        .to_string()
}

fn filename_from_disposition(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();

    // filename*=UTF-8''My%20Game.zip  (preferred form)
    if let Some(idx) = lower.find("filename*=") {
        let rest = &value[idx + "filename*=".len()..];
        let rest = rest.trim_start_matches([' ', '\'', '"']);
        let tail = match rest.split_once("''") {
            Some((_charset, name)) => name,
            None => rest,
        };
        let tail = tail.split(';').next().unwrap_or(tail).trim().trim_matches('"');
        if let Ok(decoded) = percent_decode_form(tail) {
            let name = last_segment(&decoded);
            if !name.is_empty() {
                return Some(name);
            }
        }
    }

    if let Some(idx) = lower.find("filename=") {
        let rest = &value[idx + "filename=".len()..];
        let rest = rest.split(';').next().unwrap_or(rest).trim().trim_matches('"');
        let name = last_segment(rest);
        if !name.is_empty() {
            return Some(name);
        }
    }
    None
}

fn ext_from_content_type(value: &str) -> Option<&'static str> {
    let ct = value
        .split(';')
        .next()
        .unwrap_or(value)
        .trim()
        .to_ascii_lowercase();
    let ext = match ct.as_str() {
        "application/zip" | "application/x-zip-compressed" => "zip",
        "application/x-rar-compressed" | "application/x-rar" | "application/vnd.rar" => "rar",
        "application/x-7z-compressed" => "7z",
        "application/x-msdownload"
        | "application/x-msdos-program"
        | "application/vnd.microsoft.portable-executable"
        | "application/exe" => "exe",
        "application/x-msi" => "msi",
        "application/x-iso9660-image" | "application/iso-image" => "iso",
        "application/x-bittorrent" => "torrent",
        "application/gzip" | "application/x-gzip" => "gz",
        "application/x-tar" => "tar",
        "application/vnd.android.package-archive" => "apk",
        "application/pdf" => "pdf",
        "video/mp4" => "mp4",
        "video/x-matroska" => "mkv",
        _ => return None,
    };
    Some(ext)
}

fn name_from_query(url: &reqwest::Url) -> Option<String> {
    for (key, value) in url.query_pairs() {
        let key = key.to_ascii_lowercase();
        let looks_like_name = key.contains("file") || key.contains("name") || key == "f";
        if looks_like_name && has_usable_extension(&value) {
            let name = last_segment(&value);
            if !name.is_empty() {
                return Some(sanitize_filename(&name));
            }
        }
    }
    None
}

fn name_from_path(url: &reqwest::Url) -> Option<String> {
    let seg = url.path_segments()?.next_back()?.trim().to_string();
    if seg.is_empty() {
        return None;
    }
    let decoded = percent_decode_form(&seg).unwrap_or(seg);
    if has_usable_extension(&decoded) {
        Some(sanitize_filename(&decoded))
    } else {
        None
    }
}

fn served_name(res: &reqwest::Response) -> Option<String> {
    res.headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(filename_from_disposition)
}

fn served_ext(res: &reqwest::Response) -> Option<&'static str> {
    res.headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(ext_from_content_type)
}

/// Finds the real file name: server header first, then URL hints, then the title.
async fn resolve_filename(url: &str, title: &str) -> String {
    let parsed = reqwest::Url::parse(url).ok();

    let mut header_name: Option<String> = None;
    let mut header_ext: Option<&'static str> = None;

    if let Ok(res) = http_client().head(url).send().await {
        header_name = served_name(&res);
        header_ext = served_ext(&res);
    }

    // Some hosts only send the real name on a ranged GET.
    if header_name.is_none() && header_ext.is_none() {
        if let Ok(res) = http_client()
            .get(url)
            .header(reqwest::header::RANGE, "bytes=0-0")
            .send()
            .await
        {
            header_name = served_name(&res);
            header_ext = served_ext(&res);
        }
    }

    if let Some(name) = header_name {
        let clean = sanitize_filename(&name);
        if clean != "download.bin" && !clean.is_empty() {
            return clean;
        }
    }

    if let Some(p) = parsed.as_ref() {
        if let Some(name) = name_from_query(p) {
            return name;
        }
        if let Some(name) = name_from_path(p) {
            return name;
        }
    }

    let mut base = sanitize_filename(title);
    if base == "download.bin" || base.is_empty() {
        base = "download".to_string();
    }
    let ext = header_ext.unwrap_or("bin");
    if has_usable_extension(&base) {
        base
    } else {
        format!("{base}.{ext}")
    }
}

/// Never overwrite a finished file: adds " (2)", " (3)" and so on.
fn unique_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for i in 2..10_000 {
        let cand = dir.join(format!("{stem} ({i}){ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{stem}-{}{ext}", chrono::Utc::now().timestamp()))
}

/// A job cannot survive an app restart, so mark leftovers as paused instead of
/// leaving a row that says "active" with nothing behind it.
pub fn reconcile_interrupted(db: &Arc<Mutex<Connection>>) {
    let conn = db.lock().unwrap_or_else(|e| e.into_inner());
    let _ = conn.execute("UPDATE downloads SET status = 'paused' WHERE status = 'active'", []);
}

pub fn list_downloads(conn: &Connection) -> Result<Vec<DownloadItem>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, appid, title, cover_url, source_name, url, save_dir, file_path,
                    status, downloaded_bytes, total_bytes, error_msg, created_at
             FROM downloads
             ORDER BY created_at DESC, id DESC",
        )
        .map_err(|e| e.to_string())?;

    let jobs = active_jobs().lock().unwrap_or_else(|e| e.into_inner());
    let rows = stmt
        .query_map([], |row| {
            let id: i64 = row.get(0)?;
            let mut item = DownloadItem {
                id,
                appid: row.get(1)?,
                title: row.get(2)?,
                cover_url: row.get(3)?,
                source_name: row.get(4)?,
                url: row.get(5)?,
                save_dir: row.get(6)?,
                file_path: row.get(7)?,
                status: row.get(8)?,
                downloaded_bytes: row.get(9)?,
                total_bytes: row.get(10)?,
                speed_bps: 0,
                error_msg: row.get(11)?,
                created_at: row.get(12)?,
            };
            if let Some(job) = jobs.get(&id) {
                item.downloaded_bytes = job.downloaded.load(Ordering::Relaxed) as i64;
                let t = job.total.load(Ordering::Relaxed) as i64;
                if t > 0 {
                    item.total_bytes = t;
                }
                item.speed_bps = job.speed_bps.load(Ordering::Relaxed);
            }
            Ok(item)
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn open_magnet_uri(uri: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", uri])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| format!("Could not open magnet link: {e}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = uri;
        Err("Magnet links are only supported on Windows.".into())
    }
}

pub async fn start_download(
    app: AppHandle,
    db: Arc<Mutex<Connection>>,
    appid: Option<i64>,
    title: String,
    cover_url: Option<String>,
    source_name: String,
    url: String,
    save_dir: PathBuf,
    save_name: Option<String>,
) -> Result<i64, String> {
    let url = url.trim().to_string();
    if url.starts_with("magnet:") {
        open_magnet_uri(&url)?;
        return Ok(0);
    }
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Unsupported download URI (expected http/https or magnet).".into());
    }

    // A source link is usually a web page; ask the host for the real file.
    let direct = match hosts::resolve(&url).await {
        Ok(direct) => direct,
        Err(e) if e == hosts::NEEDS_BROWSER => {
            open_browser_resolve(
                &app,
                &url,
                BrowserPending {
                    appid,
                    title: title.clone(),
                    cover_url: cover_url.clone(),
                    source_name: source_name.clone(),
                    save_dir: save_dir.clone(),
                    resume_id: None,
                },
            )?;
            return Err(hosts::NEEDS_BROWSER.into());
        }
        Err(e) => return Err(e),
    };

    fs::create_dir_all(&save_dir).map_err(|e| format!("Cannot create download folder: {e}"))?;
    // The resolver window knows the real name from the server; use it when it has one.
    let known_name = save_name
        .map(|s| sanitize_filename(&s))
        .filter(|s| has_usable_extension(s));
    let filename = match known_name {
        Some(name) => name,
        None => resolve_filename(&direct, &title).await,
    };
    let final_path = unique_path(&save_dir, &filename);
    let now = chrono::Utc::now().timestamp();

    let id: i64 = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute(
            "INSERT INTO downloads
                (appid, title, cover_url, source_name, url, direct_url, save_dir, file_path, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', ?9)",
            params![
                appid,
                title,
                cover_url,
                source_name,
                url,
                direct.clone(),
                save_dir.to_string_lossy().to_string(),
                final_path.to_string_lossy().to_string(),
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        conn.last_insert_rowid()
    };

    spawn_download_worker(app, db, id, url, Some(direct), final_path, false);
    Ok(id)
}

/// What the app knows while the browser window resolves a host page.
#[derive(Clone)]
pub struct BrowserPending {
    pub appid: Option<i64>,
    pub title: String,
    pub cover_url: Option<String>,
    pub source_name: String,
    pub save_dir: PathBuf,
    /// Set when an existing row is restarted instead of a fresh download.
    pub resume_id: Option<i64>,
}

/// Forgets the browser row so its late events do not touch the download.
fn take_browser_row(id: i64) -> bool {
    let mut guard = BROWSER_ROW.lock().unwrap_or_else(|e| e.into_inner());
    if guard.as_ref().map(|(_, row_id)| *row_id == id).unwrap_or(false) {
        *guard = None;
        true
    } else {
        false
    }
}

/// The browser window already started the transfer, so nothing else may
/// start a second one and the watchdog must not close the window.
static BROWSER_TOOK_OVER: AtomicBool = AtomicBool::new(false);
/// File path and row id of the transfer the browser window is writing now.
static BROWSER_ROW: Mutex<Option<(String, i64)>> = Mutex::new(None);

fn extension_from_link(link: &str) -> Option<String> {
    let tail = link.rsplit(['/', '?']).next().unwrap_or(link);
    let (_, ext) = tail.rsplit_once('.')?;
    let ext = ext.trim();
    if !ext.is_empty() && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        Some(ext.to_ascii_lowercase())
    } else {
        None
    }
}

fn after_delay(app: AppHandle, destroy_window: bool) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = handle.get_webview_window("link-resolve") {
                if destroy_window {
                    let _ = w.destroy();
                } else {
                    let _ = w.hide();
                }
            }
        });
    });
}

/// Sends the browser's own download into the folder the user picked and
/// tracks its size, because WebView2 gives no progress events.
fn browser_take_over(
    app: &AppHandle,
    pending: &BrowserPending,
    page_url: &str,
    link: &str,
    destination: &mut PathBuf,
) -> bool {
    let suggested = destination
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| sanitize_filename(n))
        .filter(|n| has_usable_extension(n));
    let filename = match suggested {
        Some(name) => name,
        None => match extension_from_link(link) {
            Some(ext) => format!("{}.{ext}", sanitize_filename(&pending.title)),
            None => format!("{}.bin", sanitize_filename(&pending.title)),
        },
    };

    let _ = fs::create_dir_all(&pending.save_dir);
    let target = unique_path(&pending.save_dir, &filename);
    *destination = target.clone();

    let db = app.state::<crate::AppState>().db.clone();
    let now = chrono::Utc::now().timestamp();
    let id = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        match pending.resume_id {
            Some(existing) => conn
                .execute(
                    "UPDATE downloads
                        SET direct_url = ?1, save_dir = ?2, file_path = ?3, status = 'active',
                            downloaded_bytes = 0, total_bytes = 0, error_msg = NULL, via_browser = 1
                      WHERE id = ?4",
                    params![
                        link,
                        pending.save_dir.to_string_lossy().to_string(),
                        target.to_string_lossy().to_string(),
                        existing
                    ],
                )
                .map(|_| existing),
            None => conn
                .execute(
                    "INSERT INTO downloads
                        (appid, title, cover_url, source_name, url, direct_url, save_dir, file_path,
                         status, downloaded_bytes, total_bytes, created_at, via_browser)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', 0, 0, ?9, 1)",
                    params![
                        pending.appid,
                        pending.title,
                        pending.cover_url,
                        pending.source_name,
                        page_url,
                        link,
                        pending.save_dir.to_string_lossy().to_string(),
                        target.to_string_lossy().to_string(),
                        now
                    ],
                )
                .map(|_| conn.last_insert_rowid()),
        }
    };

    BROWSER_TOOK_OVER.store(true, Ordering::Relaxed);
    let Ok(id) = id else {
        // Without a row the file still lands in the right folder.
        return true;
    };
    *BROWSER_ROW.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((target.to_string_lossy().to_string(), id));
    let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));

    // The browser gives no progress events, so this job carries the numbers
    // the Downloads page reads (size on disk, speed, total size).
    let job = Arc::new(ActiveJob {
        cancel: Arc::new(AtomicBool::new(false)),
        pause_mode: Arc::new(AtomicBool::new(false)),
        downloaded: Arc::new(AtomicU64::new(0)),
        total: Arc::new(AtomicU64::new(0)),
        speed_bps: Arc::new(AtomicI64::new(0)),
    });
    active_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, job.clone());

    watch_browser_download(app.clone(), db.clone(), id, target, job.clone());

    let link_for_size = link.to_string();
    let job_for_size = job.clone();
    let app_for_size = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(total) = fetch_total_size(&link_for_size).await {
            job_for_size.total.store(total, Ordering::Relaxed);
            let _ = app_for_size.emit("downloads-updated", serde_json::json!({ "id": id }));
        }
    });
    true
}

/// Asks the file link how big the file is, so the bar can show a percentage.
async fn fetch_total_size(link: &str) -> Option<u64> {
    let res = http_client()
        .get(link)
        .header("Range", "bytes=0-0")
        .send()
        .await
        .ok()?;

    if !res.status().is_success() {
        return None;
    }

    let kind = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    // A web page is not the file: its size says nothing.
    if kind.contains("text/html") || kind.contains("application/xhtml") {
        return None;
    }

    let total = res
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('/').next().map(|s| s.trim().to_string()))
        .and_then(|s| s.parse::<u64>().ok())
        .or_else(|| {
            res.headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok())
        });

    // Small answers are error pages, not games.
    total.filter(|&t| t > 1_000_000)
}

fn watch_browser_download(
    app: AppHandle,
    db: Arc<Mutex<Connection>>,
    id: i64,
    path: PathBuf,
    job: Arc<ActiveJob>,
) {
    const TICK_MS: u64 = 700;
    std::thread::spawn(move || {
        let mut last = -1i64;
        loop {
            std::thread::sleep(Duration::from_millis(TICK_MS));
            let status: Option<String> = {
                let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                conn.query_row("SELECT status FROM downloads WHERE id = ?1", params![id], |r| {
                    r.get(0)
                })
                .ok()
            };
            if status.as_deref() != Some("active") {
                return;
            }
            let size = fs::metadata(&path).map(|m| m.len() as i64).unwrap_or(0);
            job.downloaded.store(size.max(0) as u64, Ordering::Relaxed);
            if last >= 0 {
                let growth = size - last;
                let bps = if growth > 0 {
                    (growth as i128 * 1000 / TICK_MS as i128) as i64
                } else {
                    0
                };
                job.speed_bps.store(bps, Ordering::Relaxed);
            }
            if size != last {
                last = size;
                {
                    let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                    let _ = conn.execute(
                        "UPDATE downloads SET downloaded_bytes = ?1 WHERE id = ?2",
                        params![size, id],
                    );
                }
                let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));
            }
        }
    });
}

/// Closes the book on the file the browser window wrote.
fn browser_finished(app: &AppHandle, success: bool, path: Option<&Path>) {
    let Some((_, id)) = BROWSER_ROW
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
    else {
        return;
    };

    active_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);

    let db = app.state::<crate::AppState>().db.clone();
    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        if success {
            let size = path
                .and_then(|p| fs::metadata(p).ok())
                .map(|m| m.len() as i64)
                .unwrap_or(0);
            let _ = conn.execute(
                "UPDATE downloads
                    SET status = 'completed', downloaded_bytes = ?1, total_bytes = ?1, error_msg = NULL
                  WHERE id = ?2",
                params![size, id],
            );
            if let Some(p) = path {
                let _ = conn.execute(
                    "UPDATE downloads SET file_path = ?1 WHERE id = ?2",
                    params![p.to_string_lossy().to_string(), id],
                );
            }
        } else {
            let _ = conn.execute(
                "UPDATE downloads
                    SET status = 'error', error_msg = 'The file site stopped the download. Try another mirror.'
                  WHERE id = ?1",
                params![id],
            );
        }
    }

    let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));
    after_delay(app.clone(), true);
}

/// Opens a real browser window at the file page. When the site passes its
/// check, the page script sends the real file link back to us.
pub fn open_browser_resolve(
    app: &AppHandle,
    page_url: &str,
    pending: BrowserPending,
) -> Result<(), String> {
    use std::io::Read;
    use std::net::TcpListener;
    use tauri::webview::DownloadEvent;
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    // A window left over from Pause breaks the build and shows up empty.
    if let Some(old) = app.get_webview_window("link-resolve") {
        let _ = old.destroy();
        std::thread::sleep(Duration::from_millis(250));
    }

    let parsed_url: reqwest::Url = page_url
        .trim()
        .parse()
        .map_err(|e| format!("Invalid URL: {e}"))?;

    if let Some(existing) = app.get_webview_window("link-resolve") {
        let _ = existing.destroy();
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not start link receiver: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Could not start link receiver: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not read local port: {e}"))?
        .port();

    let token = format!(
        "{:x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let thread_token = token.clone();
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(300);
        let mut accepted = None;
        while std::time::Instant::now() < deadline {
            match listener.accept() {
                Ok(pair) => {
                    accepted = Some(pair);
                    break;
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(_) => return,
            }
        }
        let Some((mut stream, _)) = accepted else {
            // No link came back in time: close the window, unless the file is
            // already coming down through it.
            if BROWSER_TOOK_OVER.load(Ordering::Relaxed) {
                return;
            }
            let handle = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                if let Some(w) = handle.get_webview_window("link-resolve") {
                    let _ = w.destroy();
                }
            });
            return;
        };
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));

        let mut buf = Vec::with_capacity(16 * 1024);
        let mut tmp = [0u8; 8192];
        let mut content_length = 0usize;
        let mut header_end = None;
        while let Ok(n) = stream.read(&mut tmp) {
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    let hdr = String::from_utf8_lossy(&buf[..pos]);
                    for line in hdr.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                content_length = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(end) = header_end {
                if buf.len() >= end + content_length {
                    break;
                }
            }
        }

        let head_text = String::from_utf8_lossy(&buf[..header_end.unwrap_or(0)]).to_string();
        let mut sent: Option<String> = None;

        if head_text.contains(&format!("/{thread_token} ")) {
            if let Some(end) = header_end {
                let body = &buf[end..buf.len().min(end + content_length)];
                let body = String::from_utf8_lossy(body).to_string();
                let encoded = body.strip_prefix("link=").unwrap_or(&body);
                if let Ok(decoded) = percent_decode_form(encoded) {
                    sent = hosts::link_from_reported(&decoded);
                } else {
                    sent = hosts::link_from_reported(&body);
                }
            }
        }

        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK");
        let _ = stream.flush();

        if let Some(link) = sent {
            if BROWSER_TOOK_OVER.load(Ordering::Relaxed) {
                // The window already has the file; do not start a second copy.
                return;
            }
            let _ = app_handle.emit(
                "download-link",
                serde_json::json!({ "url": link, "name": serde_json::Value::Null }),
            );
        }

        let handle = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            if let Some(w) = handle.get_webview_window("link-resolve") {
                let _ = w.destroy();
            }
        });
    });

    let script = format!(
        r#"
(function() {{
  if (window.__kestrelLinkWatcher) return;
  window.__kestrelLinkWatcher = true;
  var done = false;
  function send(link) {{
    if (done || !link) return;
    done = true;
    var form = document.createElement("form");
    form.method = "POST";
    form.action = "http://127.0.0.1:{port}/{token}";
    var input = document.createElement("input");
    input.type = "hidden";
    input.name = "link";
    input.value = link;
    form.appendChild(input);
    form.style.display = "none";
    document.body.appendChild(form);
    form.submit();
  }}
  var started = Date.now();
  var clicked = false;
  function clickDownload() {{
    if (clicked) return;
    var nodes = Array.prototype.slice.call(document.querySelectorAll("button, a, [role=button]"));
    var target = nodes.find(function(n) {{
      var t = (n.textContent || "").trim().toLowerCase();
      return t === "download" || t === "download file" || t === "free download";
    }}) || document.querySelector('#downloadButton, .download-button, a[href*="/download"]');
    if (target) {{ clicked = true; target.click(); }}
  }}
  var timer = setInterval(function() {{
    if (Date.now() - started > 240000) {{ clearInterval(timer); return; }}
    var el = document.querySelector("[hx-get]");
    if (!el) {{
      if (Date.now() - started > 4000) clickDownload();
      return;
    }}
    var href = el.getAttribute("hx-get") || "";
    if (!href) return;
    clearInterval(timer);
    var full = /^https?:/.test(href) ? href : location.origin + (href.charAt(0) === "/" ? "" : "/") + href;
    fetch(full, {{
      headers: {{
        "hx-request": "true",
        "hx-current-url": location.href,
        "hx-target": "server-links",
        "hx-trigger": "dl-btn"
      }},
      credentials: "include",
      redirect: "manual"
    }}).then(function(r) {{
      var loc = r.headers.get("HX-Redirect") || r.headers.get("Location");
      if (loc) {{ send(loc); return null; }}
      return r.text().then(function(body) {{
        var m = body.match(/https?:\/\/[^"'\s<>]+/);
        if (m) send(m[0]);
      }});
    }}).catch(function() {{}});
  }}, 800);
}})();
"#
    );

    // If the page itself starts a download, keep it and send it to the folder
    // the user picked. The window hides and the Downloads page shows progress.
    BROWSER_TOOK_OVER.store(false, Ordering::Relaxed);
    *BROWSER_ROW.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let window_handle = app.clone();
    let pending_for_download = pending.clone();
    let page_for_download = page_url.to_string();
    WebviewWindowBuilder::new(app, "link-resolve", WebviewUrl::External(parsed_url))
        .title("Getting the real download link…")
        .inner_size(900.0, 680.0)
        .center()
        .initialization_script(&script)
        .on_download(move |_webview, event| {
            match event {
                DownloadEvent::Requested { url, destination } => {
                    let link = url.to_string();
                    let taken = browser_take_over(
                        &window_handle,
                        &pending_for_download,
                        &page_for_download,
                        &link,
                        destination,
                    );
                    if taken {
                        after_delay(window_handle.clone(), false);
                    }
                    taken
                }
                DownloadEvent::Finished { success, path, .. } => {
                    browser_finished(&window_handle, success, path.as_deref());
                    true
                }
                _ => true,
            }
        })
        .build()
        .map_err(|e| format!("Could not open the link window: {e}"))?;

    Ok(())
}

pub fn pause_download(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    id: i64,
) -> Result<(), String> {
    if take_browser_row(id) {
        // Close the window: that stops the transfer it runs.
        after_delay(app.clone(), true);
        active_jobs()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        {
            let conn = db.lock().unwrap_or_else(|e| e.into_inner());
            conn.execute(
                "UPDATE downloads SET status = 'paused', error_msg = NULL WHERE id = ?1",
                [id],
            )
            .map_err(|e| e.to_string())?;
        }
        let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));
        return Ok(());
    }

    if let Some(job) = active_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned()
    {
        job.pause_mode.store(true, Ordering::SeqCst);
        job.cancel.store(true, Ordering::SeqCst);
    } else {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute(
            "UPDATE downloads SET status = 'paused' WHERE id = ?1 AND status = 'active'",
            [id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn resume_download(app: AppHandle, db: Arc<Mutex<Connection>>, id: i64) -> Result<(), String> {
    let row = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let row: (String, Option<String>, String, Option<i64>, String, Option<String>, String, String, i64, i64, i64) = conn
            .query_row(
                "SELECT url, direct_url, file_path, appid, title, cover_url, source_name, save_dir, via_browser, downloaded_bytes, total_bytes
                   FROM downloads WHERE id = ?1",
                [id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                    ))
                },
            )
            .map_err(|e| format!("Download not found: {e}"))?;
        conn.execute(
            "UPDATE downloads SET status = 'active', error_msg = NULL WHERE id = ?1",
            [id],
        )
        .map_err(|e| e.to_string())?;
        row
    };

    let (url, direct_url, file_path, appid, title, cover_url, source_name, save_dir, via_browser, downloaded_bytes, total_bytes) = row;
    let resolved = direct_url.filter(|s| !s.trim().is_empty());

    if via_browser == 1 && resolved.is_none() {
        open_browser_resolve(
            &app,
            &url,
            BrowserPending {
                appid,
                title,
                cover_url,
                source_name,
                save_dir: PathBuf::from(save_dir),
                resume_id: Some(id),
            },
        )?;
        return Ok(());
    }

    spawn_download_worker_with_seed(
        app,
        db,
        id,
        url,
        resolved,
        PathBuf::from(file_path),
        true,
        downloaded_bytes.max(0) as u64,
        total_bytes.max(0) as u64,
    );
    Ok(())
}

pub fn cancel_and_remove_download(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    id: i64,
) -> Result<(), String> {
    if take_browser_row(id) {
        // Stop the window first, then delete what it wrote so far.
        after_delay(app.clone(), true);
        active_jobs()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    }

    if let Some(job) = active_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned()
    {
        job.pause_mode.store(false, Ordering::SeqCst);
        job.cancel.store(true, Ordering::SeqCst);
    }

    let file_path: Option<(String, String)> = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let fp = conn
            .query_row(
                "SELECT file_path, status FROM downloads WHERE id = ?1",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .ok();
        conn.execute("DELETE FROM downloads WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
        fp
    };

    if let Some((fp, status)) = file_path {
        // A finished file is never removed here: "Remove" only clears the row.
        if status != "completed" {
            let part = PathBuf::from(format!("{fp}.part"));
            let meta = PathBuf::from(format!("{fp}.part.meta"));
            // The user asked for no leftovers: drop the file the transfer wrote too.
            let _ = fs::remove_file(&part);
            let _ = fs::remove_file(&meta);
            let _ = fs::remove_file(&fp);
        }
    }

    let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));
    Ok(())
}

fn spawn_download_worker(
    app: AppHandle,
    db: Arc<Mutex<Connection>>,
    id: i64,
    url: String,
    resolved: Option<String>,
    final_path: PathBuf,
    is_resume: bool,
) {
    spawn_download_worker_with_seed(app, db, id, url, resolved, final_path, is_resume, 0, 0);
}

#[allow(clippy::too_many_arguments)]
fn spawn_download_worker_with_seed(
    app: AppHandle,
    db: Arc<Mutex<Connection>>,
    id: i64,
    url: String,
    resolved: Option<String>,
    final_path: PathBuf,
    is_resume: bool,
    seed_downloaded: u64,
    seed_total: u64,
) {
    let job = Arc::new(ActiveJob {
        cancel: Arc::new(AtomicBool::new(false)),
        pause_mode: Arc::new(AtomicBool::new(false)),
        downloaded: Arc::new(AtomicU64::new(seed_downloaded)),
        total: Arc::new(AtomicU64::new(seed_total)),
        speed_bps: Arc::new(AtomicI64::new(0)),
    });

    active_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, job.clone());

    let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));

    tauri::async_runtime::spawn(async move {
        // Spawn a 500ms progress + speed reporter
        let app_prog = app.clone();
        let db_prog = db.clone();
        let job_prog = job.clone();
        let prog_stop = Arc::new(AtomicBool::new(false));
        let prog_stop_clone = prog_stop.clone();

        // A plain OS thread: no async timer dance and no blocked worker threads.
        let reporter = std::thread::spawn(move || {
            let mut last_bytes = job_prog.downloaded.load(Ordering::Relaxed);
            let mut tick = 0u32;
            while !prog_stop_clone.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(500));
                if prog_stop_clone.load(Ordering::Relaxed) {
                    break;
                }
                let cur = job_prog.downloaded.load(Ordering::Relaxed);
                let delta = cur.saturating_sub(last_bytes);
                last_bytes = cur;
                let bps = (delta * 2) as i64;
                job_prog.speed_bps.store(bps, Ordering::Relaxed);

                tick += 1;
                if tick % 4 == 0 {
                    let tot = job_prog.total.load(Ordering::Relaxed) as i64;
                    let conn = db_prog.lock().unwrap_or_else(|e| e.into_inner());
                    let _ = conn.execute(
                        "UPDATE downloads SET downloaded_bytes = ?1, total_bytes = MAX(total_bytes, ?2) WHERE id = ?3",
                        params![cur as i64, tot, id],
                    );
                }
                let _ = app_prog.emit("downloads-updated", serde_json::json!({ "id": id }));
            }
        });

        // Links from file hosts expire: try saved direct_url first, otherwise re-resolve.
        let result = match resolved {
            Some(direct) => {
                match run_download_transfer(&direct, &final_path, &job, is_resume).await {
                    Ok(()) => Ok(()),
                    Err(_) if !job.cancel.load(Ordering::SeqCst) => {
                        match hosts::resolve(&url).await {
                            Ok(fresh) => {
                                {
                                    let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                                    let _ = conn.execute(
                                        "UPDATE downloads SET direct_url = ?1 WHERE id = ?2",
                                        params![fresh.clone(), id],
                                    );
                                }
                                run_download_transfer(&fresh, &final_path, &job, is_resume).await
                            }
                            Err(e) if e == hosts::NEEDS_BROWSER => {
                                {
                                    let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                                    let _ = conn.execute(
                                        "UPDATE downloads SET direct_url = NULL WHERE id = ?1",
                                        params![id],
                                    );
                                }
                                Err(
                                    "This source needs a browser check. Click Retry or start it again."
                                        .to_string(),
                                )
                            }
                            Err(e) => Err(e),
                        }
                    }
                    Err(e) => Err(e),
                }
            }
            None => match hosts::resolve(&url).await {
                Ok(direct) => run_download_transfer(&direct, &final_path, &job, is_resume).await,
                Err(e) if e == hosts::NEEDS_BROWSER => Err(
                    "This source needs a browser check. Start the download again to pass it."
                        .to_string(),
                ),
                Err(e) => Err(e),
            },
        };
        prog_stop.store(true, Ordering::SeqCst);
        let _ = reporter.join();

        active_jobs()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);

        let cur = job.downloaded.load(Ordering::Relaxed) as i64;
        let tot = job.total.load(Ordering::Relaxed) as i64;

        {
            let conn = db.lock().unwrap_or_else(|e| e.into_inner());
            match result {
                Ok(()) => {
                    let _ = conn.execute(
                        "UPDATE downloads
                         SET status = 'completed', downloaded_bytes = ?1, total_bytes = MAX(total_bytes, ?2), error_msg = NULL
                         WHERE id = ?3",
                        params![cur.max(tot), tot, id],
                    );
                }
                Err(ref e) if job.cancel.load(Ordering::SeqCst) => {
                    if job.pause_mode.load(Ordering::SeqCst) {
                        let _ = conn.execute(
                            "UPDATE downloads SET status = 'paused', downloaded_bytes = ?1, total_bytes = MAX(total_bytes, ?2) WHERE id = ?3",
                            params![cur, tot, id],
                        );
                    } else {
                        let _ = e;
                        // Cancelled: the file handles are closed now, so clean up.
                        let part = PathBuf::from(format!("{}.part", final_path.to_string_lossy()));
                        let _ = fs::remove_file(meta_path_for(&part));
                        let _ = fs::remove_file(&part);
                    }
                }
                Err(e) => {
                    let _ = conn.execute(
                        "UPDATE downloads SET status = 'error', downloaded_bytes = ?1, total_bytes = MAX(total_bytes, ?2), error_msg = ?3 WHERE id = ?4",
                        params![cur, tot, e, id],
                    );
                }
            }
        }

        let _ = app.emit("downloads-updated", serde_json::json!({ "id": id }));
    });
}

async fn probe_range_support(url: &str) -> Result<(Option<u64>, bool), String> {
    if let Ok(head) = http_client().head(url).send().await {
        if hosts::content_type_is_html(&head) {
            return Err(
                "This link opens a web page, not a file. The source points at a file host page."
                    .to_string(),
            );
        }
        if head.status().is_success() {
            let len = head
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok());
            let ranges = head
                .headers()
                .get(reqwest::header::ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.eq_ignore_ascii_case("bytes"))
                .unwrap_or(false);
            if len.is_some() && ranges {
                return Ok((len, true));
            }
        }
    }

    // Probe with Range: bytes=0-0
    let probe = http_client()
        .get(url)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .send()
        .await
        .map_err(|e| format!("Could not connect to download server: {e}"))?;

    if hosts::content_type_is_html(&probe) {
        return Err(
            "This link opens a web page, not a file. The source points at a file host page."
                .to_string(),
        );
    }

    if probe.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        if let Some(cr) = probe
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
        {
            if let Some(total_str) = cr.split('/').nth(1) {
                if let Ok(total) = total_str.trim().parse::<u64>() {
                    return Ok((Some(total), true));
                }
            }
        }
    }

    let len = probe
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok());
    Ok((len, false))
}

fn meta_path_for(part_path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.meta", part_path.to_string_lossy()))
}

fn read_completed_ranges(meta_path: &Path) -> Vec<(u64, u64)> {
    let Ok(text) = fs::read_to_string(meta_path) else {
        return Vec::new();
    };
    text.lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let start = parts.next()?.parse::<u64>().ok()?;
            let end = parts.next()?.parse::<u64>().ok()?;
            (end >= start).then_some((start, end))
        })
        .collect()
}

async fn run_download_transfer(
    url: &str,
    final_path: &Path,
    job: &Arc<ActiveJob>,
    is_resume: bool,
) -> Result<(), String> {
    let part_path = PathBuf::from(format!("{}.part", final_path.to_string_lossy()));
    // Browser-initiated downloads write directly to `final_path` without a `.part` suffix.
    // Migrate that sequential prefix to `.part` + `.meta` on resume so we keep existing bytes.
    if is_resume && !part_path.exists() && final_path.exists() {
        let existing_len = fs::metadata(final_path).map(|m| m.len()).unwrap_or(0);
        if fs::rename(final_path, &part_path).is_ok() && existing_len > 0 {
            let _ = fs::write(meta_path_for(&part_path), format!("0 {}\n", existing_len - 1));
        }
    }
    let (total_opt, supports_ranges) = probe_range_support(url).await?;

    if let Some(total) = total_opt {
        job.total.store(total, Ordering::Relaxed);
        if supports_ranges && total > 4 * 1024 * 1024 {
            download_parallel_ranges(url, &part_path, total, job, is_resume).await?;
            if job.cancel.load(Ordering::SeqCst) {
                return Err("Cancelled".into());
            }
            finalize_file(&part_path, final_path)?;
            return Ok(());
        }
    }

    // Fallback: single-stream high-buffer download
    download_single_stream(url, &part_path, job, is_resume).await?;
    if job.cancel.load(Ordering::SeqCst) {
        return Err("Cancelled".into());
    }
    finalize_file(&part_path, final_path)?;
    Ok(())
}

fn finalize_file(part_path: &Path, final_path: &Path) -> Result<(), String> {
    if final_path.exists() {
        let _ = fs::remove_file(final_path);
    }
    fs::rename(part_path, final_path).map_err(|e| format!("Failed to finalize file: {e}"))?;
    let _ = fs::remove_file(meta_path_for(part_path));
    Ok(())
}

async fn download_parallel_ranges(
    url: &str,
    part_path: &Path,
    total: u64,
    job: &Arc<ActiveJob>,
    is_resume: bool,
) -> Result<(), String> {
    let meta_path = meta_path_for(part_path);

    let chunk_size = (total / (PARALLEL_CONNECTIONS as u64 * 4))
        .clamp(2 * 1024 * 1024, CHUNK_SIZE);

    let mut ranges = Vec::new();
    let mut offset = 0u64;
    while offset < total {
        let end = (offset + chunk_size - 1).min(total - 1);
        ranges.push((offset, end));
        offset = end + 1;
    }

    let completed = if is_resume {
        read_completed_ranges(&meta_path)
    } else {
        Vec::new()
    };

    let file = if is_resume && part_path.exists() {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(part_path)
            .map_err(|e| format!("Cannot open part file: {e}"))?;
        file.set_len(total)
            .map_err(|e| format!("Insufficient disk space: {e}"))?;
        file
    } else {
        let _ = fs::remove_file(&meta_path);
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(true)
            .open(part_path)
            .map_err(|e| format!("Cannot create part file: {e}"))?;
        file.set_len(total)
            .map_err(|e| format!("Insufficient disk space or cannot preallocate: {e}"))?;
        file
    };

    if is_resume {
        let mut remaining = Vec::with_capacity(ranges.len());
        for (mut s, e) in ranges {
            let mut covered = false;
            for &(cs, ce) in &completed {
                if cs <= s && ce >= e {
                    covered = true;
                    break;
                }
                if cs <= s && ce >= s && ce < e {
                    s = ce + 1;
                }
            }
            if !covered && s <= e {
                remaining.push((s, e));
            }
        }
        let remaining_bytes: u64 = remaining.iter().map(|(s, e)| e - s + 1).sum();
        let done = total.saturating_sub(remaining_bytes);
        job.downloaded.store(done, Ordering::Relaxed);
        ranges = remaining;
    } else {
        job.downloaded.store(0, Ordering::Relaxed);
    }

    // One line per finished byte range, so a pause can pick up where it stopped.
    let meta_writer: Arc<Mutex<Option<File>>> = Arc::new(Mutex::new(
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&meta_path)
            .ok(),
    ));

    let queue = Arc::new(Mutex::new(ranges.into_iter()));
    let file_arc = Arc::new(file);
    let err_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let worker_count = PARALLEL_CONNECTIONS;
    let mut handles = Vec::with_capacity(worker_count);

    for _ in 0..worker_count {
        let q = queue.clone();
        let f = file_arc.clone();
        let u = url.to_string();
        let j = job.clone();
        let err_s = err_slot.clone();
        let meta = meta_writer.clone();

        handles.push(tauri::async_runtime::spawn(async move {
            loop {
                if j.cancel.load(Ordering::Relaxed) {
                    break;
                }
                let next_range = {
                    let mut guard = q.lock().unwrap_or_else(|e| e.into_inner());
                    guard.next()
                };
                let Some((start, end)) = next_range else {
                    break;
                };

                if let Err(e) = download_one_range(&u, &f, start, end, &j).await {
                    let mut guard = err_s.lock().unwrap_or_else(|e| e.into_inner());
                    if guard.is_none() {
                        *guard = Some(e);
                    }
                    j.cancel.store(true, Ordering::SeqCst);
                    break;
                }

                if let Some(w) = meta.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                    let _ = writeln!(w, "{start} {end}");
                    let _ = w.flush();
                }
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    if let Some(e) = err_slot.lock().unwrap_or_else(|e| e.into_inner()).take() {
        return Err(e);
    }
    Ok(())
}

async fn download_one_range(
    url: &str,
    file: &File,
    start: u64,
    end: u64,
    job: &Arc<ActiveJob>,
) -> Result<(), String> {
    let mut res = http_client()
        .get(url)
        .header(reqwest::header::RANGE, format!("bytes={start}-{end}"))
        .send()
        .await
        .map_err(|e| format!("Chunk request failed: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("Server returned HTTP {} for byte range", res.status().as_u16()));
    }

    let mut pos = start;
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| format!("Stream read error: {e}"))?
    {
        if job.cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        write_at_offset(file, &chunk, pos)?;
        pos += chunk.len() as u64;
        job.downloaded.fetch_add(chunk.len() as u64, Ordering::Relaxed);
    }

    let cancelled = job.cancel.load(Ordering::Relaxed);
    if !cancelled && pos != end + 1 {
        return Err(format!(
            "Server sent {} bytes for range {start}-{end}",
            pos.saturating_sub(start)
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn write_at_offset(file: &File, mut data: &[u8], mut offset: u64) -> Result<(), String> {
    use std::os::windows::fs::FileExt;
    while !data.is_empty() {
        let written = file
            .seek_write(data, offset)
            .map_err(|e| format!("Disk write error: {e}"))?;
        if written == 0 {
            return Err("Disk write returned 0 bytes".into());
        }
        data = &data[written..];
        offset += written as u64;
    }
    Ok(())
}

#[cfg(not(windows))]
fn write_at_offset(file: &File, data: &[u8], offset: u64) -> Result<(), String> {
    use std::os::unix::fs::FileExt;
    file.write_all_at(data, offset)
        .map_err(|e| format!("Disk write error: {e}"))
}

async fn download_single_stream(
    url: &str,
    part_path: &Path,
    job: &Arc<ActiveJob>,
    is_resume: bool,
) -> Result<(), String> {
    let existing = if is_resume {
        fs::metadata(part_path).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };

    let mut request = http_client().get(url);
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }

    let mut res = request
        .send()
        .await
        .map_err(|e| format!("Download request failed: {e}"))?;

    let status = res.status();
    let resuming = existing > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT;

    if resuming {
        job.downloaded.store(existing, Ordering::Relaxed);
        if let Some(len) = res.content_length() {
            job.total.store(existing + len, Ordering::Relaxed);
        }
    } else {
        if !status.is_success() {
            return Err(format!("Server returned HTTP {}", status.as_u16()));
        }
        job.downloaded.store(0, Ordering::Relaxed);
        if let Some(len) = res.content_length() {
            job.total.store(len, Ordering::Relaxed);
        }
    }

    let file = if resuming {
        OpenOptions::new()
            .append(true)
            .open(part_path)
            .map_err(|e| format!("Cannot open part file: {e}"))?
    } else {
        File::create(part_path).map_err(|e| format!("Cannot create file: {e}"))?
    };
    let mut writer = BufWriter::with_capacity(256 * 1024, file);

    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| format!("Stream read error: {e}"))?
    {
        if job.cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        writer
            .write_all(&chunk)
            .map_err(|e| format!("Disk write error: {e}"))?;
        job.downloaded.fetch_add(chunk.len() as u64, Ordering::Relaxed);
    }
    writer.flush().map_err(|e| format!("Flush failed: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_real_file_name() {
        assert_eq!(
            filename_from_disposition("attachment; filename*=UTF-8''My%20Game.rar").as_deref(),
            Some("My Game.rar")
        );
        assert_eq!(
            filename_from_disposition("attachment; filename=\"Setup v1.2.zip\"").as_deref(),
            Some("Setup v1.2.zip")
        );
        let no_ext = reqwest::Url::parse("https://host/d/abc123").unwrap();
        assert_eq!(name_from_path(&no_ext), None);
        let with_ext = reqwest::Url::parse("https://host/files/Game%20Name.7z?token=1").unwrap();
        assert_eq!(name_from_path(&with_ext).as_deref(), Some("Game Name.7z"));
        assert_eq!(
            ext_from_content_type("application/zip; charset=binary"),
            Some("zip")
        );
        assert_eq!(ext_from_content_type("application/octet-stream"), None);
    }

    #[test]
    fn normalizes_titles_for_matching() {
        assert_eq!(
            normalize_title("Elden Ring: Shadow of the Erdtree (v1.12) [Repack]"),
            "elden ring shadow of the erdtree"
        );
        assert_eq!(normalize_title("ELDEN RING™"), "elden ring");
    }

    #[test]
    fn parses_hydra_source_json() {
        let raw = r#"{
            "name": "Example Source",
            "downloads": [
                {
                    "title": "Hollow Knight (v1.5)",
                    "uris": ["https://example.com/hk.zip"],
                    "fileSize": "1.2 GB",
                    "uploadDate": "2024-01-01T00:00:00Z"
                }
            ]
        }"#;
        let parsed: RawSource = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.name, "Example Source");
        assert_eq!(parsed.downloads.len(), 1);
        assert_eq!(parsed.downloads[0].file_size.as_deref(), Some("1.2 GB"));
    }
}
