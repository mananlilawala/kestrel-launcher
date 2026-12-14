//! Kestrel In-Game Overlay (Alt + K) and zero-dependency PNG screenshot capture.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::tracker;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayState {
    pub game_id: Option<i64>,
    pub game_title: Option<String>,
    pub started_at: Option<i64>,
    pub unlocked_count: i64,
    pub total_count: i64,
}

pub fn get_state(db: &Arc<Mutex<Connection>>) -> OverlayState {
    let running = tracker::running_games();
    let Some(current) = running.last() else {
        return OverlayState {
            game_id: None,
            game_title: None,
            started_at: None,
            unlocked_count: 0,
            total_count: 0,
        };
    };

    let conn = db.lock().unwrap_or_else(|e| e.into_inner());
    let row: Option<(String, i64, i64)> = conn
        .query_row(
            "SELECT g.title,
                    (SELECT COUNT(*) FROM achievements a WHERE a.game_id = g.id AND a.unlocked = 1),
                    (SELECT COUNT(*) FROM achievements a WHERE a.game_id = g.id)
             FROM games g WHERE g.id = ?1",
            [current.game_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();

    match row {
        Some((title, unlocked, total)) => OverlayState {
            game_id: Some(current.game_id),
            game_title: Some(title),
            started_at: Some(current.started_at),
            unlocked_count: unlocked,
            total_count: total,
        },
        None => OverlayState {
            game_id: Some(current.game_id),
            game_title: None,
            started_at: Some(current.started_at),
            unlocked_count: 0,
            total_count: 0,
        },
    }
}

pub fn toggle(app: &AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("overlay") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            let _ = win.hide();
            return Ok(false);
        } else {
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("overlay-toggled", true);
            return Ok(true);
        }
    }

    let win = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("index.html?overlay=1".into()))
        .title("Kestrel Overlay")
        .inner_size(400.0, 260.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .build()
        .map_err(|e| format!("Could not open overlay: {e}"))?;

    let _ = win.set_focus();
    Ok(true)
}

#[cfg(windows)]
pub fn start_hotkey_listener(app: AppHandle) {
    std::thread::spawn(move || unsafe {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_ALT};
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

        // Alt + K (0x4B)
        if RegisterHotKey(std::ptr::null_mut(), 1, MOD_ALT, 0x4B) == 0 {
            return;
        }

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            if msg.message == WM_HOTKEY && msg.wParam == 1 {
                let _ = toggle(&app);
            }
        }

        UnregisterHotKey(std::ptr::null_mut(), 1);
    });
}

#[cfg(not(windows))]
pub fn start_hotkey_listener(_app: AppHandle) {}

#[cfg(windows)]
pub fn capture_screenshot(db: &Arc<Mutex<Connection>>) -> Result<String, String> {
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        SRCCOPY,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    let state = get_state(db);
    let folder_name = state
        .game_title
        .as_deref()
        .unwrap_or("Desktop")
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' })
        .collect::<String>()
        .trim()
        .to_string();

    let base_dir = std::env::var("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("Pictures")
        .join("Kestrel")
        .join("Screenshots")
        .join(if folder_name.is_empty() { "Desktop" } else { &folder_name });

    std::fs::create_dir_all(&base_dir).map_err(|e| format!("Cannot create folder: {e}"))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let out_path = base_dir.join(format!("kestrel-{stamp}.png"));

    let (width, height, rgba) = unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w <= 0 || h <= 0 {
            return Err("Could not read screen dimensions.".into());
        }

        let hdc_screen = GetDC(std::ptr::null_mut());
        let hdc_mem = CreateCompatibleDC(hdc_screen);
        let hbm = CreateCompatibleBitmap(hdc_screen, w, h);
        let old = SelectObject(hdc_mem, hbm);

        BitBlt(hdc_mem, 0, 0, w, h, hdc_screen, 0, 0, SRCCOPY);

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = w;
        bmi.bmiHeader.biHeight = -h; // top-down
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        GetDIBits(
            hdc_mem,
            hbm,
            0,
            h as u32,
            buf.as_mut_ptr() as *mut _,
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(hdc_mem, old);
        DeleteObject(hbm);
        DeleteDC(hdc_mem);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);

        // Convert BGRA -> RGBA
        for px in buf.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }
        (w as u32, h as u32, buf)
    };

    write_uncompressed_png(&out_path, width, height, &rgba)
        .map_err(|e| format!("Failed to save screenshot: {e}"))?;

    Ok(out_path.to_string_lossy().to_string())
}

#[cfg(not(windows))]
pub fn capture_screenshot(_db: &Arc<Mutex<Connection>>) -> Result<String, String> {
    Err("Screenshot capture is currently supported on Windows.".into())
}

/// Minimal zero-dependency PNG writer using stored DEFLATE blocks.
fn write_uncompressed_png(path: &PathBuf, width: u32, height: u32, rgba: &[u8]) -> std::io::Result<()> {
    let row_bytes = (width as usize) * 4 + 1;
    let mut raw = Vec::with_capacity(row_bytes * (height as usize));
    for y in 0..(height as usize) {
        raw.push(0); // filter type 0 (None)
        let start = y * (width as usize) * 4;
        raw.extend_from_slice(&rgba[start..start + (width as usize) * 4]);
    }

    // Zlib stream with stored DEFLATE blocks (max 65535 bytes per block)
    let mut zlib = Vec::with_capacity(raw.len() + 64);
    zlib.push(0x78);
    zlib.push(0x01);
    let mut offset = 0;
    while offset < raw.len() {
        let end = (offset + 65535).min(raw.len());
        let is_last = if end == raw.len() { 1u8 } else { 0u8 };
        let len = (end - offset) as u16;
        zlib.push(is_last);
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw[offset..end]);
        offset = end;
    }
    let adler = adler32(&raw);
    zlib.extend_from_slice(&adler.to_be_bytes());

    let mut out = Vec::with_capacity(zlib.len() + 64);
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    push_chunk(&mut out, b"IHDR", &ihdr);
    push_chunk(&mut out, b"IDAT", &zlib);
    push_chunk(&mut out, b"IEND", &[]);

    std::fs::write(path, out)
}

fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_buf = Vec::with_capacity(4 + data.len());
    crc_buf.extend_from_slice(kind);
    crc_buf.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_buf).to_be_bytes());
}

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}
