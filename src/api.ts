import { invoke } from "@tauri-apps/api/core";
import type {
  Achievement,
  CatalogueGameDetails,
  CataloguePage,
  Collection,
  DayActivity,
  Game,
  HomeCatalogue,
  HydraAchievementDef,
  Profile,
  ProfileAchievement,
  ScannedGame,
  Session,
  RunningGame,
  Stats,
  SteamGame,
  SyncOutcome,
  WeeklyReport,
} from "./types";

export const api = {
  listProfiles: () => invoke<Profile[]>("list_profiles"),
  activeProfileId: () => invoke<number>("active_profile_id"),
  createProfile: (name: string, accent: string) =>
    invoke<Profile>("create_profile", { name, accent }),
  updateProfile: (
    id: number,
    name: string,
    accent: string,
    avatar: string | null,
    bio: string
  ) => invoke<Profile>("update_profile", { id, name, accent, avatar, bio }),

  listGames: () => invoke<Game[]>("list_games"),
  getGame: (id: number) => invoke<Game>("get_game", { id }),
  addGame: (title: string, exePath: string) =>
    invoke<Game>("add_game", { title, exePath }),
  importGames: (items: ScannedGame[]) =>
    invoke<number>("import_games", { items }),
  removeGame: (id: number) => invoke<void>("remove_game", { id }),
  setGameFavorite: (id: number, favorite: boolean) =>
    invoke<Game>("set_game_favorite", { id, favorite }),
  autostartEnabled: () => invoke<boolean>("autostart_enabled"),
  setAutostart: (enabled: boolean) => invoke<boolean>("set_autostart", { enabled }),
  updateGameAppid: (id: number, appid: number | null) =>
    invoke<Game>("update_game_appid", { id, appid }),
  scanGames: () => invoke<ScannedGame[]>("scan_games"),
  scanSteamGames: () => invoke<SteamGame[]>("scan_steam_games"),
  importSteamGames: (items: SteamGame[]) =>
    invoke<number>("import_steam_games", { items }),
  resolveMissingArtwork: () => invoke<number>("resolve_missing_artwork"),
  refreshLibraryArtwork: () => invoke<number>("refresh_library_artwork"),
  launchGame: (id: number) => invoke<void>("launch_game", { id }),
  runningGames: () => invoke<RunningGame[]>("running_games"),
  stopGame: (id: number) => invoke<void>("stop_game", { id }),

  listAchievements: (gameId: number) =>
    invoke<Achievement[]>("list_achievements", { gameId }),
  syncAchievements: (gameId: number) =>
    invoke<SyncOutcome>("sync_achievements", { gameId }),
  scanLocalAchievements: (gameId: number) =>
    invoke<SyncOutcome>("scan_local_achievements", { gameId }),
  resetAchievements: (gameId: number) =>
    invoke<SyncOutcome>("reset_achievements", { gameId }),

  stats: () => invoke<Stats>("profile_stats"),
  profileAchievements: (limit = 24) =>
    invoke<ProfileAchievement[]>("profile_achievements", { limit }),
  activityHeatmap: (days = 182) =>
    invoke<DayActivity[]>("activity_heatmap", { days }),
  recentSessions: (limit: number) =>
    invoke<Session[]>("recent_sessions", { limit }),
  weeklyReport: (days = 7) => invoke<WeeklyReport>("weekly_report", { days }),

  listCollections: () => invoke<Collection[]>("list_collections"),
  createCollection: (name: string) =>
    invoke<Collection>("create_collection", { name }),
  deleteCollection: (id: number) => invoke<void>("delete_collection", { id }),
  setGameCollections: (gameId: number, collectionIds: number[]) =>
    invoke<void>("set_game_collections", { gameId, collectionIds }),

  exportLibrary: (path: string) => invoke<number>("export_library", { path }),
  importLibrary: (path: string) => invoke<number>("import_library", { path }),
  backupDatabase: (path: string) => invoke<void>("backup_database", { path }),

  settings: () => invoke<Record<string, string>>("get_settings"),
  sgdbPortrait: (appid: number | null, title: string) =>
    invoke<string | null>("sgdb_portrait", { appid, title }),
  cataloguePosters: (appids: number[]) =>
    invoke<Record<string, string>>("catalogue_posters", { appids }),
  setSetting: (key: string, value: string) =>
    invoke<void>("set_setting", { key, value }),
  testAchievementNotification: () =>
    invoke<void>("test_achievement_notification"),

  getHomeCatalogue: () => invoke<HomeCatalogue>("get_home_catalogue"),
  searchCatalogue: (
    query: string,
    tag?: string | null,
    start = 0,
    count = 50
  ) =>
    invoke<CataloguePage>("search_catalogue", {
      query,
      tag: tag ?? null,
      start,
      count,
    }),
  getCatalogueGameDetails: (appid: number) =>
    invoke<CatalogueGameDetails>("get_catalogue_game_details", { appid }),
  previewSteamAchievements: (appid: number) =>
    invoke<HydraAchievementDef[]>("preview_steam_achievements", { appid }),
  addCatalogueGame: (appid: number, title: string, exePath: string) =>
    invoke<Game>("add_catalogue_game", { appid, title, exePath }),
  linkGameExe: (id: number, exePath: string) =>
    invoke<Game>("link_game_exe", { id, exePath }),
};
