//! Lightweight Discord Rich Presence client over Discord's local IPC pipe.
//! Zero external dependencies; sleeps on a Condvar when no game is running.

use std::io::{Read, Write};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension};

use crate::tracker;

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;

/// Discord Application ID baked at compile time from `.env` (`KESTREL_DISCORD_CLIENT_ID`).
const DISCORD_CLIENT_ID: Option<&str> = option_env!("KESTREL_DISCORD_CLIENT_ID");

static WAKE: OnceLock<(Mutex<bool>, Condvar)> = OnceLock::new();

fn wake_pair() -> &'static (Mutex<bool>, Condvar) {
    WAKE.get_or_init(|| (Mutex::new(false), Condvar::new()))
}

/// Wakes the Discord RPC worker immediately (e.g. when a game starts/stops or settings change).
pub fn refresh() {
    let (lock, cvar) = wake_pair();
    if let Ok(mut dirty) = lock.lock() {
        *dirty = true;
        cvar.notify_one();
    }
}

#[derive(Clone, PartialEq, Eq)]
struct ActivePresence {
    client_id: String,
    game_id: i64,
    title: String,
    cover_url: Option<String>,
    started_at: i64,
}

pub fn start(db: Arc<Mutex<Connection>>) {
    std::thread::spawn(move || {
        let mut conn_pipe: Option<IpcPipe> = None;
        let mut connected_client_id: Option<String> = None;
        let mut last_sent: Option<ActivePresence> = None;
        let mut nonce_counter: u64 = 1;

        loop {
            let desired = read_desired_presence(&db);

            match desired {
                Some(target) => {
                    // Re-handshake if the configured Discord Application ID changed.
                    if connected_client_id.as_deref() != Some(target.client_id.as_str()) {
                        if let Some(mut pipe) = conn_pipe.take() {
                            let _ = pipe.send_close();
                        }
                        connected_client_id = None;
                        last_sent = None;
                    }

                    if conn_pipe.is_none() {
                        if let Some(pipe) = IpcPipe::connect(&target.client_id) {
                            conn_pipe = Some(pipe);
                            connected_client_id = Some(target.client_id.clone());
                            last_sent = None;
                        }
                    }

                    if let Some(pipe) = conn_pipe.as_mut() {
                        if last_sent.as_ref() != Some(&target) {
                            nonce_counter += 1;
                            if pipe.set_activity(&target, nonce_counter).is_ok() {
                                last_sent = Some(target);
                            } else {
                                // Discord closed or pipe broke; reconnect on next tick.
                                conn_pipe = None;
                                connected_client_id = None;
                                last_sent = None;
                            }
                        }
                    }

                    wait_for_wake(Some(Duration::from_secs(5)));
                }
                None => {
                    if last_sent.is_some() {
                        if let Some(pipe) = conn_pipe.as_mut() {
                            nonce_counter += 1;
                            let _ = pipe.clear_activity(nonce_counter);
                        }
                        last_sent = None;
                    }
                    if let Some(mut pipe) = conn_pipe.take() {
                        let _ = pipe.send_close();
                    }
                    connected_client_id = None;

                    // Sleep until a game launches or Discord RPC settings change.
                    wait_for_wake(None);
                }
            }
        }
    });
}

fn wait_for_wake(timeout: Option<Duration>) {
    let (lock, cvar) = wake_pair();
    if let Ok(mut dirty) = lock.lock() {
        if *dirty {
            *dirty = false;
            return;
        }
        match timeout {
            Some(dur) => {
                let (guard, _) = cvar.wait_timeout(dirty, dur).unwrap_or_else(|e| e.into_inner());
                let mut g = guard;
                *g = false;
            }
            None => {
                while !*dirty {
                    dirty = cvar.wait(dirty).unwrap_or_else(|e| e.into_inner());
                }
                *dirty = false;
            }
        }
    }
}

fn read_desired_presence(db: &Arc<Mutex<Connection>>) -> Option<ActivePresence> {
    let running = tracker::running_games();
    // Pick the most recently started running game if multiple are open.
    let current = running.last()?;

    let conn = db.lock().unwrap_or_else(|e| e.into_inner());

    let enabled = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'discord_rpc_enabled'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .map(|v| v != "false" && v != "0")
        .unwrap_or(true);

    if !enabled {
        return None;
    }

    let client_id = DISCORD_CLIENT_ID
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;

    let (title, cover_url): (String, Option<String>) = conn
        .query_row(
            "SELECT title, cover_url FROM games WHERE id = ?1",
            [current.game_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;

    Some(ActivePresence {
        client_id,
        game_id: current.game_id,
        title,
        cover_url,
        started_at: current.started_at,
    })
}

struct IpcPipe {
    stream: PipeStream,
}

#[cfg(windows)]
type PipeStream = std::fs::File;

#[cfg(not(windows))]
type PipeStream = std::os::unix::net::UnixStream;

impl IpcPipe {
    fn connect(client_id: &str) -> Option<Self> {
        for idx in 0..10 {
            if let Some(stream) = open_pipe(idx) {
                let mut pipe = Self { stream };
                if pipe.handshake(client_id).is_ok() {
                    return Some(pipe);
                }
            }
        }
        None
    }

    fn handshake(&mut self, client_id: &str) -> std::io::Result<()> {
        let payload = serde_json::json!({
            "v": 1,
            "client_id": client_id,
        });
        self.write_frame(OP_HANDSHAKE, &payload.to_string())?;
        let _ = self.read_frame()?;
        Ok(())
    }

    fn set_activity(&mut self, presence: &ActivePresence, nonce: u64) -> std::io::Result<()> {
        let mut assets = serde_json::Map::new();
        if let Some(url) = presence
            .cover_url
            .as_deref()
            .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        {
            assets.insert("large_image".into(), serde_json::Value::String(url.to_string()));
        } else {
            assets.insert("large_image".into(), serde_json::Value::String("kestrel-icon".into()));
        }
        assets.insert(
            "large_text".into(),
            serde_json::Value::String(presence.title.clone()),
        );
        assets.insert(
            "small_image".into(),
            serde_json::Value::String("kestrel-icon".into()),
        );
        assets.insert(
            "small_text".into(),
            serde_json::Value::String("Kestrel".into()),
        );

        // status_display_type = 2 (DETAILS): member list shows "Playing <title>" (e.g. "Playing 007"),
        // while the profile card displays details ("007") + state ("with Kestrel") + elapsed timer.
        let payload = serde_json::json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": {
                    "type": 0,
                    "status_display_type": 2,
                    "details": presence.title,
                    "state": "with Kestrel",
                    "timestamps": {
                        "start": presence.started_at
                    },
                    "assets": assets
                }
            },
            "nonce": format!("kestrel-{nonce}")
        });

        self.write_frame(OP_FRAME, &payload.to_string())?;
        let _ = self.read_frame()?;
        Ok(())
    }

    fn clear_activity(&mut self, nonce: u64) -> std::io::Result<()> {
        let payload = serde_json::json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": serde_json::Value::Null
            },
            "nonce": format!("kestrel-clear-{nonce}")
        });
        self.write_frame(OP_FRAME, &payload.to_string())?;
        let _ = self.read_frame()?;
        Ok(())
    }

    fn send_close(&mut self) -> std::io::Result<()> {
        self.write_frame(OP_CLOSE, "{}")
    }

    fn write_frame(&mut self, opcode: u32, json: &str) -> std::io::Result<()> {
        let bytes = json.as_bytes();
        let mut header = [0u8; 8];
        header[0..4].copy_from_slice(&opcode.to_le_bytes());
        header[4..8].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
        self.stream.write_all(&header)?;
        self.stream.write_all(bytes)?;
        self.stream.flush()
    }

    fn read_frame(&mut self) -> std::io::Result<String> {
        let mut header = [0u8; 8];
        self.stream.read_exact(&mut header)?;
        let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        // Guard against malformed oversized frames.
        if len > 1024 * 1024 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Discord IPC frame too large",
            ));
        }
        let mut buf = vec![0u8; len];
        self.stream.read_exact(&mut buf)?;
        Ok(String::from_utf8_lossy(&buf).into_owned())
    }
}

#[cfg(windows)]
fn open_pipe(idx: u8) -> Option<PipeStream> {
    let path = format!(r"\\.\pipe\discord-ipc-{idx}");
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .ok()
}

#[cfg(not(windows))]
fn open_pipe(idx: u8) -> Option<PipeStream> {
    let dirs = [
        std::env::var("XDG_RUNTIME_DIR").ok(),
        std::env::var("TMPDIR").ok(),
        std::env::var("TMP").ok(),
        Some("/tmp".to_string()),
    ];
    for dir in dirs.into_iter().flatten() {
        let path = format!("{dir}/discord-ipc-{idx}");
        if let Ok(stream) = std::os::unix::net::UnixStream::connect(&path) {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
            return Some(stream);
        }
    }
    None
}
