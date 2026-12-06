use std::collections::HashSet;
use std::path::Path;
use std::process::{Child, Command};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use rusqlite::{params, Connection};
use tauri::{AppHandle, Emitter};

/// Games Kestrel spawned itself. The background watcher uses this to avoid
/// recording a second session for a launch this module already times.
fn managed() -> &'static Mutex<HashSet<i64>> {
    static MANAGED: OnceLock<Mutex<HashSet<i64>>> = OnceLock::new();
    MANAGED.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn is_managed(game_id: i64) -> bool {
    managed()
        .lock()
        .map(|set| set.contains(&game_id))
        .unwrap_or(false)
}

fn set_managed(game_id: i64, value: bool) {
    if let Ok(mut set) = managed().lock() {
        if value {
            set.insert(game_id);
        } else {
            set.remove(&game_id);
        }
    }
}

/// Starts a game and monitors it until the last matching process exits.
/// Playtime is measured here for launches from Kestrel; the watcher covers the rest.
pub fn start(
    app: AppHandle,
    db: Arc<Mutex<Connection>>,
    game_id: i64,
    exe: String,
    work_dir: String,
) -> Result<(), String> {
    let mut cmd = Command::new(&exe);
    if !work_dir.is_empty() {
        cmd.current_dir(&work_dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: keeps a stray console from flashing for GUI apps.
        cmd.creation_flags(0x0800_0000);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Could not start the game: {e}"))?;

    set_managed(game_id, true);

    let exe_name = Path::new(&exe)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    let started_at = chrono::Utc::now().timestamp();
    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let _ = conn.execute(
            "UPDATE games SET last_played_at = ?1, play_count = play_count + 1 WHERE id = ?2",
            params![started_at, game_id],
        );
    }

    let _ = app.emit(
        "session-started",
        serde_json::json!({ "gameId": game_id, "startedAt": started_at }),
    );

    let handle = app.clone();
    std::thread::spawn(move || {
        monitor(child, exe_name, exe, work_dir, db, handle, game_id, started_at);
    });

    Ok(())
}

fn monitor(
    mut child: Child,
    exe_name: String,
    exe_path: String,
    work_dir: String,
    db: Arc<Mutex<Connection>>,
    app: AppHandle,
    game_id: i64,
    started_at: i64,
) {
    // Poll cheaply: 3s ticks, and only while this session is alive.
    let mut tick = 0u32;
    loop {
        std::thread::sleep(Duration::from_secs(3));
        tick += 1;
        if tick % 2 == 0 {
            sync_local_during_session(&db, &app, game_id, &exe_path, &work_dir);
        }
        match child.try_wait() {
            Ok(Some(_)) => {
                // Some games relaunch themselves or spawn a second process.
                std::thread::sleep(Duration::from_secs(2));
                if crate::process::is_running(&exe_name) {
                    continue;
                }
                break;
            }
            Ok(None) => {}
            Err(_) => break,
        }
    }

    sync_local_during_session(&db, &app, game_id, &exe_path, &work_dir);

    let ended_at = chrono::Utc::now().timestamp();
    let seconds = (ended_at - started_at).max(1);

    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let _ = conn.execute(
            "UPDATE games SET total_seconds = total_seconds + ?1 WHERE id = ?2",
            params![seconds, game_id],
        );
        let _ = conn.execute(
            "INSERT INTO sessions (game_id, started_at, ended_at, seconds) VALUES (?1, ?2, ?3, ?4)",
            params![game_id, started_at, ended_at, seconds],
        );
    }

    let _ = app.emit(
        "session-ended",
        serde_json::json!({ "gameId": game_id, "seconds": seconds }),
    );

    // Hand the game back to the watcher for the next (possibly external) launch.
    set_managed(game_id, false);
}

fn sync_local_during_session(
    db: &Arc<Mutex<Connection>>,
    app: &AppHandle,
    game_id: i64,
    exe_path: &str,
    work_dir: &str,
) {
    let (appid, include_steam) = {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let appid: Option<i64> = conn
            .query_row("SELECT appid FROM games WHERE id = ?1", [game_id], |row| {
                row.get(0)
            })
            .ok()
            .flatten();
        let include_steam = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'enable_steam_achievements'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .map(|v| v != "false" && v != "0")
            .unwrap_or(true);
        (appid, include_steam)
    };

    let Some(appid) = appid else {
        return;
    };

    let unlocks = crate::achievements::scan_local_unlocks(
        appid,
        Some(exe_path),
        Some(work_dir),
        include_steam,
    );
    if unlocks.is_empty() {
        return;
    }

    let mut changed = false;
    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        for u in unlocks {
            if let Ok(updated) = conn.execute(
                "UPDATE achievements
                 SET unlocked = 1, unlock_time = COALESCE(unlock_time, ?1)
                 WHERE game_id = ?2 AND UPPER(api_name) = UPPER(?3) AND unlocked = 0",
                params![u.unlock_time, game_id, u.name],
            ) {
                if updated > 0 {
                    changed = true;
                }
            }
        }
    }

    if changed {
        let _ = app.emit(
            "achievements-updated",
            serde_json::json!({ "gameId": game_id }),
        );
    }
}
