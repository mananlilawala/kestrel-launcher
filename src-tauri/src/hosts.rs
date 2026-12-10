//! Turns file-host page links into direct file links.
//!
//! Hydra sources such as SteamRip mostly point at pages (`bzzhr.to/<id>`,
//! `gofile.io/d/<id>`) and not at the archive itself. Downloading the page
//! gives a few KB of HTML, which is useless. This module asks each host for
//! the real file link first.

use std::time::Duration;

use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, REFERER};

/// The host needs a real browser (Cloudflare check or JavaScript) before it
/// will hand out the file link. The caller opens a window and tries again.
pub const NEEDS_BROWSER: &str = "NEEDS_BROWSER";

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(UA)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .build()
            .expect("failed to build host resolver client")
    })
}

pub fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default()
}

fn bare(host: &str) -> &str {
    host.strip_prefix("www.").unwrap_or(host)
}

pub fn is_buzzheavier(host: &str) -> bool {
    matches!(
        bare(host),
        "buzzheavier.com" | "bzzhr.to" | "bzzhr.co" | "fuckingfast.co"
    )
}

/// The last path part of a `host/<id>` link.
fn file_id(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let id = parsed.path_segments()?.next_back()?.trim().to_string();
    if id.is_empty() || id.contains('.') {
        None
    } else {
        Some(id)
    }
}

/// Reads the `hx-get="/<id>/download?t=..."` trigger from a Buzzheavier page.
pub fn find_hx_get(html: &str) -> Option<String> {
    let idx = html.find("hx-get=\"")?;
    let rest = &html[idx + "hx-get=\"".len()..];
    let end = rest.find('"')?;
    let value = rest[..end].trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

fn first_url_in(body: &str) -> Option<String> {
    for marker in ["https://ts.buzzheavier.com/", "https://download.", "https://"] {
        if let Some(idx) = body.find(marker) {
            let rest = &body[idx..];
            let end = rest
                .find(|c: char| c == '"' || c == '\'' || c == '<' || c == '>' || c.is_whitespace())
                .unwrap_or(rest.len());
            let url = &rest[..end];
            if url.len() > marker.len() + 3 {
                return Some(url.to_string());
            }
        }
    }
    None
}

fn absolute(base: &str, path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        return path.to_string();
    }
    let origin = reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.host_str().map(|h| format!("https://{}", h)))
        .unwrap_or_else(|| "https://buzzheavier.com".to_string());
    if path.starts_with('/') {
        format!("{origin}{path}")
    } else {
        format!("{origin}/{path}")
    }
}

pub fn looks_like_html(content_type: &str) -> bool {
    let ct = content_type.to_ascii_lowercase();
    ct.contains("text/html") || ct.contains("application/xhtml")
}

pub fn is_challenge_page(body: &str) -> bool {
    body.contains("Just a moment")
        || body.contains("challenge-platform")
        || body.contains("cf-browser-verification")
        || body.contains("Enable JavaScript and cookies")
}

async fn buzzheavier(url: &str) -> Result<String, String> {
    let id = file_id(url).ok_or_else(|| {
        "Could not read the file id from this link. Pick another mirror.".to_string()
    })?;
    let page = format!("https://buzzheavier.com/{id}");

    let res = client()
        .get(&page)
        .header(ACCEPT, "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header(ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        .send()
        .await
        .map_err(|e| format!("Could not reach buzzheavier.com: {e}"))?;

    if !res.status().is_success() {
        return Err(NEEDS_BROWSER.into());
    }

    let html = res.text().await.unwrap_or_default();
    if is_challenge_page(&html) {
        return Err(NEEDS_BROWSER.into());
    }

    let trigger = match find_hx_get(&html) {
        Some(path) => absolute(&page, &path),
        None => format!("https://buzzheavier.com/{id}/download"),
    };

    let dl = client()
        .get(&trigger)
        .header("hx-request", "true")
        .header("hx-current-url", &page)
        .header("hx-target", "server-links")
        .header("hx-trigger", "dl-btn")
        .header(REFERER, &page)
        .header(ACCEPT, "*/*")
        .send()
        .await
        .map_err(|e| format!("buzzheavier.com did not answer: {e}"))?;

    for name in ["hx-redirect", "location"] {
        if let Some(value) = dl.headers().get(name).and_then(|v| v.to_str().ok()) {
            let link = absolute(&page, value.trim());
            if link.starts_with("http") {
                return Ok(link);
            }
        }
    }

    if dl.status() == reqwest::StatusCode::FORBIDDEN || dl.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE
    {
        return Err(NEEDS_BROWSER.into());
    }

    let body = dl.text().await.unwrap_or_default();
    if is_challenge_page(&body) {
        return Err(NEEDS_BROWSER.into());
    }
    first_url_in(&body).ok_or_else(|| NEEDS_BROWSER.to_string())
}

fn pixeldrain(url: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url).map_err(|e| format!("Bad link: {e}"))?;
    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    match segments.as_slice() {
        ["u", id] => Ok(format!("https://pixeldrain.com/api/file/{id}?download")),
        _ => Ok(url.to_string()),
    }
}

/// Returns a direct file link for `url`.
///
/// `Err(NEEDS_BROWSER)` means the host wants a real browser; the caller opens
/// a window, catches the real link there and calls this again.
pub async fn resolve(url: &str) -> Result<String, String> {
    let url = url.trim();
    if url.starts_with("magnet:") {
        return Ok(url.to_string());
    }

    let host = host_of(url);
    if is_buzzheavier(&host) {
        return buzzheavier(url).await;
    }
    if host.ends_with("pixeldrain.com") {
        return pixeldrain(url);
    }
    if host.ends_with("gofile.io") {
        return Err(NEEDS_BROWSER.into());
    }
    if host.ends_with("1fichier.com") || host.ends_with("megadb.net") || host.ends_with("datanodes.to")
    {
        return Err(format!(
            "{host} needs a login or a wait timer, so Kestrel cannot download it. Pick another mirror."
        ));
    }

    // Anything else is probably a real file link; the downloader still checks.
    Ok(url.to_string())
}

/// Pulls the file link out of a page the user opened in the resolver window.
pub fn link_from_reported(value: &str) -> Option<String> {
    let text = value.trim().trim_matches('"');
    if text.starts_with("http://") || text.starts_with("https://") {
        return Some(text.to_string());
    }
    first_url_in(text)
}

pub fn content_type_is_html(res: &reqwest::Response) -> bool {
    res.headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(looks_like_html)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_hosts() {
        assert!(is_buzzheavier("bzzhr.to"));
        assert!(is_buzzheavier("www.buzzheavier.com"));
        assert!(is_buzzheavier("fuckingfast.co"));
        assert!(!is_buzzheavier("gofile.io"));
        assert_eq!(host_of("https://bzzhr.to/abc"), "bzzhr.to");
    }

    #[test]
    fn reads_buzzheavier_page() {
        let html = r#"<html><head><title>Schedule I-SteamRIP.com.rar</title></head>
            <body><button hx-get="/abc123/download?t=9f8e" hx-target="server-links">Download</button></body></html>"#;
        assert_eq!(find_hx_get(html).as_deref(), Some("/abc123/download?t=9f8e"));
        assert!(is_challenge_page("<title>Just a moment...</title>"));
    }

    #[test]
    fn builds_pixeldrain_links() {
        assert_eq!(
            pixeldrain("https://pixeldrain.com/u/abc123").unwrap(),
            "https://pixeldrain.com/api/file/abc123?download"
        );
    }

    #[test]
    fn reads_file_id() {
        assert_eq!(file_id("https://bzzhr.to/3jdkchzwdjzs").as_deref(), Some("3jdkchzwdjzs"));
        assert_eq!(file_id("https://bzzhr.to/"), None);
    }
}
