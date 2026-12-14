//! Hydra-style achievement system:
//!  1. Fetches public achievement schemas (name, description, hidden, icons) from
//!     Steam Community's public stats page (no Steam Web API key required) and
//!     global rarity from Steam's public GetGlobalAchievementPercentagesForApp.
//!  2. Falls back to / supplements with local `steam_settings/achievements.json`
//!     if present in the game directory.
//!  3. Scans all Hydra-supported local cracker / Steam emulator / Steam cache
//!     save locations on disk and parses unlocked achievements + unlock times.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HydraAchievementDef {
    pub name: String,
    pub title: String,
    pub description: String,
    pub hidden: bool,
    pub icon_url: Option<String>,
    pub icon_gray_url: Option<String>,
    pub global_percent: Option<f64>,
    pub unlocked: bool,
    pub unlock_time: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalUnlockedAchievement {
    pub name: String,
    /// Unix timestamp in seconds.
    pub unlock_time: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrackerSource {
    Codex,
    Rune,
    OnlineFix,
    Goldberg,
    UserStats,
    Rld,
    Skidrow,
    ThreeDm,
    Ali213,
    Flt,
    CreamApi,
    Empress,
    SmartSteamEmu,
    Rle,
    Razor1911,
    UniverseLan,
    Ubisoft,
    Rockstar,
    SteamCache,
}

#[derive(Debug, Clone)]
pub struct AchievementFile {
    pub source: CrackerSource,
    pub path: PathBuf,
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .timeout(Duration::from_secs(25))
            .build()
            .expect("failed to build http client")
    })
}

/// Mirrors Hydra's `steamAchievementIconUrl`.
pub fn steam_achievement_icon_url(appid: i64, icon: &str) -> Option<String> {
    let trimmed = icon.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return Some(trimmed.to_string());
    }
    let file = if trimmed.contains('.') {
        trimmed.to_string()
    } else {
        format!("{trimmed}.jpg")
    };
    Some(format!(
        "https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/{appid}/{file}"
    ))
}

#[derive(Debug, Deserialize)]
struct SteamCommunityAchievementItem {
    api_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    hidden: bool,
    #[serde(default)]
    icon_achieved: String,
    #[serde(default)]
    icon_unachieved: String,
}

/// Extracts the embedded `"achievements":[...]` JSON array from Steam Community's
/// public SSR stats page (`https://steamcommunity.com/stats/{appid}/achievements/`).
pub fn parse_steam_community_schema_html(
    html: &str,
    appid: i64,
) -> Result<Vec<HydraAchievementDef>, String> {
    // Steam Community SSR embeds Next.js/React Flight data with escaped quotes (`\"achievements\":[`).
    // Also handle unescaped JSON just in case.
    let (array_json, unescape) = if let Some(idx) = html.find("\\\"achievements\\\":[") {
        let start = idx + "\\\"achievements\\\":".len();
        let slice = extract_json_array(&html[start..])
            .ok_or_else(|| "Could not locate achievement array in Steam Community page.".to_string())?;
        (slice, true)
    } else if let Some(idx) = html.find("\"achievements\":[") {
        let start = idx + "\"achievements\":".len();
        let slice = extract_json_array(&html[start..])
            .ok_or_else(|| "Could not locate achievement array in Steam Community page.".to_string())?;
        (slice, false)
    } else {
        return Err("Steam Community returned no achievement schema for this App ID.".into());
    };

    let json_text = if unescape {
        unescape_flight_json(array_json)
    } else {
        array_json.to_string()
    };

    let items: Vec<SteamCommunityAchievementItem> = serde_json::from_str(&json_text)
        .map_err(|e| format!("Failed to parse Steam achievement schema: {e}"))?;

    if items.is_empty() {
        return Err("Steam has no achievements listed for this App ID.".into());
    }

    Ok(items
        .into_iter()
        .filter(|item| !item.api_name.trim().is_empty())
        .map(|item| {
            let title = if item.name.trim().is_empty() {
                item.api_name.clone()
            } else {
                item.name
            };
            let icon_url = steam_achievement_icon_url(appid, &item.icon_achieved);
            let icon_gray_url = steam_achievement_icon_url(appid, &item.icon_unachieved)
                .or_else(|| icon_url.clone());

            HydraAchievementDef {
                name: item.api_name,
                title,
                description: item.description,
                hidden: item.hidden,
                icon_url,
                icon_gray_url,
                global_percent: None,
                unlocked: false,
                unlock_time: None,
            }
        })
        .collect())
}

fn extract_json_array(s: &str) -> Option<&str> {
    if !s.starts_with('[') {
        return None;
    }
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;

    for (i, ch) in s.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_string = !in_string;
            continue;
        }
        if in_string {
            continue;
        }
        match ch {
            '[' => depth += 1,
            ']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&s[..=i]);
                }
            }
            _ => {}
        }
    }
    None
}

fn unescape_flight_json(raw: &str) -> String {
    // React Flight payload escapes inner JSON strings inside a JS string literal:
    // `\"` -> `"`, `\\` -> `\`.
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.peek().copied() {
                Some('"') => {
                    chars.next();
                    out.push('"');
                }
                Some('\\') => {
                    chars.next();
                    out.push('\\');
                }
                _ => out.push(c),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Fetches public achievement schema + global rarity from Steam (no API key needed),
/// then merges any local unlocked achievements found on disk.
pub async fn fetch_and_merge(
    appid: i64,
    exe_path: Option<&str>,
    install_dir: Option<&str>,
    include_steam_cache: bool,
) -> Result<Vec<HydraAchievementDef>, String> {
    let mut defs = fetch_public_schema(appid).await;

    // Fallback to local `steam_settings/achievements.json` if Steam Community failed.
    if defs.is_err() {
        if let Some(local_defs) = read_local_steam_settings_schema(appid, exe_path, install_dir) {
            if !local_defs.is_empty() {
                defs = Ok(local_defs);
            }
        }
    }

    let mut achievements = defs?;

    // Global unlock percentages (best-effort, public endpoint).
    let global_map = fetch_global_percentages(appid).await;
    if !global_map.is_empty() {
        for ach in &mut achievements {
            if let Some(pct) = global_map.get(&ach.name.to_uppercase()) {
                ach.global_percent = Some(*pct);
            }
        }
    }

    // Local unlocked achievements from all Hydra-supported crackers/emulators/Steam cache.
    let local_unlocks = scan_local_unlocks(appid, exe_path, install_dir, include_steam_cache);
    if !local_unlocks.is_empty() {
        let mut by_name: HashMap<String, Option<i64>> = HashMap::new();
        for u in local_unlocks {
            by_name
                .entry(u.name.to_uppercase())
                .and_modify(|existing| {
                    if existing.is_none() {
                        *existing = u.unlock_time;
                    }
                })
                .or_insert(u.unlock_time);
        }

        for ach in &mut achievements {
            if let Some(unlock_time) = by_name.get(&ach.name.to_uppercase()) {
                ach.unlocked = true;
                ach.unlock_time = *unlock_time;
            }
        }
    }

    Ok(achievements)
}

async fn fetch_public_schema(appid: i64) -> Result<Vec<HydraAchievementDef>, String> {
    let url = format!("https://steamcommunity.com/stats/{appid}/achievements/?l=english");
    let res = client()
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Could not reach Steam Community: {e}"))?;

    if !res.status().is_success() {
        return Err(format!(
            "Steam Community returned HTTP {} for App ID {appid}.",
            res.status().as_u16()
        ));
    }

    let html = res
        .text()
        .await
        .map_err(|_| "Failed to read Steam Community response.".to_string())?;

    parse_steam_community_schema_html(&html, appid)
}

async fn fetch_global_percentages(appid: i64) -> HashMap<String, f64> {
    let url = format!(
        "https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/?gameid={appid}"
    );
    let Ok(res) = client().get(&url).send().await else {
        return HashMap::new();
    };
    if !res.status().is_success() {
        return HashMap::new();
    }
    let Ok(json) = res.json::<serde_json::Value>().await else {
        return HashMap::new();
    };

    let mut out = HashMap::new();
    if let Some(items) = json
        .pointer("/achievementpercentages/achievements")
        .and_then(|v| v.as_array())
    {
        for item in items {
            let Some(name) = item.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let pct = item
                .get("percent")
                .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok()));
            if let Some(pct) = pct {
                out.insert(name.to_uppercase(), pct);
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Local `steam_settings/achievements.json` schema fallback (Goldberg)
// ---------------------------------------------------------------------------

fn read_local_steam_settings_schema(
    appid: i64,
    exe_path: Option<&str>,
    install_dir: Option<&str>,
) -> Option<Vec<HydraAchievementDef>> {
    let mut candidates = Vec::new();
    for dir in collect_game_search_dirs(exe_path, install_dir) {
        candidates.push(dir.join("steam_settings").join("achievements.json"));
        candidates.push(
            dir.join("steam_settings")
                .join(appid.to_string())
                .join("achievements.json"),
        );
    }

    for path in candidates {
        if !path.is_file() {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(serde_json::Value::Array(arr)) = serde_json::from_str(&content) else {
            continue;
        };
        let defs: Vec<HydraAchievementDef> = arr
            .into_iter()
            .filter_map(|v| {
                let name = v.get("name")?.as_str()?.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                let title = v
                    .get("displayName")
                    .and_then(|d| d.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&name)
                    .to_string();
                let description = v
                    .get("description")
                    .and_then(|d| d.as_str())
                    .unwrap_or_default()
                    .to_string();
                let hidden = v
                    .get("hidden")
                    .and_then(|h| h.as_i64().map(|n| n != 0).or_else(|| h.as_bool()))
                    .unwrap_or(false);
                Some(HydraAchievementDef {
                    name,
                    title,
                    description,
                    hidden,
                    icon_url: None,
                    icon_gray_url: None,
                    global_percent: None,
                    unlocked: false,
                    unlock_time: None,
                })
            })
            .collect();
        if !defs.is_empty() {
            return Some(defs);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Hydra local achievement file discovery & parsing
// ---------------------------------------------------------------------------

/// Mirrors Hydra's `getAlternativeObjectIds`.
pub fn alternative_object_ids(appid: i64) -> Vec<String> {
    if appid == 205_100 {
        vec!["205100".into(), "217980".into(), "31292".into()]
    } else {
        vec![appid.to_string()]
    }
}

fn env_path(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).map(PathBuf::from).filter(|p| !p.as_os_str().is_empty())
}

fn collect_game_search_dirs(exe_path: Option<&str>, install_dir: Option<&str>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |p: PathBuf| {
        if seen.insert(p.clone()) {
            dirs.push(p);
        }
    };

    if let Some(dir) = install_dir.filter(|s| !s.is_empty()) {
        let p = PathBuf::from(dir);
        push(p.clone());
        if let Some(parent) = p.parent() {
            push(parent.to_path_buf());
        }
    }
    if let Some(exe) = exe_path.filter(|s| !s.is_empty()) {
        if let Some(parent) = Path::new(exe).parent() {
            push(parent.to_path_buf());
            if let Some(grand) = parent.parent() {
                push(grand.to_path_buf());
            }
        }
    }
    dirs
}

pub fn find_achievement_files(
    appid: i64,
    exe_path: Option<&str>,
    install_dir: Option<&str>,
    include_steam_cache: bool,
) -> Vec<AchievementFile> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    let object_ids = alternative_object_ids(appid);

    let app_data = env_path("APPDATA");
    let local_app_data = env_path("LOCALAPPDATA");
    let user_profile = env_path("USERPROFILE");
    let documents = user_profile.as_ref().map(|u| u.join("Documents"));
    let public_docs = env_path("PUBLIC")
        .map(|p| p.join("Documents"))
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\Public\Documents"));
    let program_data = env_path("ProgramData").unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));

    let mut push_if_exists = |source: CrackerSource, path: PathBuf| {
        if path.exists() && seen.insert(path.clone()) {
            files.push(AchievementFile { source, path });
        }
    };

    for oid in &object_ids {
        // CODEX
        push_if_exists(
            CrackerSource::Codex,
            public_docs.join("Steam").join("CODEX").join(oid).join("achievements.ini"),
        );
        if let Some(ad) = &app_data {
            push_if_exists(
                CrackerSource::Codex,
                ad.join("Steam").join("CODEX").join(oid).join("achievements.ini"),
            );
        }

        // RUNE
        push_if_exists(
            CrackerSource::Rune,
            public_docs.join("Steam").join("RUNE").join(oid).join("achievements.ini"),
        );

        // OnlineFix
        push_if_exists(
            CrackerSource::OnlineFix,
            public_docs.join("OnlineFix").join(oid).join("Stats").join("Achievements.ini"),
        );
        push_if_exists(
            CrackerSource::OnlineFix,
            public_docs.join("OnlineFix").join(oid).join("Achievements.ini"),
        );

        // Goldberg / GSE Saves
        if let Some(ad) = &app_data {
            push_if_exists(
                CrackerSource::Goldberg,
                ad.join("Goldberg SteamEmu Saves").join(oid).join("achievements.json"),
            );
            push_if_exists(
                CrackerSource::Goldberg,
                ad.join("GSE Saves").join(oid).join("achievements.json"),
            );
        }

        // RLD!
        push_if_exists(
            CrackerSource::Rld,
            program_data.join("RLD!").join(oid).join("achievements.ini"),
        );
        push_if_exists(
            CrackerSource::Rld,
            program_data.join("Steam").join("Player").join(oid).join("stats").join("achievements.ini"),
        );
        push_if_exists(
            CrackerSource::Rld,
            program_data.join("Steam").join("RLD!").join(oid).join("stats").join("achievements.ini"),
        );
        push_if_exists(
            CrackerSource::Rld,
            program_data.join("Steam").join("dodi").join(oid).join("stats").join("achievements.ini"),
        );

        // EMPRESS
        if let Some(ad) = &app_data {
            push_if_exists(
                CrackerSource::Empress,
                ad.join("EMPRESS").join("remote").join(oid).join("achievements.json"),
            );
        }
        push_if_exists(
            CrackerSource::Empress,
            public_docs.join("EMPRESS").join(oid).join("remote").join(oid).join("achievements.json"),
        );

        // SKIDROW
        if let Some(docs) = &documents {
            push_if_exists(
                CrackerSource::Skidrow,
                docs.join("SKIDROW").join(oid).join("SteamEmu").join("UserStats").join("achiev.ini"),
            );
            push_if_exists(
                CrackerSource::Skidrow,
                docs.join("Player").join(oid).join("SteamEmu").join("UserStats").join("achiev.ini"),
            );
        }
        if let Some(lad) = &local_app_data {
            push_if_exists(
                CrackerSource::Skidrow,
                lad.join("SKIDROW").join(oid).join("SteamEmu").join("UserStats").join("achiev.ini"),
            );
        }

        // CreamAPI
        if let Some(ad) = &app_data {
            push_if_exists(
                CrackerSource::CreamApi,
                ad.join("CreamAPI").join(oid).join("stats").join("CreamAPI.Achievements.cfg"),
            );
            // SmartSteamEmu
            push_if_exists(
                CrackerSource::SmartSteamEmu,
                ad.join("SmartSteamEmu").join(oid).join("User").join("Achievements.ini"),
            );
            // RLE
            push_if_exists(
                CrackerSource::Rle,
                ad.join("RLE").join(oid).join("achievements.ini"),
            );
            push_if_exists(
                CrackerSource::Rle,
                ad.join("RLE").join(oid).join("Achievements.ini"),
            );
            // Razor1911
            push_if_exists(
                CrackerSource::Razor1911,
                ad.join(".1911").join(oid).join("achievement"),
            );
            // GOG UniverseLAN
            push_if_exists(
                CrackerSource::UniverseLan,
                ad.join("UniverseLAN").join(oid).join("achievements.json"),
            );
            // Goldberg Social Club (Rockstar)
            push_if_exists(
                CrackerSource::Rockstar,
                ad.join("Goldberg SocialClub Emu Saves").join(oid).join("achievements.json"),
            );
            // Ubisoft
            push_if_exists(
                CrackerSource::Ubisoft,
                ad.join("Ubisoft").join(oid).join("achievements.ini"),
            );
        }

        if let Some(lad) = &local_app_data {
            push_if_exists(
                CrackerSource::UniverseLan,
                lad.join("UniverseLAN").join(oid).join("achievements.json"),
            );
        }

        // Ubisoft (ProgramData)
        push_if_exists(
            CrackerSource::Ubisoft,
            program_data.join("Ubisoft").join(oid).join("achievements.ini"),
        );

        // Rockstar Social Club profiles (Documents\Rockstar Games\Social Club\Profiles\*\)
        if let Some(docs) = &documents {
            let sc_profiles = docs.join("Rockstar Games").join("Social Club").join("Profiles");
            if let Ok(profiles) = fs::read_dir(&sc_profiles) {
                for profile in profiles.flatten() {
                    if profile.path().is_dir() {
                        push_if_exists(
                            CrackerSource::Rockstar,
                            profile.path().join(oid).join("achievements.json"),
                        );
                        push_if_exists(
                            CrackerSource::Rockstar,
                            profile.path().join(oid).join("achievements.ini"),
                        );
                    }
                }
            }
        }
    }

    // UniverseLAN root fallback
    if let Some(ad) = &app_data {
        push_if_exists(
            CrackerSource::UniverseLan,
            ad.join("UniverseLAN").join("achievements.json"),
        );
    }

    // Game-directory relative achievement files
    for dir in collect_game_search_dirs(exe_path, install_dir) {
        push_if_exists(
            CrackerSource::UserStats,
            dir.join("SteamData").join("user_stats.ini"),
        );
        if let Ok(entries) = fs::read_dir(dir.join("3DMGAME")) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    push_if_exists(
                        CrackerSource::ThreeDm,
                        entry.path().join("stats").join("achievements.ini"),
                    );
                }
            }
        }
        if let Ok(entries) = fs::read_dir(dir.join("Profile")) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    push_if_exists(
                        CrackerSource::Ali213,
                        entry.path().join("Stats").join("Achievements.Bin"),
                    );
                }
            }
        }
        for oid in &object_ids {
            push_if_exists(
                CrackerSource::Goldberg,
                dir.join("steam_settings").join(oid).join("achievements.json"),
            );
        }
    }

    // Steam local librarycache
    if include_steam_cache {
        for steam_root in find_steam_install_dirs() {
            let userdata = steam_root.join("userdata");
            if let Ok(users) = fs::read_dir(&userdata) {
                for user in users.flatten() {
                    if !user.path().is_dir() {
                        continue;
                    }
                    for oid in &object_ids {
                        push_if_exists(
                            CrackerSource::SteamCache,
                            user.path()
                                .join("config")
                                .join("librarycache")
                                .join(format!("{oid}.json")),
                        );
                    }
                }
            }
        }
    }

    files
}

fn find_steam_install_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for candidate in [
        r"C:\Program Files (x86)\Steam",
        r"C:\Program Files\Steam",
        r"D:\Steam",
        r"D:\Program Files (x86)\Steam",
    ] {
        let p = PathBuf::from(candidate);
        if p.join("userdata").is_dir() {
            dirs.push(p);
        }
    }
    dirs
}

pub fn scan_local_unlocks(
    appid: i64,
    exe_path: Option<&str>,
    install_dir: Option<&str>,
    include_steam_cache: bool,
) -> Vec<LocalUnlockedAchievement> {
    let files = find_achievement_files(appid, exe_path, install_dir, include_steam_cache);
    let mut out = Vec::new();
    for file in files {
        out.extend(parse_achievement_file(&file.path, file.source));
    }
    out
}

pub fn parse_achievement_file(path: &Path, source: CrackerSource) -> Vec<LocalUnlockedAchievement> {
    if source == CrackerSource::Flt {
        return fs::read_dir(path)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| LocalUnlockedAchievement {
                name: e.file_name().to_string_lossy().to_string(),
                unlock_time: Some(chrono::Utc::now().timestamp()),
            })
            .filter(|a| !a.name.trim().is_empty())
            .collect();
    }

    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };

    let parsed = match source {
        CrackerSource::Codex
        | CrackerSource::Rune
        | CrackerSource::SmartSteamEmu
        | CrackerSource::Rle
        | CrackerSource::Ubisoft => {
            parse_ini_default(&parse_ini(&content), "Achieved", "UnlockTime")
        }
        CrackerSource::Rockstar => {
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                parse_goldberg_json(&content)
            } else {
                parse_ini_default(&parse_ini(&content), "Achieved", "UnlockTime")
            }
        }
        CrackerSource::Goldberg | CrackerSource::Empress | CrackerSource::UniverseLan => {
            parse_goldberg_json(&content)
        }
        CrackerSource::Ali213 => {
            parse_ini_default(&parse_ini(&content), "HaveAchieved", "HaveAchievedTime")
        }
        CrackerSource::OnlineFix => parse_online_fix(&parse_ini(&content)),
        CrackerSource::CreamApi => parse_cream_api(&parse_ini(&content)),
        CrackerSource::Skidrow => parse_skidrow(&parse_ini(&content)),
        CrackerSource::Rld => parse_rld(&parse_ini(&content)),
        CrackerSource::ThreeDm => parse_3dm(&parse_ini(&content)),
        CrackerSource::UserStats => parse_user_stats(&parse_ini(&content)),
        CrackerSource::Razor1911 => parse_razor1911(&content),
        CrackerSource::SteamCache => parse_steam_cache_json(&content),
        CrackerSource::Flt => Vec::new(),
    };

    parsed
        .into_iter()
        .filter(|a| !a.name.trim().is_empty())
        .collect()
}

type IniMap = HashMap<String, HashMap<String, String>>;

fn parse_ini(content: &str) -> IniMap {
    let clean = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut map: IniMap = HashMap::new();
    let mut section = String::new();

    for line in clean.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.len() >= 2 {
            section = trimmed[1..trimmed.len() - 1].to_string();
            map.entry(section.clone()).or_default();
            continue;
        }
        if let Some((key, val)) = trimmed.split_once('=') {
            map.entry(section.clone())
                .or_default()
                .insert(key.trim().to_string(), val.trim().to_string());
        }
    }
    map
}

fn normalize_unix_seconds(raw: i64) -> Option<i64> {
    if raw <= 0 {
        return None;
    }
    // If timestamp is in milliseconds (13 digits), convert to seconds.
    if raw > 10_000_000_000 {
        Some(raw / 1000)
    } else {
        Some(raw)
    }
}

fn parse_ini_default(ini: &IniMap, achieved_key: &str, time_key: &str) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    for (section, fields) in ini {
        if section.is_empty() {
            continue;
        }
        if fields.get(achieved_key).map(String::as_str) == Some("1") {
            let unlock_time = fields
                .get(time_key)
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: section.clone(),
                unlock_time,
            });
        }
    }
    out
}

fn parse_online_fix(ini: &IniMap) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    for (section, fields) in ini {
        if section.is_empty() {
            continue;
        }
        if fields.get("achieved").map(|s| s.eq_ignore_ascii_case("true")).unwrap_or(false) {
            let unlock_time = fields
                .get("timestamp")
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: section.clone(),
                unlock_time,
            });
        } else if fields.get("Achieved").map(|s| s.eq_ignore_ascii_case("true")).unwrap_or(false) {
            let unlock_time = fields
                .get("TimeUnlocked")
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: section.clone(),
                unlock_time,
            });
        }
    }
    out
}

fn parse_cream_api(ini: &IniMap) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    for (section, fields) in ini {
        if section.is_empty() {
            continue;
        }
        if fields.get("achieved").map(|s| s.eq_ignore_ascii_case("true")).unwrap_or(false) {
            let unlock_time = fields
                .get("unlocktime")
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: section.clone(),
                unlock_time,
            });
        }
    }
    out
}

fn parse_skidrow(ini: &IniMap) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    let Some(fields) = ini.get("Achievements") else {
        return out;
    };
    for (name, val) in fields {
        let parts: Vec<&str> = val.split('@').collect();
        if parts.first().copied() == Some("1") {
            let unlock_time = parts
                .last()
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: name.clone(),
                unlock_time,
            });
        }
    }
    out
}

fn decode_hex_u32_le(hex: &str) -> Option<u32> {
    let trimmed = hex.trim();
    if trimmed.len() < 8 {
        return None;
    }
    let mut bytes = [0u8; 4];
    for (i, slot) in bytes.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&trimmed[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(u32::from_le_bytes(bytes))
}

fn parse_rld(ini: &IniMap) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    for (section, fields) in ini {
        if section.is_empty() || section == "Steam" {
            continue;
        }
        if let Some(state_hex) = fields.get("State") {
            if decode_hex_u32_le(state_hex) == Some(1) {
                let unlock_time = fields
                    .get("Time")
                    .and_then(|h| decode_hex_u32_le(h))
                    .map(|t| t as i64)
                    .and_then(normalize_unix_seconds);
                out.push(LocalUnlockedAchievement {
                    name: section.clone(),
                    unlock_time,
                });
            }
        }
    }
    out
}

fn parse_3dm(ini: &IniMap) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    let Some(states) = ini.get("State") else {
        return out;
    };
    let times = ini.get("Time");
    for (name, state) in states {
        if state == "0101" {
            let unlock_time = times
                .and_then(|t| t.get(name))
                .and_then(|h| decode_hex_u32_le(h))
                .map(|t| t as i64)
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: name.clone(),
                unlock_time,
            });
        }
    }
    out
}

fn parse_user_stats(ini: &IniMap) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    let Some(fields) = ini.get("ACHIEVEMENTS") else {
        return out;
    };
    for (name, raw) in fields {
        let lower = raw.to_ascii_lowercase();
        if !lower.contains("unlocked") || !lower.contains("true") {
            continue;
        }
        let unlock_time = lower
            .split("time")
            .nth(1)
            .and_then(|rest| rest.split('=').nth(1))
            .map(|after_eq| {
                after_eq
                    .trim()
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
            })
            .and_then(|digits| digits.parse::<i64>().ok())
            .and_then(normalize_unix_seconds);

        out.push(LocalUnlockedAchievement {
            name: name.replace('"', ""),
            unlock_time,
        });
    }
    out
}

fn parse_goldberg_json(content: &str) -> Vec<LocalUnlockedAchievement> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(content) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    match value {
        serde_json::Value::Array(items) => {
            for item in items {
                if item.get("earned").and_then(|v| v.as_bool()) == Some(true) {
                    if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                        let unlock_time = item
                            .get("earned_time")
                            .and_then(|v| v.as_i64())
                            .and_then(normalize_unix_seconds);
                        out.push(LocalUnlockedAchievement {
                            name: name.to_string(),
                            unlock_time,
                        });
                    }
                }
            }
        }
        serde_json::Value::Object(map) => {
            for (name, item) in map {
                if item.get("earned").and_then(|v| v.as_bool()) == Some(true) {
                    let unlock_time = item
                        .get("earned_time")
                        .and_then(|v| v.as_i64())
                        .and_then(normalize_unix_seconds);
                    out.push(LocalUnlockedAchievement { name, unlock_time });
                }
            }
        }
        _ => {}
    }
    out
}

fn parse_razor1911(content: &str) -> Vec<LocalUnlockedAchievement> {
    let mut out = Vec::new();
    for line in content.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 2 && parts[1] == "1" {
            let unlock_time = parts
                .get(2)
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(normalize_unix_seconds);
            out.push(LocalUnlockedAchievement {
                name: parts[0].to_string(),
                unlock_time,
            });
        }
    }
    out
}

fn parse_steam_cache_json(content: &str) -> Vec<LocalUnlockedAchievement> {
    let Ok(serde_json::Value::Array(entries)) = serde_json::from_str::<serde_json::Value>(content)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries {
        let Some(arr) = entry.as_array() else {
            continue;
        };
        if arr.first().and_then(|v| v.as_str()) != Some("achievements") {
            continue;
        }
        let Some(highlights) = arr
            .get(1)
            .and_then(|v| v.pointer("/data/vecHighlight"))
            .and_then(|v| v.as_array())
        else {
            continue;
        };
        for item in highlights {
            if item.get("bAchieved").and_then(|v| v.as_bool()) == Some(true) {
                if let Some(name) = item.get("strID").and_then(|v| v.as_str()) {
                    let unlock_time = item
                        .get("rtUnlocked")
                        .and_then(|v| v.as_i64())
                        .and_then(normalize_unix_seconds);
                    out.push(LocalUnlockedAchievement {
                        name: name.to_string(),
                        unlock_time,
                    });
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_steam_community_flight_schema() {
        let html = r#"<script>self.__next_f.push([1,"{\"achievements\":[{\"internal_key\":256,\"api_name\":\"ACH00\",\"name\":\"Elden Ring\",\"description\":\"Obtained all achievements\",\"hidden\":false,\"icon_achieved\":\"1cb1fe89.jpg\",\"icon_unachieved\":\"172885dc.jpg\"}]}"])</script>"#;
        let defs = parse_steam_community_schema_html(html, 1245620).unwrap();
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].name, "ACH00");
        assert_eq!(defs[0].title, "Elden Ring");
        assert_eq!(
            defs[0].icon_url.as_deref(),
            Some("https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/1245620/1cb1fe89.jpg")
        );
    }

    #[test]
    fn parses_goldberg_json_object_and_array() {
        let obj = r#"{"ACH_1":{"earned":true,"earned_time":1700000000},"ACH_2":{"earned":false,"earned_time":0}}"#;
        let parsed = parse_goldberg_json(obj);
        assert_eq!(
            parsed,
            vec![LocalUnlockedAchievement {
                name: "ACH_1".into(),
                unlock_time: Some(1700000000),
            }]
        );

        let arr = r#"[{"name":"ACH_3","earned":true,"earned_time":1700000100}]"#;
        let parsed_arr = parse_goldberg_json(arr);
        assert_eq!(parsed_arr.len(), 1);
        assert_eq!(parsed_arr[0].name, "ACH_3");
    }

    #[test]
    fn parses_codex_and_onlinefix_ini() {
        let codex = "[ACH_WIN]\nAchieved=1\nUnlockTime=1700000500\n";
        let parsed = parse_ini_default(&parse_ini(codex), "Achieved", "UnlockTime");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "ACH_WIN");
        assert_eq!(parsed[0].unlock_time, Some(1700000500));

        let online_fix = "[ACH_OF]\nachieved=true\ntimestamp=1700000600\n";
        let parsed_of = parse_online_fix(&parse_ini(online_fix));
        assert_eq!(parsed_of.len(), 1);
        assert_eq!(parsed_of[0].name, "ACH_OF");
    }
}
