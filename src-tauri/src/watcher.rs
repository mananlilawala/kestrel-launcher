//! Ultra-lightweight background game & achievement watcher + native 0-MB Win32 toast popup.
//! Runs even when the main WebView window is closed to the system tray.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter};

use crate::{process, unlockwatch};

#[derive(Clone)]
struct WatchedGame {
    id: i64,
    exe_name: String,
}

pub fn start(app: AppHandle, db: Arc<Mutex<Connection>>) {
    std::thread::spawn(move || {
        let mut active_external: HashMap<i64, i64> = HashMap::new();
        // Games Kestrel spawned itself, so their exit must not be double-counted.
        let mut managed_sessions: HashSet<i64> = HashSet::new();

        loop {
            let (games, track_external) = {
                let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                let track_external = conn
                    .query_row(
                        "SELECT value FROM settings WHERE key = 'track_external_playtime'",
                        [],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .ok()
                    .flatten()
                    .map(|v| v != "false" && v != "0")
                    .unwrap_or(true);

                let mut list = Vec::new();
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT id, exe_path
                     FROM games
                     WHERE exe_path NOT LIKE 'catalogue://%'
                       AND profile_id = (SELECT CAST(value AS INTEGER) FROM settings
                                         WHERE key = 'active_profile')",
                ) {
                    if let Ok(rows) = stmt.query_map([], |row| {
                        let exe_path: String = row.get(1)?;
                        let exe_name = Path::new(&exe_path)
                            .file_name()
                            .map(|n| n.to_string_lossy().to_lowercase())
                            .unwrap_or_default();
                        Ok(WatchedGame {
                            id: row.get(0)?,
                            exe_name,
                        })
                    }) {
                        for g in rows.flatten() {
                            if !g.exe_name.is_empty() {
                                list.push(g);
                            }
                        }
                    }
                }
                (list, track_external)
            };

            let running = process::snapshot_running_exes();
            let now = chrono::Utc::now().timestamp();

            for game in &games {
                let is_up = running.contains(&game.exe_name);

                if is_up {
                    let fresh = !active_external.contains_key(&game.id);
                    let started_at = *active_external.entry(game.id).or_insert(now);

                    if crate::tracker::is_managed(game.id) {
                        // Launched from Kestrel: tracker.rs owns this session.
                        managed_sessions.insert(game.id);
                    } else if fresh {
                        // Always publish the session so the launcher shows it as
                        // running with a Stop button, even when the game was
                        // started from the desktop. The tracking setting only
                        // decides whether playtime is written to the database.
                        if let Some(pid) = process::find_pid(&game.exe_name) {
                            crate::tracker::register(game.id, pid, started_at);
                        }
                        if track_external {
                            record_external_start(&app, &db, game.id, started_at);
                        } else {
                            let _ = app.emit(
                                "session-started",
                                serde_json::json!({
                                    "gameId": game.id,
                                    "startedAt": started_at,
                                    "external": true,
                                    "untracked": true
                                }),
                            );
                        }
                    }
                } else if let Some(started_at) = active_external.remove(&game.id) {
                    let managed = managed_sessions.remove(&game.id);
                    if managed {
                        // Already recorded by the launcher.
                    } else {
                        if track_external {
                            record_external_session(&app, &db, game.id, started_at, now);
                        }
                        crate::tracker::unregister(game.id);
                    }

                    // Catch unlocks written just before the game closed.
                    unlockwatch::scan_game(&app, &db, game.id, true);
                }
            }

            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

/// A tracked game appeared in the process list without Kestrel launching it.
fn record_external_start(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    game_id: i64,
    started_at: i64,
) {
    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        let _ = conn.execute(
            "UPDATE games SET last_played_at = ?1, play_count = play_count + 1 WHERE id = ?2",
            params![started_at, game_id],
        );
    }

    let _ = app.emit(
        "session-started",
        serde_json::json!({ "gameId": game_id, "startedAt": started_at, "external": true }),
    );
}

/// The outside-launched game exited: close out its session exactly like the
/// launcher's tracker does, so it shows up in recent sessions and playtime.
fn record_external_session(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    game_id: i64,
    started_at: i64,
    ended_at: i64,
) {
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
        serde_json::json!({ "gameId": game_id, "seconds": seconds, "external": true }),
    );
}

#[cfg(windows)]
fn play_unlock_sound() {
    static SOUND: &[u8] = include_bytes!("../resources/achievement.wav");
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
    unsafe {
        let _ = PlaySoundW(
            SOUND.as_ptr() as *const u16,
            std::ptr::null_mut(),
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
        );
    }
}

#[cfg(not(windows))]
fn play_unlock_sound() {}

fn toast_queue() -> &'static std::sync::mpsc::Sender<(AppHandle, String, String)> {
    use std::sync::{mpsc, OnceLock};

    static QUEUE: OnceLock<mpsc::Sender<(AppHandle, String, String)>> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let (sender, receiver) = mpsc::channel::<(AppHandle, String, String)>();
        std::thread::spawn(move || {
            while let Ok((app, game, title)) = receiver.recv() {
                play_unlock_sound();
                #[cfg(windows)]
                show_native_trophy_toast(&app, &game, &title);
                #[cfg(not(windows))]
                let _ = (&app, &game, &title);
            }
        });
        sender
    })
}

/// Queues one popup per unlock. Several at once play back to back instead of
/// stacking windows on top of each other or being dropped.
pub fn show_achievement_toast(
    app: &AppHandle,
    game_title: &str,
    ach_title: &str,
    _icon_url: Option<&str>,
) {
    let _ = toast_queue().send((app.clone(), game_title.to_string(), ach_title.to_string()));
}

/// Where the popup sits on screen, from Settings (`toast_position`).
fn toast_placement(app: &AppHandle) -> String {
    use tauri::Manager;

    if let Some(state) = app.try_state::<crate::AppState>() {
        if let Ok(conn) = state.db.lock() {
            if let Ok(value) = conn.query_row(
                "SELECT value FROM settings WHERE key = 'toast_position'",
                [],
                |row| row.get::<_, String>(0),
            ) {
                if !value.trim().is_empty() {
                    return value;
                }
            }
        }
    }

    "top-right".to_string()
}

#[cfg(windows)]
const TOAST_W: i32 = 372;
#[cfg(windows)]
const TOAST_H: i32 = 92;

/// Top-left corner for one of the six anchor positions, keeping a margin from
/// the screen edge so the card never touches the taskbar.
#[cfg(windows)]
fn toast_origin(placement: &str) -> (i32, i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
    };

    let (screen_w, screen_h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    let margin = 24;
    let left = margin;
    let right = (screen_w - TOAST_W - margin).max(margin);
    let center = ((screen_w - TOAST_W) / 2).max(margin);
    let top = margin;
    let bottom = (screen_h - TOAST_H - margin).max(margin);

    match placement {
        "top-left" => (left, top),
        "top-center" => (center, top),
        "bottom-left" => (left, bottom),
        "bottom-center" => (center, bottom),
        "bottom-right" => (right, bottom),
        _ => (right, top),
    }
}

/// PlayStation-style trophy card: dark rounded panel, gold trophy medallion,
/// "TROPHY EARNED" kicker, achievement name and the game underneath.
#[cfg(windows)]
fn show_native_trophy_toast(app: &AppHandle, game_title: &str, ach_title: &str) {
    use std::cell::RefCell;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, CreateFontW, CreatePen, CreateRoundRectRgn, CreateSolidBrush, DeleteObject,
        DrawTextW, EndPaint, FillRect, RoundRect, SelectObject, SetBkMode, SetTextColor,
        SetWindowRgn, UpdateWindow, CLEARTYPE_QUALITY, PAINTSTRUCT, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET,
        DEFAULT_PITCH, DT_END_ELLIPSIS, DT_LEFT, DT_SINGLELINE, OUT_DEFAULT_PRECIS, PS_SOLID,
        FW_BOLD, FW_NORMAL, TRANSPARENT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer,
        PostQuitMessage, RegisterClassW, SetTimer, ShowWindow, TranslateMessage, CS_HREDRAW,
        CS_VREDRAW, MSG, SW_SHOWNOACTIVATE, WM_DESTROY, WM_PAINT, WM_TIMER, WNDCLASSW,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    struct ToastText {
        game: Vec<u16>,
        title: Vec<u16>,
    }

    thread_local! {
        static TOAST_DATA: RefCell<Option<ToastText>> = const { RefCell::new(None) };
    }

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_PAINT => {
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                let hdc = BeginPaint(hwnd, &mut ps);
                let font_face = to_wide("Segoe UI");

                // Card background #0f0f14 with a gold hairline on top.
                let bg = CreateSolidBrush(0x00140F0F);
                let full = RECT {
                    left: 0,
                    top: 0,
                    right: TOAST_W,
                    bottom: TOAST_H,
                };
                FillRect(hdc, &full, bg);
                DeleteObject(bg as _);

                let gold_stripe = CreateSolidBrush(0x0074C2E0);
                let stripe = RECT {
                    left: 0,
                    top: 0,
                    right: TOAST_W,
                    bottom: 2,
                };
                FillRect(hdc, &stripe, gold_stripe);
                DeleteObject(gold_stripe as _);

                // Trophy medallion.
                let medal_bg = CreateSolidBrush(0x0020161A);
                let medal_pen = CreatePen(PS_SOLID, 1, 0x002E5A6B);
                let old_pen = SelectObject(hdc, medal_pen as _);
                let old_brush = SelectObject(hdc, medal_bg as _);
                RoundRect(hdc, 16, 18, 72, 74, 18, 18);
                SelectObject(hdc, old_pen);
                SelectObject(hdc, old_brush);
                DeleteObject(medal_pen as _);
                DeleteObject(medal_bg as _);

                // Gold trophy: cup, stem and base.
                let gold = CreateSolidBrush(0x0074C2E0);
                let gold_pen = CreatePen(PS_SOLID, 1, 0x0074C2E0);
                let old_pen = SelectObject(hdc, gold_pen as _);
                let old_brush = SelectObject(hdc, gold as _);
                RoundRect(hdc, 32, 27, 56, 49, 12, 12);
                SelectObject(hdc, old_pen);
                SelectObject(hdc, old_brush);
                DeleteObject(gold_pen as _);

                let stem = RECT {
                    left: 41,
                    top: 48,
                    right: 47,
                    bottom: 56,
                };
                FillRect(hdc, &stem, gold);
                let base = RECT {
                    left: 36,
                    top: 56,
                    right: 52,
                    bottom: 62,
                };
                FillRect(hdc, &base, gold);
                DeleteObject(gold as _);

                SetBkMode(hdc, TRANSPARENT as i32);

                // "TROPHY EARNED" kicker.
                let kicker_font = CreateFontW(
                    12,
                    0,
                    0,
                    0,
                    FW_BOLD as i32,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as u32,
                    OUT_DEFAULT_PRECIS as u32,
                    CLIP_DEFAULT_PRECIS as u32,
                    CLEARTYPE_QUALITY as u32,
                    DEFAULT_PITCH as u32,
                    font_face.as_ptr(),
                );
                let previous = SelectObject(hdc, kicker_font as _);
                SetTextColor(hdc, 0x0074C2E0);
                let mut kicker = to_wide("TROPHY EARNED");
                let mut kicker_rect = RECT {
                    left: 86,
                    top: 18,
                    right: TOAST_W - 18,
                    bottom: 34,
                };
                DrawTextW(
                    hdc,
                    kicker.as_mut_ptr(),
                    (kicker.len().saturating_sub(1)) as i32,
                    &mut kicker_rect,
                    DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS,
                );
                SelectObject(hdc, previous);
                DeleteObject(kicker_font as _);

                TOAST_DATA.with(|cell| {
                    let borrowed = cell.borrow();
                    let Some(data) = borrowed.as_ref() else {
                        return;
                    };

                    let title_font = CreateFontW(
                        20,
                        0,
                        0,
                        0,
                        FW_BOLD as i32,
                        0,
                        0,
                        0,
                        DEFAULT_CHARSET as u32,
                        OUT_DEFAULT_PRECIS as u32,
                        CLIP_DEFAULT_PRECIS as u32,
                        CLEARTYPE_QUALITY as u32,
                        DEFAULT_PITCH as u32,
                        font_face.as_ptr(),
                    );
                    let previous = SelectObject(hdc, title_font as _);
                    SetTextColor(hdc, 0x00F7F3F3);
                    let mut title_rect = RECT {
                        left: 86,
                        top: 36,
                        right: TOAST_W - 18,
                        bottom: 62,
                    };
                    DrawTextW(
                        hdc,
                        data.title.as_ptr(),
                        (data.title.len().saturating_sub(1)) as i32,
                        &mut title_rect,
                        DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS,
                    );
                    SelectObject(hdc, previous);
                    DeleteObject(title_font as _);

                    let game_font = CreateFontW(
                        13,
                        0,
                        0,
                        0,
                        FW_NORMAL as i32,
                        0,
                        0,
                        0,
                        DEFAULT_CHARSET as u32,
                        OUT_DEFAULT_PRECIS as u32,
                        CLIP_DEFAULT_PRECIS as u32,
                        CLEARTYPE_QUALITY as u32,
                        DEFAULT_PITCH as u32,
                        font_face.as_ptr(),
                    );
                    let previous = SelectObject(hdc, game_font as _);
                    SetTextColor(hdc, 0x00998B8B);
                    let mut game_rect = RECT {
                        left: 86,
                        top: 62,
                        right: TOAST_W - 18,
                        bottom: 80,
                    };
                    DrawTextW(
                        hdc,
                        data.game.as_ptr(),
                        (data.game.len().saturating_sub(1)) as i32,
                        &mut game_rect,
                        DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS,
                    );
                    SelectObject(hdc, previous);
                    DeleteObject(game_font as _);
                });

                EndPaint(hwnd, &ps);
                0
            }
            WM_TIMER => {
                KillTimer(hwnd, 1);
                DestroyWindow(hwnd);
                0
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    TOAST_DATA.with(|cell| {
        *cell.borrow_mut() = Some(ToastText {
            game: to_wide(game_title),
            title: to_wide(ach_title),
        });
    });

    let (x, y) = toast_origin(&toast_placement(app));

    unsafe {
        let hinstance = GetModuleHandleW(null());
        let class_name = to_wide("KestrelAchToastClass");

        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: null_mut(),
            hCursor: null_mut(),
            hbrBackground: null_mut(),
            lpszMenuName: null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);

        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class_name.as_ptr(),
            to_wide("Trophy earned").as_ptr(),
            WS_POPUP,
            x,
            y,
            TOAST_W,
            TOAST_H,
            null_mut(),
            null_mut(),
            hinstance,
            null(),
        );

        if hwnd.is_null() {
            return;
        }

        // Rounded corners instead of a square popup.
        let region = CreateRoundRectRgn(0, 0, TOAST_W + 1, TOAST_H + 1, 18, 18);
        if !region.is_null() {
            SetWindowRgn(hwnd, region, 1);
        }

        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        UpdateWindow(hwnd);
        SetTimer(hwnd, 1, 5200, None);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
