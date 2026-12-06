use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::MutexGuard;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::models::*;
use crate::{achievements, catalogue, scanner, tracker, AppState};

type Res<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn lock(state: &AppState) -> MutexGuard<'_, Connection> {
    state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
        row.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
}

fn active_profile(conn: &Connection) -> i64 {
    if let Some(raw) = get_setting(conn, "active_profile") {
        if let Ok(id) = raw.parse::<i64>() {
            let exists: Option<i64> = conn
                .query_row("SELECT id FROM profiles WHERE id = ?1", [id], |row| {
                    row.get(0)
                })
                .optional()
                .ok()
                .flatten();
            if exists.is_some() {
                return id;
            }
        }
    }
    conn.query_row("SELECT id FROM profiles ORDER BY id LIMIT 1", [], |row| {
        row.get(0)
    })
    .unwrap_or(0)
}

fn steam_cover(appid: i64) -> String {
    format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}/header.jpg")
}

fn row_to_game(row: &rusqlite::Row<'_>) -> rusqlite::Result<Game> {
    Ok(Game {
        id: row.get(0)?,
        title: row.get(1)?,
        exe_path: row.get(2)?,
        install_dir: row.get(3)?,
        appid: row.get(4)?,
        cover_url: row.get(5)?,
        added_at: row.get(6)?,
        last_played_at: row.get(7)?,
        total_seconds: row.get(8)?,
        play_count: row.get(9)?,
        achievement_count: row.get(10)?,
        unlocked_count: row.get(11)?,
    })
}

const GAME_COLUMNS: &str = "g.id, g.title, g.exe_path, g.install_dir, g.appid, g.cover_url, g.added_at,
    g.last_played_at, g.total_seconds, g.play_count,
    (SELECT COUNT(*) FROM achievements a WHERE a.game_id = g.id) AS achievement_count,
    (SELECT COUNT(*) FROM achievements a WHERE a.game_id = g.id AND a.unlocked = 1) AS unlocked_count";

fn fetch_game(conn: &Connection, id: i64) -> Res<Game> {
    conn.query_row(
        &format!("SELECT {GAME_COLUMNS} FROM games g WHERE g.id = ?1"),
        [id],
        row_to_game,
    )
    .map_err(|e| format!("Game not found: {e}"))
}

// ---------------------------------------------------------------- profiles

#[tauri::command]
pub fn list_profiles(state: State<AppState>) -> Res<Vec<Profile>> {
    let conn = lock(&state);
    let mut stmt = conn
        .prepare(
            "SELECT id, name, accent, avatar, bio, created_at FROM profiles ORDER BY id",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Profile {
                id: row.get(0)?,
                name: row.get(1)?,
                accent: row.get(2)?,
                avatar: row.get(3)?,
                bio: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                created_at: row.get(5)?,
            })
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

#[tauri::command]
pub fn active_profile_id(state: State<AppState>) -> Res<i64> {
    let conn = lock(&state);
    Ok(active_profile(&conn))
}

// Kestrel ships with exactly one local profile: create it once, then only edit it.
#[tauri::command]
pub fn create_profile(state: State<AppState>, name: String, accent: String) -> Res<Profile> {
    let conn = lock(&state);
    let existing: i64 = conn
        .query_row("SELECT COUNT(*) FROM profiles", [], |row| row.get(0))
        .map_err(err)?;
    if existing > 0 {
        return Err("Kestrel keeps a single local profile. Edit it instead.".into());
    }
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Profile name cannot be empty.".into());
    }
    let created = now();
    conn.execute(
        "INSERT INTO profiles (name, accent, created_at) VALUES (?1, ?2, ?3)",
        params![name, accent, created],
    )
    .map_err(err)?;
    let id = conn.last_insert_rowid();
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('active_profile', ?1)",
        params![id.to_string()],
    )
    .map_err(err)?;
    Ok(Profile {
        id,
        name,
        accent,
        avatar: None,
        bio: String::new(),
        created_at: created,
    })
}

#[tauri::command]
pub fn update_profile(
    state: State<AppState>,
    id: i64,
    name: String,
    accent: String,
    avatar: Option<String>,
    bio: String,
) -> Res<Profile> {
    let conn = lock(&state);
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Profile name cannot be empty.".into());
    }
    let bio = bio.trim().to_string();
    conn.execute(
        "UPDATE profiles SET name = ?1, accent = ?2, avatar = ?3, bio = ?4 WHERE id = ?5",
        params![name, accent, avatar, bio, id],
    )
    .map_err(err)?;
    let created: i64 = conn
        .query_row("SELECT created_at FROM profiles WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .map_err(|_| "Profile not found.".to_string())?;
    Ok(Profile {
        id,
        name,
        accent,
        avatar,
        bio,
        created_at: created,
    })
}

// ------------------------------------------------------------------- games

#[tauri::command]
pub fn list_games(state: State<AppState>) -> Res<Vec<Game>> {
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {GAME_COLUMNS} FROM games g WHERE g.profile_id = ?1
             ORDER BY (g.last_played_at IS NULL), g.last_played_at DESC, g.title COLLATE NOCASE"
        ))
        .map_err(err)?;
    let rows = stmt.query_map([profile], row_to_game).map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

#[tauri::command]
pub fn get_game(state: State<AppState>, id: i64) -> Res<Game> {
    let conn = lock(&state);
    fetch_game(&conn, id)
}

#[tauri::command]
pub async fn add_game(state: State<'_, AppState>, title: String, exe_path: String) -> Res<Game> {
    let path = PathBuf::from(exe_path.trim());
    if !path.exists() {
        return Err("That executable does not exist.".into());
    }
    let install_dir = path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let title = if title.trim().is_empty() {
        path.file_stem()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into())
    } else {
        title.trim().to_string()
    };
    let exe_path = path.to_string_lossy().to_string();

    // Best-effort auto-match Steam App ID & cover art from title.
    let appid = match_steam_appid(&title).await;
    let cover = appid.map(steam_cover);

    let conn = lock(&state);
    let profile = active_profile(&conn);
    let id: i64 = conn
        .query_row(
            "INSERT INTO games (profile_id, title, exe_path, install_dir, appid, cover_url, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(profile_id, exe_path) DO UPDATE SET
                title = excluded.title,
                appid = COALESCE(games.appid, excluded.appid),
                cover_url = COALESCE(games.cover_url, excluded.cover_url)
             RETURNING id",
            params![profile, title, exe_path, install_dir, appid, cover, now()],
            |row| row.get(0),
        )
        .map_err(err)?;

    fetch_game(&conn, id)
}

#[tauri::command]
pub async fn import_games(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<ScannedGame>,
) -> Res<usize> {
    let (added, pending) = {
        let conn = lock(&state);
        let profile = active_profile(&conn);
        let added_at = now();
        let mut added = 0usize;
        let mut pending: Vec<(i64, String)> = Vec::new();
        for item in items {
            let inserted = conn.execute(
                "INSERT OR IGNORE INTO games (profile_id, title, exe_path, install_dir, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![profile, item.title, item.exe_path, item.install_dir, added_at],
            );
            if matches!(inserted, Ok(1)) {
                added += 1;
                if let Ok(id) = conn.query_row(
                    "SELECT id FROM games WHERE profile_id = ?1 AND exe_path = ?2",
                    params![profile, item.exe_path],
                    |row| row.get::<_, i64>(0),
                ) {
                    pending.push((id, item.title.clone()));
                }
            }
        }
        (added, pending)
    };

    // Steam artwork lookup is best effort and happens off the UI path.
    if !pending.is_empty() {
        let db = state.db.clone();
        tauri::async_runtime::spawn(async move {
            let mut found = 0usize;
            for (id, title) in pending {
                if let Some(appid) = match_steam_appid(&title).await {
                    let cover = steam_cover(appid);
                    if let Ok(conn) = db.lock() {
                        if conn
                            .execute(
                                "UPDATE games SET appid = ?1, cover_url = ?2 WHERE id = ?3",
                                params![appid, cover, id],
                            )
                            .is_ok()
                        {
                            found += 1;
                        }
                    }
                }
            }
            if found > 0 {
                let _ = app.emit("library-updated", found);
            }
        });
    }

    Ok(added)
}

/// Fills in Steam App IDs for games that were added without one (scanned or manual),
/// so their library artwork can load. Returns how many records were updated.
#[tauri::command]
pub async fn scan_steam_games(state: State<'_, AppState>) -> Res<Vec<SteamGame>> {
    let found = tauri::async_runtime::spawn_blocking(|| scanner::scan_steam())
        .await
        .map_err(|e| format!("Steam library scan failed: {e}"))?;
    if found.is_empty() {
        return Ok(found);
    }
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let mut existing_appids: std::collections::HashSet<i64> = std::collections::HashSet::new();
    let mut existing_paths: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT appid, exe_path FROM games WHERE profile_id = ?1",
    ) {
        if let Ok(rows) = stmt.query_map([profile], |row| {
            Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, String>(1)?))
        }) {
            for (appid, exe) in rows.flatten() {
                if let Some(id) = appid {
                    existing_appids.insert(id);
                }
                existing_paths.insert(exe.to_lowercase());
            }
        }
    }

    Ok(found
        .into_iter()
        .filter(|game| {
            !existing_appids.contains(&game.appid)
                && !existing_paths.contains(&game.exe_path.to_lowercase())
        })
        .collect())
}

#[tauri::command]
pub fn import_steam_games(state: State<AppState>, items: Vec<SteamGame>) -> Res<usize> {
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let added_at = now();
    let mut added = 0usize;
    for item in items {
        let cover = steam_cover(item.appid);
        let result = conn.execute(
            "INSERT INTO games (profile_id, title, exe_path, install_dir, appid, cover_url, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(profile_id, exe_path) DO UPDATE SET
                title = excluded.title,
                appid = excluded.appid,
                cover_url = excluded.cover_url",
            params![
                profile,
                item.title,
                item.exe_path,
                item.install_dir,
                item.appid,
                cover,
                added_at
            ],
        );
        if result.is_ok() {
            added += 1;
        }
    }
    Ok(added)
}

#[tauri::command]
pub async fn resolve_missing_artwork(app: AppHandle, state: State<'_, AppState>) -> Res<usize> {
    let missing: Vec<(i64, String)> = {
        let conn = lock(&state);
        let profile = active_profile(&conn);
        let mut stmt = conn
            .prepare(
                "SELECT id, title FROM games WHERE profile_id = ?1 AND appid IS NULL LIMIT 80",
            )
            .map_err(err)?;
        let rows = stmt
            .query_map([profile], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
    };

    let mut updated = 0usize;
    for (id, title) in missing {
        let Some(appid) = match_steam_appid(&title).await else {
            continue;
        };
        let cover = steam_cover(appid);
        let conn = lock(&state);
        if conn
            .execute(
                "UPDATE games SET appid = ?1, cover_url = ?2 WHERE id = ?3 AND appid IS NULL",
                params![appid, cover, id],
            )
            .is_ok()
        {
            updated += 1;
        }
    }

    if updated > 0 {
        let _ = app.emit("library-updated", updated);
    }
    Ok(updated)
}

fn normalized_title(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

const TITLE_NOISE: &[&str] = &[
    "steamrip",
    "steamrips",
    "steam",
    "rip",
    "repack",
    "com",
    "net",
    "org",
    "www",
    "fitgirl",
    "dodi",
    "codex",
    "plaza",
    "rune",
    "empress",
    "elamigos",
    "skidrow",
    "razor1911",
    "reloaded",
    "hoodlum",
    "goldberg",
    "gog",
    "cracked",
    "proper",
    "multi",
    "languages",
    "language",
    "pc",
    "win64",
    "win32",
    "x64",
    "x86",
    "shipping",
    "launcher",
    "edition",
    "goty",
    "definitive",
];

/// Folder and executable names carry release-group noise (`007-First-Light-SteamRIP.com`,
/// `Hades-Win64-Shipping`, `Game [FitGirl Repack]`). Strip it before asking Steam.
fn tidy_title(title: &str) -> String {
    let mut cleaned = title.to_string();
    // Drop bracketed tags such as (v1.0.2), [FitGirl Repack] or (2019).
    for (open, close) in [('[', ']'), ('(', ')'), ('{', '}')] {
        while let Some(start) = cleaned.find(open) {
            let Some(offset) = cleaned[start..].find(close) else {
                break;
            };
            cleaned.replace_range(start..start + offset + 1, " ");
        }
    }

    let words: Vec<String> = cleaned
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || ch == '\'' || ch == ' ' {
                ch
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .map(str::to_string)
        .filter(|word| !TITLE_NOISE.contains(&word.to_lowercase().as_str()))
        .collect();

    let joined = words.join(" ");
    if joined.trim().len() >= 3 {
        joined
    } else {
        title.trim().to_string()
    }
}

/// Matches a folder/exe title against Steam's search, avoiding sequels and spin-offs.
async fn match_steam_appid(title: &str) -> Option<i64> {
    let cleaned = tidy_title(title);
    let mut queries = vec![cleaned.clone()];
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    if words.len() > 5 {
        queries.push(words[..5].join(" "));
    }

    for query in queries {
        let wanted = normalized_title(&query);
        if wanted.len() < 3 {
            continue;
        }
        let Ok(page) = catalogue::search_catalogue(&query, None, 0, 10).await else {
            continue;
        };
        let items = page.items;

        // Exact title first, so "Hades" never picks up "Hades II".
        if let Some(hit) = items
            .iter()
            .find(|candidate| normalized_title(&candidate.title) == wanted)
        {
            return Some(hit.appid);
        }
        // Then the shortest edition of the same game ("... - Game of the Year Edition").
        if let Some(hit) = items
            .iter()
            .filter(|candidate| normalized_title(&candidate.title).starts_with(&wanted))
            .min_by_key(|candidate| candidate.title.len())
        {
            return Some(hit.appid);
        }
        if let Some(hit) = items.iter().find(|candidate| {
            let found = normalized_title(&candidate.title);
            found.contains(&wanted)
                && wanted.len() as f64 / found.len().max(1) as f64 > 0.75
        }) {
            return Some(hit.appid);
        }
    }
    None
}

#[tauri::command]
pub fn activity_heatmap(
    state: State<AppState>,
    days: Option<i64>,
) -> Res<Vec<DayActivity>> {
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let span = days.unwrap_or(182).clamp(7, 400);
    let since = now() - span * 86_400;
    let mut stmt = conn
        .prepare(
            "SELECT strftime('%Y-%m-%d', s.started_at, 'unixepoch', 'localtime') AS day,
                    SUM(s.seconds) AS seconds
             FROM sessions s JOIN games g ON g.id = s.game_id
             WHERE g.profile_id = ?1 AND s.started_at >= ?2
             GROUP BY day ORDER BY day",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map(params![profile, since], |row| {
            Ok(DayActivity {
                date: row.get(0)?,
                seconds: row.get(1)?,
            })
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

#[tauri::command]
pub fn profile_achievements(state: State<AppState>, limit: Option<i64>) -> Res<Vec<ProfileAchievement>> {
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.game_id, g.title, a.title, a.description, a.icon_url,
                    a.icon_gray_url, a.global_percent, a.unlocked, a.unlock_time
             FROM achievements a JOIN games g ON g.id = a.game_id
             WHERE g.profile_id = ?1 AND a.unlocked = 1
             ORDER BY a.unlock_time DESC, a.id DESC
             LIMIT ?2",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map(params![profile, limit.unwrap_or(24).clamp(1, 200)], |row| {
            Ok(ProfileAchievement {
                id: row.get(0)?,
                game_id: row.get(1)?,
                game_title: row.get(2)?,
                title: row.get(3)?,
                description: row.get(4)?,
                icon_url: row.get(5)?,
                icon_gray_url: row.get(6)?,
                global_percent: row.get(7)?,
                unlocked: row.get::<_, i64>(8)? != 0,
                unlock_time: row.get(9)?,
            })
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

#[tauri::command]
pub fn remove_game(state: State<AppState>, id: i64) -> Res<()> {
    let conn = lock(&state);
    conn.execute("DELETE FROM games WHERE id = ?1", [id])
        .map_err(err)?;
    Ok(())
}

#[tauri::command]
pub async fn update_game_appid(
    state: State<'_, AppState>,
    id: i64,
    appid: Option<i64>,
) -> Res<Game> {
    let cover = match appid {
        Some(aid) => catalogue::fetch_game_details(aid)
            .await
            .ok()
            .map(|d| d.header_image)
            .or_else(|| Some(steam_cover(aid))),
        None => None,
    };
    let conn = lock(&state);
    conn.execute(
        "UPDATE games SET appid = ?1, cover_url = ?2 WHERE id = ?3",
        params![appid, cover, id],
    )
    .map_err(err)?;
    fetch_game(&conn, id)
}

#[tauri::command]
pub async fn scan_games(state: State<'_, AppState>) -> Res<Vec<ScannedGame>> {
    let existing: std::collections::HashSet<String> = {
        let conn = lock(&state);
        let profile = active_profile(&conn);
        let mut stmt = conn
            .prepare("SELECT exe_path FROM games WHERE profile_id = ?1")
            .map_err(err)?;
        let rows = stmt
            .query_map([profile], |row| row.get::<_, String>(0))
            .map_err(err)?;
        rows.filter_map(|r| r.ok())
            .map(|p| p.to_lowercase())
            .collect()
    };

    let found = tauri::async_runtime::spawn_blocking(|| scanner::scan(25))
        .await
        .map_err(|e| format!("Scan failed: {e}"))?;

    Ok(found
        .into_iter()
        .filter(|game| !existing.contains(&game.exe_path.to_lowercase()))
        .collect())
}

#[tauri::command]
pub fn launch_game(app: AppHandle, state: State<AppState>, id: i64) -> Res<()> {
    let (exe, work_dir) = {
        let conn = lock(&state);
        let game = fetch_game(&conn, id)?;
        (game.exe_path, game.install_dir)
    };
    tracker::start(app, state.db.clone(), id, exe, work_dir)
}

// ------------------------------------------------------------ achievements

#[tauri::command]
pub fn list_achievements(state: State<AppState>, game_id: i64) -> Res<Vec<Achievement>> {
    let conn = lock(&state);
    let mut stmt = conn
        .prepare(
            "SELECT id, game_id, api_name, title, description, icon_url, icon_gray_url,
                    hidden, global_percent, unlocked, unlock_time
             FROM achievements WHERE game_id = ?1
             ORDER BY unlocked DESC, (global_percent IS NULL), global_percent ASC, title COLLATE NOCASE",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map([game_id], |row| {
            Ok(Achievement {
                id: row.get(0)?,
                game_id: row.get(1)?,
                api_name: row.get(2)?,
                title: row.get(3)?,
                description: row.get(4)?,
                icon_url: row.get(5)?,
                icon_gray_url: row.get(6)?,
                hidden: row.get::<_, i64>(7)? != 0,
                global_percent: row.get(8)?,
                unlocked: row.get::<_, i64>(9)? != 0,
                unlock_time: row.get(10)?,
            })
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

#[tauri::command]
pub async fn sync_achievements(state: State<'_, AppState>, game_id: i64) -> Res<SyncOutcome> {
    let (appid, exe_path, install_dir, include_steam_cache) = {
        let conn = lock(&state);
        let game = fetch_game(&conn, game_id)?;
        let include_steam = get_setting(&conn, "enable_steam_achievements")
            .map(|v| v != "false" && v != "0")
            .unwrap_or(true);
        (game.appid, game.exe_path, game.install_dir, include_steam)
    };

    let Some(appid) = appid else {
        return Err("Set a Steam App ID for this game first.".into());
    };

    let items = achievements::fetch_and_merge(
        appid,
        Some(&exe_path),
        Some(&install_dir),
        include_steam_cache,
    )
    .await?;

    let conn = lock(&state);
    for a in &items {
        conn.execute(
            "INSERT INTO achievements
                (game_id, api_name, title, description, icon_url, icon_gray_url, hidden,
                 global_percent, unlocked, unlock_time)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(game_id, api_name) DO UPDATE SET
                title = excluded.title,
                description = excluded.description,
                icon_url = excluded.icon_url,
                icon_gray_url = excluded.icon_gray_url,
                hidden = excluded.hidden,
                global_percent = excluded.global_percent,
                unlocked = MAX(achievements.unlocked, excluded.unlocked),
                unlock_time = COALESCE(achievements.unlock_time, excluded.unlock_time)",
            params![
                game_id,
                a.name,
                a.title,
                a.description,
                a.icon_url,
                a.icon_gray_url,
                a.hidden as i64,
                a.global_percent,
                a.unlocked as i64,
                a.unlock_time
            ],
        )
        .map_err(err)?;
    }

    achievement_counts(&conn, game_id)
}

#[tauri::command]
pub fn scan_local_achievements(state: State<AppState>, game_id: i64) -> Res<SyncOutcome> {
    let conn = lock(&state);
    let game = fetch_game(&conn, game_id)?;
    let Some(appid) = game.appid else {
        return Err("Set a Steam App ID for this game first.".into());
    };
    let include_steam = get_setting(&conn, "enable_steam_achievements")
        .map(|v| v != "false" && v != "0")
        .unwrap_or(true);

    let unlocks = achievements::scan_local_unlocks(
        appid,
        Some(&game.exe_path),
        Some(&game.install_dir),
        include_steam,
    );

    for u in unlocks {
        conn.execute(
            "UPDATE achievements
             SET unlocked = 1, unlock_time = COALESCE(unlock_time, ?1)
             WHERE game_id = ?2 AND UPPER(api_name) = UPPER(?3)",
            params![u.unlock_time, game_id, u.name],
        )
        .map_err(err)?;
    }

    achievement_counts(&conn, game_id)
}

#[tauri::command]
pub fn reset_achievements(state: State<AppState>, game_id: i64) -> Res<SyncOutcome> {
    let conn = lock(&state);
    conn.execute(
        "UPDATE achievements SET unlocked = 0, unlock_time = NULL WHERE game_id = ?1",
        [game_id],
    )
    .map_err(err)?;
    achievement_counts(&conn, game_id)
}

fn achievement_counts(conn: &Connection, game_id: i64) -> Res<SyncOutcome> {
    let total: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM achievements WHERE game_id = ?1",
            [game_id],
            |row| row.get(0),
        )
        .map_err(err)?;
    let unlocked: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM achievements WHERE game_id = ?1 AND unlocked = 1",
            [game_id],
            |row| row.get(0),
        )
        .map_err(err)?;

    Ok(SyncOutcome { total, unlocked })
}

// ------------------------------------------------------------------ stats

#[tauri::command]
pub fn profile_stats(state: State<AppState>) -> Res<Stats> {
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let games: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM games WHERE profile_id = ?1",
            [profile],
            |row| row.get(0),
        )
        .map_err(err)?;
    let total_seconds: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(total_seconds), 0) FROM games WHERE profile_id = ?1",
            [profile],
            |row| row.get(0),
        )
        .map_err(err)?;
    let total_achievements: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM achievements a
             JOIN games g ON g.id = a.game_id WHERE g.profile_id = ?1",
            [profile],
            |row| row.get(0),
        )
        .map_err(err)?;
    let unlocked_achievements: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM achievements a
             JOIN games g ON g.id = a.game_id
             WHERE g.profile_id = ?1 AND a.unlocked = 1",
            [profile],
            |row| row.get(0),
        )
        .map_err(err)?;

    Ok(Stats {
        games,
        total_seconds,
        unlocked_achievements,
        total_achievements,
    })
}

#[tauri::command]
pub fn recent_sessions(state: State<AppState>, limit: i64) -> Res<Vec<Session>> {
    let conn = lock(&state);
    let profile = active_profile(&conn);
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.game_id, g.title, s.started_at, s.ended_at, s.seconds
             FROM sessions s JOIN games g ON g.id = s.game_id
             WHERE g.profile_id = ?1
             ORDER BY s.ended_at DESC LIMIT ?2",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map(params![profile, limit.clamp(1, 200)], |row| {
            Ok(Session {
                id: row.get(0)?,
                game_id: row.get(1)?,
                game_title: row.get(2)?,
                started_at: row.get(3)?,
                ended_at: row.get(4)?,
                seconds: row.get(5)?,
            })
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

// --------------------------------------------------------------- settings

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Res<HashMap<String, String>> {
    let conn = lock(&state);
    let mut stmt = conn
        .prepare("SELECT key, value FROM settings WHERE key != 'active_profile'")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(err)?;
    let mut out = HashMap::new();
    for row in rows.flatten() {
        out.insert(row.0, row.1);
    }
    Ok(out)
}

#[tauri::command]
pub fn set_setting(state: State<AppState>, key: String, value: String) -> Res<()> {
    let conn = lock(&state);
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
        params![key, value],
    )
    .map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn window_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.minimize();
    }
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_maximized().unwrap_or(false) {
            let _ = win.unmaximize();
        } else {
            let _ = win.maximize();
        }
    }
}

#[tauri::command]
pub fn window_close(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.close();
    }
}

#[tauri::command]
pub fn test_achievement_notification(app: AppHandle) {
    crate::watcher::show_achievement_toast(
        &app,
        "Kestrel",
        "Achievement Watcher Active",
        None,
    );
}

// --------------------------------------------------------------- catalogue

#[tauri::command]
pub async fn get_home_catalogue() -> Res<catalogue::HomeCatalogue> {
    catalogue::fetch_home_catalogue().await
}

#[tauri::command]
pub async fn search_catalogue(
    query: String,
    tag: Option<String>,
    start: Option<i64>,
    count: Option<i64>,
) -> Res<catalogue::CataloguePage> {
    catalogue::search_catalogue(
        &query,
        tag.as_deref(),
        start.unwrap_or(0),
        count.unwrap_or(50),
    )
    .await
}

#[tauri::command]
pub async fn get_catalogue_game_details(appid: i64) -> Res<catalogue::CatalogueGameDetails> {
    catalogue::fetch_game_details(appid).await
}

#[tauri::command]
pub async fn preview_steam_achievements(appid: i64) -> Res<Vec<achievements::HydraAchievementDef>> {
    achievements::fetch_and_merge(appid, None, None, false).await
}

#[tauri::command]
pub async fn add_catalogue_game(
    state: State<'_, AppState>,
    appid: i64,
    title: String,
    exe_path: String,
) -> Res<Game> {
    let cover = catalogue::fetch_game_details(appid)
        .await
        .ok()
        .map(|d| d.header_image)
        .unwrap_or_else(|| steam_cover(appid));

    let conn = lock(&state);
    let profile = active_profile(&conn);
    let trimmed_exe = exe_path.trim();
    let (final_exe, install_dir) = if trimmed_exe.is_empty() {
        (format!("catalogue://{appid}"), String::new())
    } else {
        let path = PathBuf::from(trimmed_exe);
        if !path.exists() {
            return Err("That executable does not exist.".into());
        }
        let dir = path
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        (path.to_string_lossy().to_string(), dir)
    };
    let title = title.trim().to_string();

    let id: i64 = conn
        .query_row(
            "INSERT INTO games (profile_id, title, exe_path, install_dir, appid, cover_url, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(profile_id, exe_path) DO UPDATE SET
                title = excluded.title,
                appid = excluded.appid,
                cover_url = excluded.cover_url
             RETURNING id",
            params![profile, title, final_exe, install_dir, appid, cover, now()],
            |row| row.get(0),
        )
        .map_err(err)?;

    fetch_game(&conn, id)
}

#[tauri::command]
pub fn link_game_exe(state: State<AppState>, id: i64, exe_path: String) -> Res<Game> {
    let conn = lock(&state);
    let path = PathBuf::from(exe_path.trim());
    if !path.exists() {
        return Err("That executable does not exist.".into());
    }
    let install_dir = path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let exe_path = path.to_string_lossy().to_string();

    conn.execute(
        "UPDATE games SET exe_path = ?1, install_dir = ?2 WHERE id = ?3",
        params![exe_path, install_dir, id],
    )
    .map_err(err)?;
    fetch_game(&conn, id)
}
