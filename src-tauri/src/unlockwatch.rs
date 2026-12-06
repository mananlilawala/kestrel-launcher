//! Live achievement watching.
//!
//! One owner for unlock scans: the tracker only times games, the watcher only
//! detects processes, and this module scans the save files of running games.
//! A cheap fingerprint (mtime + size of the watched files) decides when to read
//! them, so detection lands within a couple of seconds without polling the disk
//! for nothing. Every newly unlocked achievement is written once, emitted to the
//! UI and queued as its own toast.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter};

use crate::models::{RunningGame, UnlockedAchievement};
use crate::{achievements, tracker, watcher};

#[derive(Clone)]
struct GameRow {
    title: String,
    exe_path: String,
    install_dir: String,
    appid: i64,
}

fn load_game(conn: &Connection, game_id: i64) -> Option<GameRow> {
    conn.query_row(
        "SELECT title, exe_path, install_dir, COALESCE(appid, 0) FROM games WHERE id = ?1",
        [game_id],
        |row| {
            Ok(GameRow {
                title: row.get(0)?,
                exe_path: row.get(1)?,
                install_dir: row.get(2)?,
                appid: row.get(3)?,
            })
        },
    )
    .optional()
    .ok()
    .flatten()
}

fn steam_cache_enabled(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT value FROM settings WHERE key = 'enable_steam_achievements'",
        [],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .map(|v| v != "false" && v != "0")
    .unwrap_or(true)
}

/// Rolling hash of every watched file's mtime and size. Changes as soon as a
/// game writes an unlock, without parsing anything.
fn fingerprint(files: &[achievements::AchievementFile]) -> u64 {
    let mut hash: u64 = 1469598103934665603;
    for file in files {
        let Ok(meta) = std::fs::metadata(&file.path) else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        hash ^= modified ^ meta.len();
        hash = hash.wrapping_mul(1099511628211);
    }
    hash
}

/// Scans one game and records every achievement that flipped to unlocked.
/// Returns how many were newly unlocked.
pub fn scan_game(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    game_id: i64,
    notify: bool,
) -> usize {
    let (game, include_steam) = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let Some(game) = load_game(&conn, game_id) else {
            return 0;
        };
        (game, steam_cache_enabled(&conn))
    };

    if game.appid <= 0 || game.exe_path.starts_with("catalogue://") {
        return 0;
    }

    let unlocks = achievements::scan_local_unlocks(
        game.appid,
        Some(&game.exe_path),
        Some(&game.install_dir),
        include_steam,
    );
    if unlocks.is_empty() {
        return 0;
    }

    let mut newly: Vec<UnlockedAchievement> = Vec::new();
    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        for unlock in unlocks {
            let row: Option<(i64, String, String, Option<String>, Option<f64>)> = conn
                .query_row(
                    "SELECT id, title, description, icon_url, global_percent
                     FROM achievements
                     WHERE game_id = ?1 AND UPPER(api_name) = UPPER(?2) AND unlocked = 0",
                    params![game_id, unlock.name],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                        ))
                    },
                )
                .optional()
                .ok()
                .flatten();

            let Some((ach_id, title, description, icon_url, global_percent)) = row else {
                continue;
            };

            let updated = conn.execute(
                "UPDATE achievements
                 SET unlocked = 1, unlock_time = COALESCE(unlock_time, ?1)
                 WHERE id = ?2",
                params![unlock.unlock_time, ach_id],
            );
            if updated.is_ok() {
                newly.push(UnlockedAchievement {
                    api_name: unlock.name,
                    title,
                    description,
                    icon_url,
                    global_percent,
                    unlock_time: unlock.unlock_time,
                });
            }
        }
    }

    if newly.is_empty() {
        return 0;
    }

    let _ = app.emit(
        "achievements-updated",
        serde_json::json!({ "gameId": game_id }),
    );
    let _ = app.emit(
        "achievement-unlocked",
        serde_json::json!({
            "gameId": game_id,
            "gameTitle": game.title,
            "achievements": newly,
        }),
    );

    if notify {
        for item in &newly {
            watcher::show_achievement_toast(app, &game.title, &item.title, item.icon_url.as_deref());
        }
    }

    newly.len()
}

/// Anything earned while Kestrel was closed. Recorded silently: these are old
/// unlocks, so no popup storm on startup.
fn catch_up(app: &AppHandle, db: &Arc<Mutex<Connection>>) {
    let since = chrono::Utc::now().timestamp() - 30 * 86_400;
    let ids: Vec<i64> = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let mut collected: Vec<i64> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id FROM games
             WHERE appid IS NOT NULL
               AND last_played_at IS NOT NULL
               AND last_played_at > ?1
               AND exe_path NOT LIKE 'catalogue://%'
             ORDER BY last_played_at DESC
             LIMIT 12",
        ) {
            if let Ok(rows) = stmt.query_map([since], |row| row.get::<_, i64>(0)) {
                collected.extend(rows.flatten());
            }
        }
        collected
    };

    for id in ids {
        scan_game(app, db, id, false);
    }
}

pub fn start(app: AppHandle, db: Arc<Mutex<Connection>>) {
    std::thread::spawn(move || {
        // Let the window come up before touching save folders.
        std::thread::sleep(Duration::from_secs(4));
        catch_up(&app, &db);

        let mut seen: HashMap<i64, u64> = HashMap::new();

        loop {
            let running: Vec<RunningGame> = tracker::running_games();
            let ids: Vec<i64> = running.iter().map(|game| game.game_id).collect();
            seen.retain(|id, _| ids.contains(id));

            for game_id in ids {
                let files = {
                    let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                    let Some(game) = load_game(&conn, game_id) else {
                        continue;
                    };
                    if game.appid <= 0 {
                        continue;
                    }
                    let include_steam = steam_cache_enabled(&conn);
                    achievements::find_achievement_files(
                        game.appid,
                        Some(&game.exe_path),
                        Some(&game.install_dir),
                        include_steam,
                    )
                };

                let print = fingerprint(&files);
                if seen.get(&game_id) == Some(&print) {
                    continue;
                }
                seen.insert(game_id, print);
                scan_game(&app, &db, game_id, true);
            }

            std::thread::sleep(Duration::from_secs(2));
        }
    });
}
