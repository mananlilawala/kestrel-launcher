//! HowLongToBeat times (main story / main + sides / completionist).
//! HLTB has no public API: this uses the token-gated search endpoint that the
//! site's own front end calls. It can break when they rename the endpoint, so
//! every failure is silent for the UI.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const BASE: &str = "https://howlongtobeat.com";
const SEARCH_PATH: &str = "/api/search/site";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HltbTimes {
    pub name: String,
    pub main: Option<f64>,
    pub main_plus: Option<f64>,
    pub completionist: Option<f64>,
    pub all_styles: Option<f64>,
}

struct Token {
    value: String,
    honeypot: Option<(String, String)>,
    at: Instant,
}

fn tokens() -> &'static Mutex<Option<Token>> {
    static TOKENS: OnceLock<Mutex<Option<Token>>> = OnceLock::new();
    TOKENS.get_or_init(|| Mutex::new(None))
}

fn cache() -> &'static Mutex<HashMap<String, HltbTimes>> {
    static CACHE: OnceLock<Mutex<HashMap<String, HltbTimes>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        )
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap_or_default()
}

async fn get_token(renew: bool) -> Result<Token, String> {
    {
        let guard = tokens().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.as_ref() {
            if !renew && existing.at.elapsed() < Duration::from_secs(600) {
                return Ok(Token {
                    value: existing.value.clone(),
                    honeypot: existing.honeypot.clone(),
                    at: existing.at,
                });
            }
        }
    }

    let stamp = chrono::Utc::now().timestamp_millis();
    let res = client()
        .get(format!("{BASE}{SEARCH_PATH}/init?t={stamp}"))
        .header("Referer", BASE)
        .send()
        .await
        .map_err(|e| format!("HowLongToBeat: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("HowLongToBeat HTTP {}", res.status().as_u16()));
    }

    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|_| "HowLongToBeat: bad token response".to_string())?;

    let value = json
        .get("token")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "HowLongToBeat: no token".to_string())?
        .to_string();

    let hp_key = json
        .get("hpKey")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let hp_val = json
        .get("hpVal")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let honeypot = match (hp_key, hp_val) {
        (Some(k), Some(v)) if !k.is_empty() => Some((k, v)),
        _ => None,
    };

    let token = Token {
        value,
        honeypot,
        at: Instant::now(),
    };

    let mut guard = tokens().lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(Token {
        value: token.value.clone(),
        honeypot: token.honeypot.clone(),
        at: token.at,
    });

    Ok(token)
}

fn search_body(terms: &[&str]) -> serde_json::Value {
    serde_json::json!({
        "searchType": "games",
        "searchTerms": terms,
        "searchPage": 1,
        "size": 12,
        "searchOptions": {
            "games": {
                "userId": 0,
                "platform": "",
                "sortCategory": "popular",
                "rangeCategory": "main",
                "rangeTime": { "min": null, "max": null },
                "gameplay": { "perspective": "", "flow": "", "genre": "", "difficulty": "" },
                "rangeYear": { "min": "", "max": "" },
                "modifier": ""
            },
            "users": { "sortCategory": "postcount" },
            "lists": { "sortCategory": "follows" },
            "filter": "",
            "sort": 0,
            "randomizer": 0
        },
        "useCache": true
    })
}

fn normalize(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn hours(entry: &serde_json::Value, key: &str) -> Option<f64> {
    let seconds = entry.get(key).and_then(|v| v.as_f64()).unwrap_or(0.0);
    if seconds > 60.0 {
        Some(((seconds / 3600.0) * 10.0).round() / 10.0)
    } else {
        None
    }
}

async fn search_once(title: &str, renew: bool) -> Result<Option<HltbTimes>, String> {
    let token = get_token(renew).await?;
    let terms: Vec<&str> = title.split_whitespace().collect();
    if terms.is_empty() {
        return Ok(None);
    }

    let mut request = client()
        .post(format!("{BASE}{SEARCH_PATH}"))
        .header("Referer", format!("{BASE}/"))
        .header("Origin", BASE)
        .header("x-auth-token", token.value.clone())
        .json(&search_body(&terms));

    if let Some((key, value)) = token.honeypot.as_ref() {
        request = request.header("x-hp-key", key.clone()).header("x-hp-val", value.clone());
    }

    let res = request
        .send()
        .await
        .map_err(|e| format!("HowLongToBeat: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("HowLongToBeat HTTP {}", res.status().as_u16()));
    }

    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|_| "HowLongToBeat: bad search response".to_string())?;

    let Some(items) = json.get("data").and_then(|v| v.as_array()) else {
        return Ok(None);
    };

    let wanted = normalize(title);
    let mut best: Option<(i32, &serde_json::Value)> = None;
    for item in items {
        let name = item.get("game_name").and_then(|v| v.as_str()).unwrap_or("");
        let candidate = normalize(name);
        if candidate.is_empty() {
            continue;
        }
        let mut score = if candidate == wanted {
            100
        } else if candidate.contains(&wanted) || wanted.contains(&candidate) {
            55
        } else {
            0
        };
        if score == 0 {
            continue;
        }
        if item.get("game_type").and_then(|v| v.as_str()) == Some("game") {
            score += 15;
        }
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, item));
        }
    }

    let Some((_, entry)) = best else {
        return Ok(None);
    };

    Ok(Some(HltbTimes {
        name: entry
            .get("game_name")
            .and_then(|v| v.as_str())
            .unwrap_or(title)
            .to_string(),
        main: hours(entry, "comp_main"),
        main_plus: hours(entry, "comp_plus"),
        completionist: hours(entry, "comp_100"),
        all_styles: hours(entry, "comp_all"),
    }))
}

pub async fn fetch_times(title: &str) -> Result<HltbTimes, String> {
    let key = title.trim().to_lowercase();
    if key.is_empty() {
        return Err("No game title".to_string());
    }

    if let Some(hit) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        return Ok(hit);
    }

    let mut last_error = "HowLongToBeat did not answer".to_string();
    for renew in [false, true] {
        match search_once(title, renew).await {
            Ok(Some(times)) => {
                cache()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(key, times.clone());
                return Ok(times);
            }
            Ok(None) => return Err("No HowLongToBeat entry found.".to_string()),
            Err(error) => last_error = error,
        }
    }

    Err(last_error)
}
