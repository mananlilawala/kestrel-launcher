//! Device detection and a rough FPS estimate.
//! The estimate compares the device graphics card with the card the game lists
//! as recommended. It is a guess, not a benchmark.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub cpu: String,
    pub gpu: String,
    pub ram_gb: i64,
    pub cores: i64,
    pub vram_mb: i64,
    pub gpu_score: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FpsEstimate {
    pub device: HardwareInfo,
    pub recommended_gpu: Option<String>,
    pub demand_score: i64,
    pub fps_base: i64,
    pub fps_min: i64,
    pub fps_max: i64,
    pub verdict: String,
    pub note: String,
}

/// Relative power of a card, 0..100. Longer names first: they win the match.
const GPU_TABLE: &[(&str, i64)] = &[
    ("5090", 100),
    ("5080", 96),
    ("5070 TI", 92),
    ("5070", 88),
    ("5060 TI", 82),
    ("5060", 78),
    ("4090", 95),
    ("4080 SUPER", 92),
    ("4080", 90),
    ("4070 TI SUPER", 88),
    ("4070 TI", 86),
    ("4070 SUPER", 85),
    ("4070", 82),
    ("4060 TI", 76),
    ("4060", 70),
    ("3090 TI", 90),
    ("3090", 88),
    ("3080 TI", 86),
    ("3080", 82),
    ("3070 TI", 79),
    ("3070", 75),
    ("3060 TI", 68),
    ("3060", 61),
    ("2080 TI", 76),
    ("2080 SUPER", 74),
    ("2080", 71),
    ("2070 SUPER", 68),
    ("2070", 64),
    ("2060 SUPER", 61),
    ("2060", 57),
    ("1660 TI", 55),
    ("1660 SUPER", 54),
    ("1660", 52),
    ("1650 SUPER", 48),
    ("1650", 43),
    ("1630", 35),
    ("1080 TI", 70),
    ("1080", 64),
    ("1070 TI", 60),
    ("1070", 57),
    ("1060", 50),
    ("1050 TI", 40),
    ("1050", 36),
    ("1030", 18),
    ("980 TI", 56),
    ("980", 50),
    ("970", 45),
    ("960", 36),
    ("950", 28),
    ("7900 XTX", 95),
    ("7900 XT", 90),
    ("7900 GRE", 86),
    ("7800 XT", 84),
    ("7700 XT", 78),
    ("7600 XT", 72),
    ("7600", 69),
    ("7500", 60),
    ("9070 XT", 90),
    ("9070", 85),
    ("9060 XT", 78),
    ("9060", 72),
    ("6950 XT", 88),
    ("6900 XT", 85),
    ("6800 XT", 80),
    ("6800", 77),
    ("6750 XT", 74),
    ("6700 XT", 73),
    ("6700", 70),
    ("6650 XT", 66),
    ("6600 XT", 65),
    ("6600", 62),
    ("6500 XT", 50),
    ("6400", 40),
    ("5700 XT", 63),
    ("5700", 60),
    ("5600 XT", 56),
    ("5500 XT", 50),
    ("580", 46),
    ("570", 40),
    ("480", 36),
    ("470", 32),
    ("B580", 72),
    ("B570", 66),
    ("A770", 62),
    ("A750", 57),
    ("A580", 52),
    ("A380", 38),
    ("IRIS XE", 22),
    ("VEGA", 17),
    ("RADEON GRAPHICS", 14),
    ("UHD GRAPHICS", 10),
    ("HD GRAPHICS", 8),
    ("MICROSOFT BASIC", 4),
];

pub fn gpu_score(name: &str) -> i64 {
    let upper = name.to_uppercase();
    let is_mobile =
        upper.contains("LAPTOP") || upper.contains("MOBILE") || upper.contains("MAX-Q");
    for (needle, score) in GPU_TABLE {
        if upper.contains(needle) {
            return if is_mobile { (*score * 90) / 100 } else { *score };
        }
    }
    20
}

fn find_recommended_ram_gb(text: &str) -> Option<i64> {
    let upper = text.to_uppercase();
    for gb in [64, 32, 24, 16, 12, 8, 4] {
        if upper.contains(&format!("{gb} GB")) || upper.contains(&format!("{gb}GB")) {
            return Some(gb);
        }
    }
    None
}

fn find_gpu_name(text: &str) -> Option<String> {
    let upper = text.to_uppercase();
    for (needle, _) in GPU_TABLE {
        if upper.contains(needle) {
            return Some((*needle).to_string());
        }
    }
    None
}

#[cfg(windows)]
fn run_powershell(script: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(not(windows))]
fn run_powershell(_script: &str) -> Option<String> {
    None
}

const DETECT_SCRIPT: &str = "$ErrorActionPreference='SilentlyContinue';\
$cs=Get-CimInstance Win32_ComputerSystem;\
$cpu=Get-CimInstance Win32_Processor|Select-Object -First 1;\
$gpu=Get-CimInstance Win32_VideoController|Where-Object {$_.Name -notmatch 'Microsoft Basic|Remote|Parsec'} | Sort-Object AdapterRAM -Descending | Select-Object -First 1;\
$vram=[int]($gpu.AdapterRAM/1MB);\
$regVram=(Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | Where-Object { $_.DriverDesc -eq $gpu.Name -and $_.'HardwareInformation.qwMemorySize' } | Select-Object -First 1).'HardwareInformation.qwMemorySize';\
if($regVram -gt 0){$vram=[int]([uint64]$regVram/1MB)};\
@{cpu=[string]$cpu.Name;cores=[int]$cpu.NumberOfLogicalProcessors;gpu=[string]$gpu.Name;vram=$vram;ram=[int]([math]::Round($cs.TotalPhysicalMemory/1GB))}|ConvertTo-Json -Compress";

pub fn detect() -> Result<HardwareInfo, String> {
    let raw = run_powershell(DETECT_SCRIPT)
        .ok_or_else(|| "Could not read your device information.".to_string())?;

    let json: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| "Could not read your device.".to_string())?;

    let gpu = json
        .get("gpu")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown GPU")
        .trim()
        .to_string();

    Ok(HardwareInfo {
        cpu: json
            .get("cpu")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown CPU")
            .trim()
            .to_string(),
        gpu_score: gpu_score(&gpu),
        gpu,
        ram_gb: json.get("ram").and_then(|v| v.as_i64()).unwrap_or(0),
        cores: json.get("cores").and_then(|v| v.as_i64()).unwrap_or(0),
        vram_mb: json.get("vram").and_then(|v| v.as_i64()).unwrap_or(0).max(0),
    })
}

pub fn parse_year(release_date: &str) -> Option<i64> {
    release_date
        .split(|c: char| !c.is_ascii_digit())
        .find(|part| part.len() == 4)
        .and_then(|part| part.parse::<i64>().ok())
        .filter(|year| (1990..=2100).contains(year))
}

pub fn estimate(
    recommended: Option<&str>,
    release_year: Option<i64>,
) -> Result<FpsEstimate, String> {
    let device = detect()?;

    let recommended_gpu = recommended.and_then(find_gpu_name);
    let recommended_ram = recommended.and_then(find_recommended_ram_gb);
    let demand_score = recommended_gpu
        .as_deref()
        .map(gpu_score)
        .or_else(|| {
            release_year.map(|year| (20 + (year - 2010) * 4).clamp(25, 85))
        })
        .unwrap_or(45);

    let mut ratio = (device.gpu_score + 14) as f32 / (demand_score + 14) as f32;
    if device.gpu_score <= 22 {
        ratio *= 0.55;
    }
    if let Some(req_ram) = recommended_ram {
        if device.ram_gb > 0 && device.ram_gb < req_ram {
            ratio *= 0.85;
        }
    }
    let base = (60.0 * ratio.powf(0.85)).clamp(12.0, 240.0);

    let verdict = if device.gpu_score <= 22 && demand_score > 40 {
        "Integrated graphics — low settings only".to_string()
    } else if ratio >= 1.55 {
        "Runs great on your device".to_string()
    } else if ratio >= 1.1 {
        "Smooth on high settings".to_string()
    } else if ratio >= 0.8 {
        "Playable on medium settings".to_string()
    } else if ratio >= 0.55 {
        "Low settings recommended".to_string()
    } else {
        "Below recommended hardware".to_string()
    };

    let target_label = match (&recommended_gpu, release_year) {
        (Some(gpu), _) => format!("the game's recommended {gpu}"),
        (None, Some(yr)) => format!("typical {yr} system requirements"),
        (None, None) => "baseline PC requirements".to_string(),
    };
    let vram_str = if device.vram_mb >= 1024 {
        format!("{} GB VRAM", (device.vram_mb as f32 / 1024.0).round() as i64)
    } else {
        format!("{} MB VRAM", device.vram_mb)
    };
    let note = format!(
        "1080p estimate comparing your {} ({}, {} GB RAM) against {}.",
        device.gpu, vram_str, device.ram_gb, target_label
    );

    Ok(FpsEstimate {
        recommended_gpu,
        demand_score,
        fps_base: base.round() as i64,
        fps_min: (base * 0.75).round() as i64,
        fps_max: (base * 1.25).round() as i64,
        verdict,
        device,
        note,
    })
}
