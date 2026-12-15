use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::models::{ScannedGame, SteamGame};

const ROOT_TAILS: &[&str] = &[
    r"Program Files\Steam\steamapps\common",
    r"Program Files (x86)\Steam\steamapps\common",
    r"Steam\steamapps\common",
    r"SteamLibrary\steamapps\common",
    r"Program Files\Epic Games",
    r"Program Files (x86)\Epic Games",
    r"Program Files\GOG Galaxy\Games",
    r"Program Files (x86)\GOG Galaxy\Games",
    r"Program Files (x86)\Origin Games",
    r"Program Files\EA Games",
    r"Program Files\Riot Games",
    r"Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games",
    r"GOG Games",
    r"Games",
    r"PC Games",
    r"Repacks",
    r"XboxGames",
    r"Epic Games",
];

const SYSTEM_TOP_DIRS: &[&str] = &[
    "$recycle.bin",
    "$windows.~bt",
    "$windows.~ws",
    "system volume information",
    "windows",
    "windows.old",
    "program files",
    "program files (x86)",
    "programdata",
    "users",
    "recovery",
    "perflogs",
    "msocache",
    "config.msi",
    "intel",
    "amd",
    "nvidia",
    "boot",
    "efi",
    "temp",
    "tmp",
    "downloads",
    "documents",
    "pictures",
    "videos",
    "music",
    "desktop",
    "appdata",
    "onedrive",
    "node_modules",
    "apps",
    "software",
    "tools",
    "utilities",
    "programs",
    "program",
    "dev",
    "sdk",
    "adobe",
    "autodesk",
    "microsoft",
    "jetbrains",
    "python",
    "nodejs",
    "rust",
    "discord",
    "obs",
    "kestrel",
    "hydra",
    "steam",
    "steamlibrary",
    "epic games",
    "gog galaxy",
    "gog games",
    "ea games",
    "origin games",
    "riot games",
    "ubisoft",
    "xboxgames",
    "games",
    "pc games",
    "repacks",
    "vanguard",
    "riot vanguard",
    "riot client",
    "battle.net",
];

/// Known non-game Steam AppIDs (utilities, wallpaper apps, benchmarks, overlays, runtimes).
const NON_GAME_APPIDS: &[i64] = &[
    228980,  // Steamworks Common Redistributables
    250820,  // SteamVR
    431960,  // Wallpaper Engine
    993090,  // Lossless Scaling
    388080,  // Borderless Gaming
    367670,  // Controller Companion
    629520,  // Soundpad
    1366800, // Crosshair X
    966610,  // FPS Monitor
    223850,  // 3DMark
    524390,  // PCMark 10
    1905180, // OBS Studio
    365670,  // Blender
    431730,  // Aseprite
    400040,  // ShareX
    1325860, // VTube Studio
    616720,  // Live2DViewerEX
    1068820, // OVR Toolkit
    1173510, // XSOverlay
    382110,  // Virtual Desktop
    1494460, // Desktop+
    227260,  // DisplayFusion
    1070560, // Steam Linux Runtime - Soldier
    1391110, // Steam Linux Runtime - Sniper
    1628350, // Steam Linux Runtime 3.0
    1493710, // Proton Experimental
    1826330, // Proton EasyAntiCheat Runtime
];

const NON_GAME_KEYWORDS: &[&str] = &[
    "wallpaper",
    "lossless scaling",
    "borderless gaming",
    "controller companion",
    "soundpad",
    "crosshair",
    "fps monitor",
    "3dmark",
    "pcmark",
    "vrmark",
    "obs",
    "streamlabs",
    "blender",
    "aseprite",
    "sharex",
    "greenshot",
    "vtube studio",
    "live2d",
    "animaze",
    "ovr toolkit",
    "xsoverlay",
    "virtual desktop",
    "desktop+",
    "displayfusion",
    "translucenttb",
    "rainmeter",
    "voicemeeter",
    "voicemod",
    "overwolf",
    "medal",
    "geforce",
    "afterburner",
    "rivatuner",
    "hwinfo",
    "cpu-z",
    "gpu-z",
    "discord",
    "spotify",
    "vlc",
    "winrar",
    "7-zip",
    "qbittorrent",
    "utorrent",
    "cheat engine",
    "wemod",
    "vortex",
    "curseforge",
    "mod organizer",
    "riot client",
    "epic games launcher",
    "gog galaxy",
    "ubisoft connect",
    "ea desktop",
    "battle.net",
    "proton",
    "steam linux runtime",
    "steamvr",
    "dedicated server",
    "steamworks common",
    "creation kit",
    "modding tool",
    "rpg maker",
    "gamemaker",
    "unreal engine",
    "godot",
    "unity hub",
];

const SKIP_DIRS: &[&str] = &[
    "_commonredist",
    "commonredist",
    "redist",
    "directx",
    "dotnet",
    "easyanticheat",
    "battleye",
    "support",
    "docs",
    "manual",
    "installer",
    "_installer",
    "soundtrack",
];

const SKIP_EXES: &[&str] = &[
    "unins",
    "uninstall",
    "setup",
    "install",
    "vcredist",
    "dxsetup",
    "redist",
    "crash",
    "report",
    "helper",
    "touchup",
    "prereq",
    "eula",
    "activation",
    "config",
    "notification",
    "benchmark",
    "x64launcher",
];

fn roots() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for letter in b'C'..=b'Z' {
        let drive = format!("{}:\\", letter as char);
        let drive_path = Path::new(&drive);
        if !drive_path.exists() {
            continue;
        }
        for tail in ROOT_TAILS {
            let path = drive_path.join(tail);
            if path.is_dir() {
                let key = path.to_string_lossy().to_lowercase();
                if seen.insert(key) {
                    out.push(path);
                }
            }
        }
        // Also discover any custom `<Drive>\<AnyFolder>\steamapps\common` on every disk.
        if let Ok(entries) = std::fs::read_dir(drive_path) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let steam_common = path.join("steamapps").join("common");
                if steam_common.is_dir() {
                    let key = steam_common.to_string_lossy().to_lowercase();
                    if seen.insert(key) {
                        out.push(steam_common);
                    }
                }
            }
        }
    }
    out
}

pub fn scan(budget_secs: u64) -> Vec<ScannedGame> {
    let deadline = Instant::now() + Duration::from_secs(budget_secs);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<ScannedGame> = Vec::new();

    // 1. Known game library roots across every drive.
    for root in roots() {
        if Instant::now() > deadline || out.len() >= 600 {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            if Instant::now() > deadline {
                break;
            }
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let title = pretty_name(&entry.file_name().to_string_lossy());
            if is_non_game_app(None, &title) {
                continue;
            }
            let Some(exe) = best_exe(&dir, 2, deadline) else {
                continue;
            };
            let key = exe.to_string_lossy().to_lowercase();
            if !seen.insert(key) {
                continue;
            }
            out.push(ScannedGame {
                exe_path: exe.to_string_lossy().to_string(),
                install_dir: dir.to_string_lossy().to_string(),
                title,
            });
        }
    }

    // 2. Expand to custom top-level folders on every disk (skipping OS/system folders).
    for letter in b'C'..=b'Z' {
        if Instant::now() > deadline || out.len() >= 600 {
            break;
        }
        let drive = format!("{}:\\", letter as char);
        let drive_path = Path::new(&drive);
        if !drive_path.exists() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(drive_path) else {
            continue;
        };
        for entry in entries.flatten() {
            if Instant::now() > deadline || out.len() >= 600 {
                break;
            }
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let raw_name = entry.file_name().to_string_lossy().to_string();
            let lower_name = raw_name.to_lowercase();
            if lower_name.starts_with('.')
                || lower_name.starts_with('$')
                || SYSTEM_TOP_DIRS.contains(&lower_name.as_str())
                || dir.join("steamapps").is_dir()
            {
                continue;
            }
            let title = pretty_name(&raw_name);
            if is_non_game_app(None, &title) {
                continue;
            }
            // Check if this top-level folder is itself a game (exe at depth 1-2)
            // or a custom container folder holding multiple game subfolders.
            if let Some(exe) = best_exe(&dir, 1, deadline) {
                let key = exe.to_string_lossy().to_lowercase();
                if seen.insert(key) {
                    out.push(ScannedGame {
                        exe_path: exe.to_string_lossy().to_string(),
                        install_dir: dir.to_string_lossy().to_string(),
                        title,
                    });
                }
            } else if let Ok(sub_entries) = std::fs::read_dir(&dir) {
                for sub in sub_entries.flatten() {
                    if Instant::now() > deadline || out.len() >= 600 {
                        break;
                    }
                    let sub_dir = sub.path();
                    if !sub_dir.is_dir() {
                        continue;
                    }
                    let sub_title = pretty_name(&sub.file_name().to_string_lossy());
                    if is_non_game_app(None, &sub_title) {
                        continue;
                    }
                    let Some(exe) = best_exe(&sub_dir, 2, deadline) else {
                        continue;
                    };
                    let key = exe.to_string_lossy().to_lowercase();
                    if seen.insert(key) {
                        out.push(ScannedGame {
                            exe_path: exe.to_string_lossy().to_string(),
                            install_dir: sub_dir.to_string_lossy().to_string(),
                            title: sub_title,
                        });
                    }
                }
            }
        }
    }

    out.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    out
}

fn best_exe(dir: &Path, depth: u8, deadline: Instant) -> Option<PathBuf> {
    let mut best: Option<(PathBuf, u64)> = None;
    walk(dir, depth, deadline, &mut best);
    best.map(|(path, _)| path)
}

fn walk(dir: &Path, depth: u8, deadline: Instant, best: &mut Option<(PathBuf, u64)>) {
    if depth == 0 || Instant::now() > deadline {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if SKIP_DIRS.iter().any(|skip| name.contains(skip)) {
                continue;
            }
            walk(&path, depth - 1, deadline, best);
        } else if meta.is_file() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.ends_with(".exe") || SKIP_EXES.iter().any(|skip| name.contains(skip)) {
                continue;
            }
            let size = meta.len();
            if !(80_000..4_000_000_000).contains(&size) {
                continue;
            }
            let better = match best {
                Some((_, current)) => size > *current,
                None => true,
            };
            if better {
                *best = Some((path, size));
            }
        }
    }
}

/// Reads every Steam library on every fixed drive via `libraryfolders.vdf` and the
/// per-app manifests. Steam knows the real App ID and title, so imported games always
/// get their store artwork.
pub fn scan_steam() -> Vec<SteamGame> {
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut libraries: Vec<PathBuf> = Vec::new();

    for letter in b'C'..=b'Z' {
        let drive = format!("{}:\\", letter as char);
        if !Path::new(&drive).exists() {
            continue;
        }
        for tail in [
            r"Program Files (x86)\Steam",
            r"Program Files\Steam",
            r"Steam",
            r"SteamLibrary",
            r"Games\Steam",
        ] {
            let base = Path::new(&drive).join(tail);
            let vdf = base.join("steamapps").join("libraryfolders.vdf");
            let Ok(text) = std::fs::read_to_string(&vdf) else {
                continue;
            };
            for path in vdf_paths(&text) {
                let path = PathBuf::from(path);
                if path.is_dir() && !libraries.contains(&path) {
                    libraries.push(path);
                }
            }
            if !libraries.contains(&base) {
                libraries.push(base);
            }
        }
    }

    let mut out: Vec<SteamGame> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();

    for library in libraries {
        if Instant::now() > deadline {
            break;
        }
        let apps = library.join("steamapps");
        let Ok(entries) = std::fs::read_dir(&apps) else {
            continue;
        };
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().to_lowercase();
            if !file.starts_with("appmanifest_") || !file.ends_with(".acf") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(entry.path()) else {
                continue;
            };
            let Some(appid) = vdf_value(&text, "appid").and_then(|v| v.parse::<i64>().ok()) else {
                continue;
            };
            let Some(title) = vdf_value(&text, "name") else {
                continue;
            };
            let Some(folder) = vdf_value(&text, "installdir") else {
                continue;
            };
            if !seen.insert(appid) || is_non_game_app(Some(appid), &title) {
                continue;
            }
            let dir = apps.join("common").join(&folder);
            if !dir.is_dir() {
                continue;
            }
            let Some(exe) = best_exe(&dir, 3, deadline) else {
                continue;
            };
            out.push(SteamGame {
                appid,
                title,
                exe_path: exe.to_string_lossy().to_string(),
                install_dir: dir.to_string_lossy().to_string(),
            });
        }
    }

    out.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    out
}

fn vdf_paths(text: &str) -> Vec<String> {
    text.lines()
        .filter(|line| line.trim_start().starts_with("\"path\""))
        .filter_map(|line| {
            let mut parts = line.split('"').map(str::trim).filter(|s| !s.is_empty());
            parts.next()?;
            parts.next().map(|p| p.replace("\\\\", "\\"))
        })
        .collect()
}

fn vdf_value(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let idx = text.find(&needle)?;
    let rest = &text[idx + needle.len()..];
    let start = rest.find('"')?;
    let after = &rest[start + 1..];
    let end = after.find('"')?;
    Some(after[..end].replace("\\\\", "\\"))
}

pub fn is_non_game_app(appid: Option<i64>, title: &str) -> bool {
    if let Some(id) = appid {
        if NON_GAME_APPIDS.contains(&id) {
            return true;
        }
    }
    let lower = title.to_lowercase();
    NON_GAME_KEYWORDS.iter().any(|kw| lower.contains(kw))
        || lower.ends_with(" sdk")
        || lower.ends_with(" server")
}

fn pretty_name(raw: &str) -> String {
    let cleaned = raw.replace(['_', '-'], " ").replace("  ", " ");
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        "Untitled".to_string()
    } else {
        cleaned.to_string()
    }
}
