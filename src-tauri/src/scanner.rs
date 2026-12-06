use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::models::{ScannedGame, SteamGame};

const ROOT_TAILS: &[&str] = &[
    r"Program Files\Steam\steamapps\common",
    r"Program Files (x86)\Steam\steamapps\common",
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
    r"XboxGames",
    r"Epic Games",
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
    for letter in b'C'..=b'Z' {
        let drive = format!("{}:\\", letter as char);
        if !Path::new(&drive).exists() {
            continue;
        }
        for tail in ROOT_TAILS {
            let path = Path::new(&drive).join(tail);
            if path.is_dir() {
                out.push(path);
            }
        }
    }
    out
}

pub fn scan(budget_secs: u64) -> Vec<ScannedGame> {
    let deadline = Instant::now() + Duration::from_secs(budget_secs);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<ScannedGame> = Vec::new();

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
                title: pretty_name(&entry.file_name().to_string_lossy()),
            });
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
            if !seen.insert(appid) || is_tool(appid, &title) {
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

fn is_tool(appid: i64, title: &str) -> bool {
    let lower = title.to_lowercase();
    appid == 228980
        || lower.contains("proton")
        || lower.contains("steam linux runtime")
        || lower.contains("steamvr")
        || lower.contains("dedicated server")
        || lower.contains("steamworks common")
        || lower.ends_with(" sdk")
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
