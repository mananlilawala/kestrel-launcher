mod achievements;
mod catalogue;
mod commands;
mod db;
mod discord_rpc;
mod downloads;
mod hardware;
mod hltb;
mod hosts;
mod models;
mod overlay;
mod process;
mod scanner;
mod sgdb;
mod tracker;
mod unlockwatch;
mod watcher;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WebviewWindowBuilder, WindowEvent};

pub struct AppState {
    pub db: Arc<Mutex<rusqlite::Connection>>,
}

static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

fn open_or_focus_main(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    if let Some(cfg) = app.config().app.windows.first() {
        if let Ok(win) = WebviewWindowBuilder::from_config(app, cfg).and_then(|b| b.build()) {
            let _ = win.set_focus();
        }
    }
}

#[cfg(windows)]
mod win_single {
    use std::ffi::c_void;
    pub type Handle = *mut c_void;
    pub const INVALID_HANDLE: Handle = -1isize as Handle;
    pub const ERROR_ALREADY_EXISTS: u32 = 183;
    pub const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn CreateMutexW(lpMutexAttributes: *const c_void, bInitialOwner: i32, lpName: *const u16) -> Handle;
        pub fn GetLastError() -> u32;
        pub fn CloseHandle(hObject: Handle) -> i32;
        pub fn CreateNamedPipeW(
            lpName: *const u16,
            dwOpenMode: u32,
            dwPipeMode: u32,
            nMaxInstances: u32,
            nOutBufferSize: u32,
            nInBufferSize: u32,
            nDefaultTimeOut: u32,
            lpSecurityAttributes: *const c_void,
        ) -> Handle;
        pub fn ConnectNamedPipe(hNamedPipe: Handle, lpOverlapped: *mut c_void) -> i32;
        pub fn DisconnectNamedPipe(hNamedPipe: Handle) -> i32;
    }
}

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
struct SingleInstanceGuard(win_single::Handle);

#[cfg(windows)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { win_single::CloseHandle(self.0) };
        }
    }
}

#[cfg(windows)]
fn acquire_single_instance() -> Option<SingleInstanceGuard> {
    use std::io::Write;
    let name = to_wide(r"Local\KestrelLauncherSingleInstance");
    let handle = unsafe { win_single::CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return None;
    }
    if unsafe { win_single::GetLastError() } == win_single::ERROR_ALREADY_EXISTS {
        for _ in 0..8 {
            if let Ok(mut pipe) = std::fs::OpenOptions::new()
                .write(true)
                .open(r"\\.\pipe\kestrel-single-instance")
            {
                let _ = pipe.write_all(b"SHOW\n");
                let _ = pipe.flush();
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        unsafe { win_single::CloseHandle(handle) };
        std::process::exit(0);
    }
    Some(SingleInstanceGuard(handle))
}

#[cfg(windows)]
fn start_single_instance_listener(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let pipe_name = to_wide(r"\\.\pipe\kestrel-single-instance");

        loop {
            let pipe = unsafe {
                win_single::CreateNamedPipeW(
                    pipe_name.as_ptr(),
                    win_single::PIPE_ACCESS_INBOUND,
                    0,
                    4,
                    0,
                    256,
                    0,
                    std::ptr::null(),
                )
            };
            if pipe == win_single::INVALID_HANDLE || pipe.is_null() {
                std::thread::sleep(std::time::Duration::from_secs(1));
                continue;
            }

            let connected = unsafe { win_single::ConnectNamedPipe(pipe, std::ptr::null_mut()) };
            if connected != 0 {
                open_or_focus_main(&app);
            }
            unsafe {
                win_single::DisconnectNamedPipe(pipe);
                win_single::CloseHandle(pipe);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    let _instance_guard = acquire_single_instance();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;

            let conn = db::open(&data_dir.join("kestrel.db"))?;
            db::ensure_defaults(&conn)?;

            let db_arc = Arc::new(Mutex::new(conn));
            app.manage(AppState { db: db_arc.clone() });

            // A download cannot outlive the process: mark leftovers as paused.
            downloads::reconcile_interrupted(&db_arc);

            // Start ultra-lightweight background game & achievement watcher
            watcher::start(app.handle().clone(), db_arc.clone());
            // One owner for live unlock scans, shared by launcher and external sessions
            unlockwatch::start(app.handle().clone(), db_arc.clone());
            // Discord Rich Presence (sleeps on Condvar when no game is running)
            discord_rpc::start(db_arc);
            // Global Alt + K hotkey for the in-game overlay
            overlay::start_hotkey_listener(app.handle().clone());
            // Wake existing instance when user launches Kestrel a second time
            #[cfg(windows)]
            start_single_instance_listener(app.handle().clone());

            // System tray icon so closing the window keeps Kestrel in the tray at minimal RAM
            let open_item = MenuItem::with_id(app, "open", "Open Kestrel", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Kestrel", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("Kestrel — Achievement Watcher Active")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => open_or_focus_main(app),
                    "quit" => {
                        ALLOW_EXIT.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        open_or_focus_main(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            // Started by Windows at login: stay in the tray instead of stealing focus.
            if std::env::args().any(|arg| arg == "--minimized") {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for _ in 0..60 {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.hide();
                            return;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { .. } = event {
                    // Allow the main WebView window to close & release all WebView2 RAM (~200 MB),
                    // while RunEvent::ExitRequested keeps the tray & Rust watcher alive (~12 MB).
                    std::thread::spawn(|| {
                        std::thread::sleep(std::time::Duration::from_millis(300));
                        process::trim_working_set();
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_profiles,
            commands::create_profile,
            commands::update_profile,
            commands::active_profile_id,
            commands::list_games,
            commands::get_game,
            commands::add_game,
            commands::import_games,
            commands::remove_game,
            commands::set_game_favorite,
            commands::autostart_enabled,
            commands::set_autostart,
            commands::update_game_appid,
            commands::scan_games,
            commands::scan_steam_games,
            commands::import_steam_games,
            commands::resolve_missing_artwork,
            commands::refresh_library_artwork,
            commands::launch_game,
            commands::running_games,
            commands::stop_game,
            commands::list_achievements,
            commands::sync_achievements,
            commands::scan_local_achievements,
            commands::reset_achievements,
            commands::profile_stats,
            commands::achievement_points,
            commands::profile_achievements,
            commands::activity_heatmap,
            commands::recent_sessions,
            commands::weekly_report,
            commands::list_collections,
            commands::create_collection,
            commands::delete_collection,
            commands::set_game_collections,
            commands::export_library,
            commands::import_library,
            commands::backup_database,
            commands::get_settings,
            commands::set_setting,
            commands::sgdb_portrait,
            commands::catalogue_posters,
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close,
            commands::test_achievement_notification,
            commands::get_home_catalogue,
            commands::search_catalogue,
            commands::get_catalogue_game_details,
            commands::how_long_to_beat,
            commands::detect_hardware,
            commands::estimate_fps,
            commands::preview_steam_achievements,
            commands::add_catalogue_game,
            commands::link_game_exe,
            commands::unlink_game_exe,
            commands::list_download_sources,
            commands::add_download_source,
            commands::import_download_source_file,
            commands::sync_download_sources,
            commands::remove_download_source,
            commands::match_download_options,
            commands::default_download_dir,
            commands::list_downloads,
            commands::start_download,
            commands::pause_download,
            commands::resume_download,
            commands::cancel_download,
            commands::open_download_folder,
            commands::toggle_overlay,
            commands::overlay_state,
            commands::capture_screenshot,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Kestrel");

    app.run(|_app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            if !ALLOW_EXIT.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
