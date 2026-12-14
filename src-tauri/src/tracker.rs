use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Child, Command};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use rusqlite::{params, Connection};
use tauri::{AppHandle, Emitter};

use crate::models::RunningGame;
use crate::process;

/// Games Kestrel spawned itself. The background watcher uses this to avoid
/// recording a second session for a launch this module already times.
fn managed() -> &'static Mutex<HashSet<i64>> {
    static MANAGED: OnceLock<Mutex<HashSet<i64>>> = OnceLock::new();
    MANAGED.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Every game currently known to be running, Kestrel-launched or not, so the UI
/// can offer Stop and the unlock watcher knows what to scan.
fn registry() -> &'static Mutex<HashMap<i64, RunningEntry>> {
    static RUNNING: OnceLock<Mutex<HashMap<i64, RunningEntry>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashMap::new()))
}

struct RunningEntry {
    pid: u32,
    started_at: i64,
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

pub fn register(game_id: i64, pid: u32, started_at: i64) {
    if let Ok(mut map) = registry().lock() {
        map.insert(game_id, RunningEntry { pid, started_at });
    }
    crate::discord_rpc::refresh();
}

pub fn unregister(game_id: i64) {
    if let Ok(mut map) = registry().lock() {
        map.remove(&game_id);
    }
    crate::discord_rpc::refresh();
}

pub fn running_games() -> Vec<RunningGame> {
    let mut out: Vec<RunningGame> = registry()
        .lock()
        .map(|map| {
            map.iter()
                .map(|(id, entry)| RunningGame {
                    game_id: *id,
                    started_at: entry.started_at,
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by_key(|game| game.started_at);
    out
}

/// Ends the tracked process. The monitor thread (or the watcher) finalizes the
/// session right after the process disappears, so playtime is still recorded.
pub fn stop(game_id: i64) -> Result<(), String> {
    let pid = registry()
        .lock()
        .ok()
        .and_then(|map| map.get(&game_id).map(|entry| entry.pid));

    let Some(pid) = pid else {
        return Err("That game is not running under Kestrel.".into());
    };

    if process::terminate_pid(pid) {
        Ok(())
    } else {
        Err("Kestrel could not stop that process (it may have already exited).".into())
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
    register(game_id, child.id(), started_at);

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
        monitor(child, exe_name, db, handle, game_id, started_at);
    });

    Ok(())
}

fn monitor(
    mut child: Child,
    exe_name: String,
    db: Arc<Mutex<Connection>>,
    app: AppHandle,
    game_id: i64,
    started_at: i64,
) {
    // Poll cheaply: 3s ticks, and only while this session is alive.
    loop {
        std::thread::sleep(Duration::from_secs(3));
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

    unregister(game_id);
    // Hand the game back to the watcher for the next (possibly external) launch.
    set_managed(game_id, false);
}
