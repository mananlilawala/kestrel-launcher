//! SteamGridDB portrait art, used only when Steam has no 600x900 library art.
//! Requests run in Rust so the API key stays out of the webview and CORS from
//! the Tauri origin never comes into play.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Deserialize;

const API: &str = "https://www.steamgriddb.com/api/v2";

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Kestrel/0.1.0")
            .timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build http client")
    })
}

/// Resolved covers (and misses) for the life of the process, keyed by Steam App ID
/// or by lowercased title for games that were added by hand.
fn cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Deserialize)]
struct Envelope<T> {
    data: Option<T>,
}

#[derive(Deserialize)]
struct SgdbGame {
    id: i64,
}

#[derive(Deserialize)]
struct SgdbGrid {
    url: String,
}

fn encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

async fn get<T: for<'de> Deserialize<'de>>(key: &str, url: &str) -> Result<T, String> {
    let response = client()
        .get(url)
        .header("Authorization", format!("Bearer {key}"))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|error| format!("SteamGridDB is unreachable: {error}"))?;

    let status = response.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("SteamGridDB rejected the API key in Settings.".into());
    }
    if status.as_u16() == 404 {
        return Err("SteamGridDB has no match for that game.".into());
    }
    if !status.is_success() {
        return Err(format!("SteamGridDB returned HTTP {}.", status.as_u16()));
    }

    response
        .json::<T>()
        .await
        .map_err(|error| format!("Unexpected SteamGridDB response: {error}"))
}

async fn id_for_steam_app(key: &str, appid: i64) -> Option<i64> {
    let url = format!("{API}/games/steam/{appid}");
    get::<Envelope<SgdbGame>>(key, &url)
        .await
        .ok()?
        .data
        .map(|game| game.id)
}

async fn id_for_title(key: &str, title: &str) -> Option<i64> {
    let url = format!("{API}/search/autocomplete/{}", encode(title.trim()));
    let found = get::<Envelope<Vec<SgdbGame>>>(key, &url).await.ok()?;
    found.data.and_then(|games| games.first().map(|game| game.id))
}

async fn portrait_for_game(key: &str, game_id: i64) -> Option<String> {
    let url = format!(
        "{API}/grids/game/{game_id}?dimensions=600x900,660x930,342x482&types=static\
         &mimes=image/png,image/jpeg,image/webp&nsfw=false&humor=false"
    );
    let grids = get::<Envelope<Vec<SgdbGrid>>>(key, &url).await.ok()?;
    grids
        .data
        .and_then(|grids| grids.into_iter().next().map(|grid| grid.url))
}

/// A portrait cover URL for this game, or `None` when SteamGridDB has nothing.
pub async fn portrait(key: &str, appid: Option<i64>, title: &str) -> Result<Option<String>, String> {
    let cache_key = match appid {
        Some(id) => format!("steam:{id}"),
        None => format!("title:{}", title.trim().to_lowercase()),
    };

    let cached = cache()
        .lock()
        .ok()
        .and_then(|map| map.get(&cache_key).cloned());
    if let Some(hit) = cached {
        return Ok(hit);
    }

    let mut game_id = None;
    if let Some(appid) = appid {
        game_id = id_for_steam_app(key, appid).await;
    }
    if game_id.is_none() && !title.trim().is_empty() {
        game_id = id_for_title(key, title).await;
    }

    let art = match game_id {
        Some(id) => portrait_for_game(key, id).await,
        None => None,
    };

    if let Ok(mut map) = cache().lock() {
        map.insert(cache_key, art.clone());
    }

    Ok(art)
}
