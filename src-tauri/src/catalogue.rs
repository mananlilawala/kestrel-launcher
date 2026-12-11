//! Public Steam game catalogue & metadata (no API key, no store pricing).
//! Powers Hydra-style Home, Discover (paginated 50-game catalogue), and Game Details.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .timeout(Duration::from_secs(20))
            .build()
            .expect("failed to build http client")
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogueGame {
    pub appid: i64,
    pub title: String,
    pub header_image: String,
    pub hero_image: String,
    pub fallback_image: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CataloguePage {
    pub items: Vec<CatalogueGame>,
    pub has_more: bool,
    pub next_start: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeCatalogue {
    pub featured: Vec<CatalogueGame>,
    pub hot: Vec<CatalogueGame>,
    pub top_rated: Vec<CatalogueGame>,
    pub new_releases: Vec<CatalogueGame>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogueTrailer {
    pub name: String,
    pub thumbnail: String,
    pub video_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcRequirements {
    pub minimum: String,
    pub recommended: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogueGameDetails {
    pub appid: i64,
    pub title: String,
    pub short_description: String,
    pub about_html: String,
    pub header_image: String,
    pub hero_image: String,
    pub background_image: Option<String>,
    pub developers: Vec<String>,
    pub publishers: Vec<String>,
    pub genres: Vec<String>,
    pub release_date: String,
    pub screenshots: Vec<String>,
    pub trailers: Vec<CatalogueTrailer>,
    pub pc_requirements: PcRequirements,
    pub controller_support: Option<String>,
}

/// Steam sends the system requirements as HTML lists. Show them as clean text.
fn html_to_text(raw: &str) -> String {
    let mut text = String::with_capacity(raw.len());
    let mut tag = String::new();
    let mut in_tag = false;

    for ch in raw.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let name = tag
                    .trim()
                    .trim_start_matches('/')
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_lowercase();
                if matches!(name.as_str(), "br" | "li" | "p" | "div" | "tr") {
                    text.push('\n');
                }
                tag.clear();
            } else {
                tag.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
        } else {
            text.push(ch);
        }
    }

    let decoded = text
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">");

    let mut out = String::new();
    for line in decoded.lines() {
        let clean = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&clean);
    }
    out
}

fn steam_header(appid: i64) -> String {
    format!("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg")
}

fn steam_hero(appid: i64) -> String {
    format!("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/library_hero.jpg")
}

fn build_asset_url(format_str: &str, filename: &str) -> Option<String> {
    let f = filename.trim();
    if f.is_empty() || format_str.trim().is_empty() {
        return None;
    }
    let path = format_str.replace("${FILENAME}", f);
    Some(format!(
        "https://shared.akamai.steamstatic.com/store_item_assets/{path}"
    ))
}

#[derive(Debug, Clone)]
struct StoreItemAssets {
    item_type: i64,
    name: Option<String>,
    header_image: Option<String>,
    hero_image: Option<String>,
    poster_image: Option<String>,
}

async fn fetch_store_items_batch(appids: &[i64]) -> HashMap<i64, StoreItemAssets> {
    let mut map = HashMap::new();
    if appids.is_empty() {
        return map;
    }

    let ids: Vec<serde_json::Value> = appids
        .iter()
        .map(|&id| serde_json::json!({ "appid": id }))
        .collect();

    let payload = serde_json::json!({
        "ids": ids,
        "context": { "language": "english", "country_code": "US" },
        "data_request": { "include_assets": true, "include_basic_info": true }
    });

    let Ok(input_json) = serde_json::to_string(&payload) else {
        return map;
    };

    let Ok(res) = client()
        .get("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/")
        .query(&[("input_json", input_json)])
        .send()
        .await
    else {
        return map;
    };

    if !res.status().is_success() {
        return map;
    }

    let Ok(json) = res.json::<serde_json::Value>().await else {
        return map;
    };

    let Some(items) = json
        .pointer("/response/store_items")
        .and_then(|v| v.as_array())
    else {
        return map;
    };

    for item in items {
        let Some(appid) = item.get("appid").and_then(|v| v.as_i64()) else {
            continue;
        };
        let item_type = item.get("item_type").and_then(|v| v.as_i64()).unwrap_or(0);
        let name = item.get("name").and_then(|v| v.as_str()).map(str::to_string);

        let assets = item.get("assets");
        let fmt = assets
            .and_then(|a| a.get("asset_url_format"))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let header_image = assets
            .and_then(|a| a.get("header").or_else(|| a.get("main_capsule")))
            .and_then(|v| v.as_str())
            .and_then(|f| build_asset_url(fmt, f));

        let hero_image = assets
            .and_then(|a| a.get("library_hero").or_else(|| a.get("page_background")))
            .and_then(|v| v.as_str())
            .and_then(|f| build_asset_url(fmt, f));

        // Steam moved portrait art behind hashed asset paths; the old flat
        // library_600x900.jpg URL 404s for most modern releases.
        let poster_image = assets
            .and_then(|a| {
                a.get("library_capsule_2x")
                    .or_else(|| a.get("library_capsule"))
                    .or_else(|| a.get("library_600x900"))
            })
            .and_then(|v| v.as_str())
            .and_then(|f| build_asset_url(fmt, f));

        map.insert(
            appid,
            StoreItemAssets {
                item_type,
                name,
                header_image,
                hero_image,
                poster_image,
            },
        );
    }

    map
}

fn is_likely_non_game(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    lower.contains("soundtrack")
        || lower.ends_with(" dlc")
        || lower.contains(" - dlc")
        || lower.contains("season pass")
        || lower.contains("artbook")
}

fn extract_appid_from_logo_url(url: &str) -> Option<i64> {
    let idx = url.find("/apps/")?;
    let rest = &url[idx + "/apps/".len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<i64>().ok().filter(|&id| id > 0)
}

async fn fetch_search_results(
    query: &str,
    tag: Option<&str>,
    filter: Option<&str>,
    sort_by: Option<&str>,
    start: i64,
    count: i64,
) -> Result<CataloguePage, String> {
    let start = start.max(0);
    let count = count.clamp(12, 50);

    let mut params: Vec<(&str, String)> = vec![
        ("term", query.trim().to_string()),
        ("start", start.to_string()),
        ("count", count.to_string()),
        ("category1", "998".to_string()),
        ("json", "1".to_string()),
    ];

    if let Some(t) = tag.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("tags", t.to_string()));
    }
    if let Some(f) = filter.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("filter", f.to_string()));
    }
    if let Some(s) = sort_by.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("sort_by", s.to_string()));
    }

    let res = client()
        .get("https://store.steampowered.com/search/results/")
        .query(&params)
        .send()
        .await
        .map_err(|e| format!("Could not reach game catalogue: {e}"))?;

    if !res.status().is_success() {
        return Err(format!(
            "Catalogue returned HTTP {}",
            res.status().as_u16()
        ));
    }

    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|_| "Unexpected response from game catalogue.".to_string())?;

    let raw_items = json
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let raw_len = raw_items.len() as i64;
    let mut seen = HashSet::new();
    let mut candidates: Vec<(i64, String, String)> = Vec::new();

    for item in raw_items {
        let Some(title) = item.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(logo) = item.get("logo").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(appid) = extract_appid_from_logo_url(logo) else {
            continue;
        };
        if !seen.insert(appid) || is_likely_non_game(title) {
            continue;
        }
        candidates.push((appid, title.to_string(), logo.to_string()));
    }

    let appids: Vec<i64> = candidates.iter().map(|(id, _, _)| *id).collect();
    let store_map = fetch_store_items_batch(&appids).await;

    let mut items = Vec::with_capacity(candidates.len());
    for (appid, title, logo) in candidates {
        if let Some(info) = store_map.get(&appid) {
            // Keep only full games (item_type == 0); exclude DLCs, bundles, soundtracks, etc.
            if info.item_type != 0 {
                continue;
            }
            let header_image = info
                .header_image
                .clone()
                .unwrap_or_else(|| steam_header(appid));
            let hero_image = info
                .hero_image
                .clone()
                .unwrap_or_else(|| steam_hero(appid));
            items.push(CatalogueGame {
                appid,
                title: info.name.clone().unwrap_or(title),
                header_image,
                hero_image,
                fallback_image: logo,
            });
        } else {
            items.push(CatalogueGame {
                appid,
                title,
                header_image: steam_header(appid),
                hero_image: steam_hero(appid),
                fallback_image: logo,
            });
        }
    }

    Ok(CataloguePage {
        items,
        has_more: raw_len >= count,
        next_start: start + raw_len,
    })
}

async fn fetch_trending_games(limit: usize) -> Result<Vec<CatalogueGame>, String> {
    let res = client()
        .get("https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/")
        .send()
        .await
        .map_err(|e| format!("Steam Charts failed: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("Steam Charts HTTP {}", res.status().as_u16()));
    }

    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|_| "Unexpected Steam Charts JSON".to_string())?;

    let ranks = json
        .pointer("/response/ranks")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut seen = HashSet::new();
    let appids: Vec<i64> = ranks
        .iter()
        .filter_map(|r| r.get("appid").and_then(|v| v.as_i64()))
        .filter(|id| seen.insert(*id))
        .take(40)
        .collect();

    if appids.is_empty() {
        return Ok(Vec::new());
    }

    let store_map = fetch_store_items_batch(&appids).await;
    let mut items = Vec::new();
    for appid in appids {
        let Some(info) = store_map.get(&appid) else {
            continue;
        };
        if info.item_type != 0 {
            continue;
        }
        let Some(title) = info.name.clone().filter(|s| !s.is_empty() && !is_likely_non_game(s)) else {
            continue;
        };
        items.push(CatalogueGame {
            appid,
            title,
            header_image: info.header_image.clone().unwrap_or_else(|| steam_header(appid)),
            hero_image: info.hero_image.clone().unwrap_or_else(|| steam_hero(appid)),
            fallback_image: steam_header(appid),
        });
        if items.len() >= limit {
            break;
        }
    }
    Ok(items)
}

async fn fetch_new_releases(limit: usize) -> Result<Vec<CatalogueGame>, String> {
    let res = client()
        .get("https://store.steampowered.com/api/featuredcategories/")
        .send()
        .await
        .map_err(|e| format!("Featured categories failed: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("Featured categories HTTP {}", res.status().as_u16()));
    }

    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|_| "Unexpected featuredcategories JSON".to_string())?;

    let raw = json
        .pointer("/new_releases/items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut seen = HashSet::new();
    let mut candidates: Vec<(i64, String, Option<String>)> = Vec::new();
    for item in raw {
        let Some(appid) = item.get("id").and_then(|v| v.as_i64()) else {
            continue;
        };
        let title = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        if !seen.insert(appid) || title.is_empty() || is_likely_non_game(&title) {
            continue;
        }
        let header = item
            .get("header_image")
            .or_else(|| item.get("large_capsule_image"))
            .and_then(|v| v.as_str())
            .map(str::to_string);
        candidates.push((appid, title, header));
    }

    let appids: Vec<i64> = candidates.iter().map(|(id, _, _)| *id).collect();
    let store_map = fetch_store_items_batch(&appids).await;

    let mut items = Vec::new();
    for (appid, title, fallback) in candidates {
        if let Some(info) = store_map.get(&appid) {
            if info.item_type != 0 {
                continue;
            }
            items.push(CatalogueGame {
                appid,
                title: info.name.clone().unwrap_or(title),
                header_image: info.header_image.clone().unwrap_or_else(|| steam_header(appid)),
                hero_image: info.hero_image.clone().unwrap_or_else(|| steam_hero(appid)),
                fallback_image: fallback.unwrap_or_else(|| steam_header(appid)),
            });
        } else {
            items.push(CatalogueGame {
                appid,
                title,
                header_image: steam_header(appid),
                hero_image: steam_hero(appid),
                fallback_image: fallback.unwrap_or_else(|| steam_header(appid)),
            });
        }
        if items.len() >= limit {
            break;
        }
    }
    Ok(items)
}

pub async fn fetch_home_catalogue() -> Result<HomeCatalogue, String> {
    let hot_task = tauri::async_runtime::spawn(async {
        match fetch_trending_games(24).await {
            Ok(list) if !list.is_empty() => Ok(list),
            _ => fetch_search_results("", None, Some("topsellers"), None, 0, 24)
                .await
                .map(|p| p.items),
        }
    });
    let rated_task = tauri::async_runtime::spawn(async {
        fetch_search_results("", None, None, Some("Reviews_DESC"), 0, 24).await
    });
    let new_task = tauri::async_runtime::spawn(async {
        match fetch_new_releases(24).await {
            Ok(list) if !list.is_empty() => Ok(list),
            _ => fetch_search_results("", None, None, Some("Released_DESC"), 0, 24)
                .await
                .map(|p| p.items),
        }
    });

    let hot = hot_task
        .await
        .map_err(|e| format!("Catalogue task failed: {e}"))??;
    let top_rated = rated_task
        .await
        .ok()
        .and_then(|r| r.ok())
        .map(|p| p.items)
        .unwrap_or_default();
    let new_releases = new_task
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    let featured = hot.iter().take(5).cloned().collect();

    Ok(HomeCatalogue {
        featured,
        hot,
        top_rated,
        new_releases,
    })
}

/// Portrait (600x900) library art for each App ID, straight from Steam's
/// current asset URLs. Unknown or delisted IDs are simply absent from the map.
pub async fn fetch_posters(appids: &[i64]) -> HashMap<i64, String> {
    let mut posters = HashMap::new();
    let unique: Vec<i64> = {
        let mut seen = std::collections::HashSet::new();
        appids.iter().copied().filter(|id| seen.insert(*id)).collect()
    };

    for chunk in unique.chunks(50) {
        let batch = fetch_store_items_batch(chunk).await;
        for (appid, info) in batch {
            if let Some(poster) = info.poster_image {
                posters.insert(appid, poster);
            }
        }
    }

    posters
}

pub async fn search_catalogue(
    query: &str,
    tag: Option<&str>,
    start: i64,
    count: i64,
) -> Result<CataloguePage, String> {
    let filter = if query.trim().is_empty() && tag.is_none() {
        Some("topsellers")
    } else {
        None
    };
    fetch_search_results(query, tag, filter, None, start, count).await
}

pub async fn fetch_game_details(appid: i64) -> Result<CatalogueGameDetails, String> {
    let res = client()
        .get("https://store.steampowered.com/api/appdetails")
        .query(&[("appids", appid.to_string()), ("l", "english".to_string())])
        .send()
        .await
        .map_err(|e| format!("Could not reach game metadata: {e}"))?;

    if !res.status().is_success() {
        return Err(format!(
            "Game metadata returned HTTP {}",
            res.status().as_u16()
        ));
    }

    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|_| "Unexpected response from game metadata.".to_string())?;

    let key = appid.to_string();
    let entry = json
        .get(&key)
        .ok_or_else(|| "No metadata found for this App ID.".to_string())?;

    if entry.get("success").and_then(|v| v.as_bool()) != Some(true) {
        return Err("Could not find details for this App ID.".to_string());
    }

    let data = entry
        .get("data")
        .ok_or_else(|| "Missing game details payload.".to_string())?;

    let title = data
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    let short_description = data
        .get("short_description")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let about_html = data
        .get("about_the_game")
        .or_else(|| data.get("detailed_description"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let batch_assets = fetch_store_items_batch(&[appid]).await;
    let hero_image = batch_assets
        .get(&appid)
        .and_then(|a| a.hero_image.clone())
        .unwrap_or_else(|| steam_hero(appid));
    let header_image = data
        .get("header_image")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| batch_assets.get(&appid).and_then(|a| a.header_image.clone()))
        .unwrap_or_else(|| steam_header(appid));
    let background_image = data
        .get("background_raw")
        .or_else(|| data.get("background"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let developers = data
        .get("developers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    let publishers = data
        .get("publishers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    let genres = data
        .get("genres")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.get("description").and_then(|d| d.as_str()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    let release_date = data
        .pointer("/release_date/date")
        .and_then(|v| v.as_str())
        .unwrap_or("TBA")
        .to_string();

    let screenshots = data
        .get("screenshots")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .take(10)
                .filter_map(|s| {
                    s.get("path_full")
                        .or_else(|| s.get("path_thumbnail"))
                        .and_then(|p| p.as_str())
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();

    let pc_requirements = PcRequirements {
        minimum: data
            .pointer("/pc_requirements/minimum")
            .and_then(|v| v.as_str())
            .map(html_to_text)
            .unwrap_or_default(),
        recommended: data
            .pointer("/pc_requirements/recommended")
            .and_then(|v| v.as_str())
            .map(html_to_text)
            .unwrap_or_default(),
    };

    let controller_support = data
        .get("controller_support")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let trailers = data
        .get("movies")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .take(3)
                .filter_map(|m| {
                    let name = m.get("name").and_then(|v| v.as_str()).unwrap_or("Trailer").to_string();
                    let thumbnail = m.get("thumbnail").and_then(|v| v.as_str()).unwrap_or_default().to_string();
                    let video_url = m
                        .pointer("/mp4/max")
                        .or_else(|| m.pointer("/mp4/480"))
                        .or_else(|| m.pointer("/webm/max"))
                        .or_else(|| m.pointer("/webm/480"))
                        .or_else(|| m.get("hls_h264"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())?
                        .to_string();
                    Some(CatalogueTrailer {
                        name,
                        thumbnail,
                        video_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(CatalogueGameDetails {
        appid,
        title,
        short_description,
        about_html,
        header_image,
        hero_image,
        background_image,
        developers,
        publishers,
        genres,
        release_date,
        screenshots,
        trailers,
        pc_requirements,
        controller_support,
    })
}
