use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: i64,
    pub name: String,
    pub accent: String,
    pub avatar: Option<String>,
    pub bio: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub id: i64,
    pub title: String,
    pub exe_path: String,
    pub install_dir: String,
    pub appid: Option<i64>,
    pub cover_url: Option<String>,
    pub added_at: i64,
    pub last_played_at: Option<i64>,
    pub total_seconds: i64,
    pub play_count: i64,
    pub achievement_count: i64,
    pub unlocked_count: i64,
    pub favorite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Achievement {
    pub id: i64,
    pub game_id: i64,
    pub api_name: String,
    pub title: String,
    pub description: String,
    pub icon_url: Option<String>,
    pub icon_gray_url: Option<String>,
    pub hidden: bool,
    pub global_percent: Option<f64>,
    pub unlocked: bool,
    pub unlock_time: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: i64,
    pub game_id: i64,
    pub game_title: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningGame {
    pub game_id: i64,
    pub started_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockedAchievement {
    pub api_name: String,
    pub title: String,
    pub description: String,
    pub icon_url: Option<String>,
    pub global_percent: Option<f64>,
    pub unlock_time: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileAchievement {
    pub id: i64,
    pub game_id: i64,
    pub game_title: String,
    pub title: String,
    pub description: String,
    pub icon_url: Option<String>,
    pub icon_gray_url: Option<String>,
    pub global_percent: Option<f64>,
    pub unlocked: bool,
    pub unlock_time: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub games: i64,
    pub total_seconds: i64,
    pub unlocked_achievements: i64,
    pub total_achievements: i64,
}

/// One rarity bucket of the point system, e.g. "Legendary · 12 unlocks · 900 pts".
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointsTier {
    pub key: String,
    pub label: String,
    pub points_each: i64,
    pub count: i64,
    pub points: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AchievementPoints {
    pub total: i64,
    pub unlocked: i64,
    pub unknown: i64,
    pub tiers: Vec<PointsTier>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamGame {
    pub appid: i64,
    pub title: String,
    pub exe_path: String,
    pub install_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyGame {
    pub title: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyReport {
    pub seconds: i64,
    pub sessions: i64,
    pub unlocked_today: i64,
    pub top: Vec<WeeklyGame>,
    pub days: Vec<DayActivity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub game_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayActivity {
    pub date: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedGame {
    pub exe_path: String,
    pub title: String,
    pub install_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub total: i64,
    pub unlocked: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadSource {
    pub id: i64,
    pub name: String,
    pub url: String,
    pub download_count: i64,
    pub synced_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSourcesOutcome {
    pub sources: Vec<DownloadSource>,
    pub failed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOption {
    pub source_id: i64,
    pub source_name: String,
    pub title: String,
    pub uris: Vec<String>,
    pub file_size: Option<String>,
    pub upload_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub id: i64,
    pub appid: Option<i64>,
    pub title: String,
    pub cover_url: Option<String>,
    pub source_name: String,
    pub url: String,
    pub save_dir: String,
    pub file_path: String,
    pub status: String,
    pub downloaded_bytes: i64,
    pub total_bytes: i64,
    pub speed_bps: i64,
    pub error_msg: Option<String>,
    pub created_at: i64,
}
