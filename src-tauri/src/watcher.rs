//! Ultra-lightweight background game & achievement watcher + native 0-MB Win32 toast popup.
//! Runs even when the main WebView window is closed to the system tray.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter};

use crate::{achievements, process};

#[derive(Clone)]
struct WatchedGame {
    id: i64,
    title: String,
    exe_path: String,
    exe_name: String,
    install_dir: String,
    appid: i64,
}

pub fn start(app: AppHandle, db: Arc<Mutex<Connection>>) {
    std::thread::spawn(move || {
        let mut active_external: HashMap<i64, i64> = HashMap::new();
        // Games Kestrel spawned itself, so their exit must not be double-counted.
        let mut managed_sessions: HashSet<i64> = HashSet::new();
        let mut last_scan: HashMap<i64, std::time::Instant> = HashMap::new();

        loop {
            let (games, include_steam, track_external) = {
                let conn = db.lock().unwrap_or_else(|e| e.into_inner());
                let include_steam = conn
                    .query_row(
                        "SELECT value FROM settings WHERE key = 'enable_steam_achievements'",
                        [],
                        |row| row.get::<_, String>(0),
                    )
                    .ok()
                    .map(|v| v != "false" && v != "0")
                    .unwrap_or(true);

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
                    "SELECT id, title, exe_path, install_dir, appid
                     FROM games
                     WHERE exe_path NOT LIKE 'catalogue://%'
                       AND profile_id = (SELECT CAST(value AS INTEGER) FROM settings
                                         WHERE key = 'active_profile')",
                ) {
                    if let Ok(rows) = stmt.query_map([], |row| {
                        let exe_path: String = row.get(2)?;
                        let exe_name = Path::new(&exe_path)
                            .file_name()
                            .map(|n| n.to_string_lossy().to_lowercase())
                            .unwrap_or_default();
                        Ok(WatchedGame {
                            id: row.get(0)?,
                            title: row.get(1)?,
                            exe_path,
                            exe_name,
                            install_dir: row.get(3)?,
                            appid: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
                        })
                    }) {
                        for g in rows.flatten() {
                            if !g.exe_name.is_empty() {
                                list.push(g);
                            }
                        }
                    }
                }
                (list, include_steam, track_external)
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
                    } else if track_external && fresh {
                        record_external_start(&app, &db, game.id, started_at);
                    }

                    // Unlock scans touch disk, so throttle them per running game.
                    let due = last_scan
                        .get(&game.id)
                        .map(|at| at.elapsed() >= Duration::from_secs(45))
                        .unwrap_or(true);
                    if game.appid > 0 && due {
                        last_scan.insert(game.id, std::time::Instant::now());
                        check_game_unlocks(&app, &db, game, include_steam);
                    }
                } else if let Some(started_at) = active_external.remove(&game.id) {
                    last_scan.remove(&game.id);

                    if managed_sessions.remove(&game.id) {
                        // Already recorded by the launcher.
                    } else if track_external {
                        record_external_session(&app, &db, game.id, started_at, now);
                    }

                    if game.appid > 0 {
                        check_game_unlocks(&app, &db, game, include_steam);
                    }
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

fn check_game_unlocks(
    app: &AppHandle,
    db: &Arc<Mutex<Connection>>,
    game: &WatchedGame,
    include_steam: bool,
) {
    let unlocks = achievements::scan_local_unlocks(
        game.appid,
        Some(&game.exe_path),
        Some(&game.install_dir),
        include_steam,
    );
    if unlocks.is_empty() {
        return;
    }

    let mut newly_unlocked: Vec<(String, Option<String>)> = Vec::new();
    {
        let conn = db.lock().unwrap_or_else(|e| e.into_inner());
        for u in unlocks {
            let row: Option<(i64, String, Option<String>)> = conn
                .query_row(
                    "SELECT id, title, icon_url FROM achievements
                     WHERE game_id = ?1 AND UPPER(api_name) = UPPER(?2) AND unlocked = 0",
                    params![game.id, u.name],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok();

            if let Some((ach_id, ach_title, icon_url)) = row {
                if conn
                    .execute(
                        "UPDATE achievements SET unlocked = 1, unlock_time = COALESCE(unlock_time, ?1) WHERE id = ?2",
                        params![u.unlock_time, ach_id],
                    )
                    .is_ok()
                {
                    newly_unlocked.push((ach_title, icon_url));
                }
            }
        }
    }

    if !newly_unlocked.is_empty() {
        let _ = app.emit(
            "achievements-updated",
            serde_json::json!({ "gameId": game.id }),
        );
        if let Some((ach_title, icon_url)) = newly_unlocked.into_iter().next() {
            show_achievement_toast(app, &game.title, &ach_title, icon_url.as_deref());
        }
    }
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

pub fn show_achievement_toast(
    _app: &AppHandle,
    game_title: &str,
    ach_title: &str,
    _icon_url: Option<&str>,
) {
    play_unlock_sound();

    #[cfg(windows)]
    {
        let kicker = format!("ACHIEVEMENT UNLOCKED · {}", game_title.to_uppercase());
        let title = ach_title.to_string();
        std::thread::spawn(move || {
            show_native_win32_toast(&kicker, &title);
        });
    }
}

#[cfg(windows)]
fn show_native_win32_toast(kicker: &str, title: &str) {
    use std::cell::RefCell;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, CreateFontW, CreatePen, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint,
        FillRect, RoundRect, SelectObject, SetBkMode, SetTextColor, UpdateWindow, CLEARTYPE_QUALITY,
        CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DT_END_ELLIPSIS, DT_LEFT,
        DT_SINGLELINE, DT_VCENTER, FW_BOLD, FW_SEMIBOLD, OUT_DEFAULT_PRECIS, PAINTSTRUCT,
        PS_SOLID, TRANSPARENT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer,
        PostQuitMessage, RegisterClassW, SetTimer, ShowWindow, TranslateMessage,
        CS_HREDRAW, CS_VREDRAW, MSG, SW_SHOWNOACTIVATE, WM_DESTROY, WM_PAINT, WM_TIMER,
        WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    struct ToastText {
        kicker: Vec<u16>,
        title: Vec<u16>,
    }

    thread_local! {
        static TOAST_DATA: RefCell<Option<ToastText>> = const { RefCell::new(None) };
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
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

                // Background #111116 (COLORREF is 0x00BBGGRR)
                let bg_brush = CreateSolidBrush(0x00161111);
                let rect = RECT {
                    left: 0,
                    top: 0,
                    right: 370,
                    bottom: 84,
                };
                FillRect(hdc, &rect, bg_brush);

                // Subtle periwinkle border #9e9eff -> BGR 0x00ff9e9e
                let border_pen = CreatePen(PS_SOLID, 1, 0x00FF9E9E);
                let old_pen = SelectObject(hdc, border_pen as _);
                let old_brush = SelectObject(hdc, bg_brush as _);
                RoundRect(hdc, 0, 0, 370, 84, 14, 14);
                SelectObject(hdc, old_pen);
                SelectObject(hdc, old_brush);
                DeleteObject(border_pen as _);
                DeleteObject(bg_brush as _);

                // Trophy badge box (#222234 -> BGR 0x00342222)
                let badge_brush = CreateSolidBrush(0x00342222);
                let badge_pen = CreatePen(PS_SOLID, 1, 0x00604040);
                let op = SelectObject(hdc, badge_pen as _);
                let ob = SelectObject(hdc, badge_brush as _);
                RoundRect(hdc, 14, 17, 64, 67, 10, 10);
                SelectObject(hdc, op);
                SelectObject(hdc, ob);
                DeleteObject(badge_pen as _);
                DeleteObject(badge_brush as _);

                SetBkMode(hdc, TRANSPARENT as i32);

                let font_face = to_wide("Segoe UI");

                // Star/trophy glyph in badge
                let star_font = CreateFontW(
                    24,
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
                let old_f = SelectObject(hdc, star_font as _);
                SetTextColor(hdc, 0x00FF9E9E);
                let mut star = to_wide("★");
                let mut badge_rc = RECT {
                    left: 14,
                    top: 17,
                    right: 64,
                    bottom: 67,
                };
                DrawTextW(
                    hdc,
                    star.as_mut_ptr(),
                    1,
                    &mut badge_rc,
                    DT_SINGLELINE | DT_VCENTER | 0x0000_0001, // DT_CENTER
                );
                SelectObject(hdc, old_f);
                DeleteObject(star_font as _);

                TOAST_DATA.with(|cell| {
                    if let Some(data) = cell.borrow().as_ref() {
                        // Kicker text
                        let kicker_font = CreateFontW(
                            13,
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
                        let of1 = SelectObject(hdc, kicker_font as _);
                        SetTextColor(hdc, 0x00FF9E9E);
                        let mut k_rc = RECT {
                            left: 78,
                            top: 18,
                            right: 354,
                            bottom: 38,
                        };
                        DrawTextW(
                            hdc,
                            data.kicker.as_ptr(),
                            (data.kicker.len().saturating_sub(1)) as i32,
                            &mut k_rc,
                            DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS,
                        );
                        SelectObject(hdc, of1);
                        DeleteObject(kicker_font as _);

                        // Title text (#ececee -> BGR 0x00eeecec)
                        let title_font = CreateFontW(
                            19,
                            0,
                            0,
                            0,
                            FW_SEMIBOLD as i32,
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
                        let of2 = SelectObject(hdc, title_font as _);
                        SetTextColor(hdc, 0x00EEECEC);
                        let mut t_rc = RECT {
                            left: 78,
                            top: 39,
                            right: 354,
                            bottom: 66,
                        };
                        DrawTextW(
                            hdc,
                            data.title.as_ptr(),
                            (data.title.len().saturating_sub(1)) as i32,
                            &mut t_rc,
                            DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS,
                        );
                        SelectObject(hdc, of2);
                        DeleteObject(title_font as _);
                    }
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
            kicker: to_wide(kicker),
            title: to_wide(title),
        });
    });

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
            to_wide("Achievement Unlocked").as_ptr(),
            WS_POPUP,
            24,
            24,
            370,
            84,
            null_mut(),
            null_mut(),
            hinstance,
            null(),
        );

        if hwnd.is_null() {
            return;
        }

        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        UpdateWindow(hwnd);
        SetTimer(hwnd, 1, 4500, None);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
