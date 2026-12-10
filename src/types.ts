export interface Profile {
  id: number;
  name: string;
  accent: string;
  avatar: string | null;
  bio: string;
  createdAt: number;
}

export interface Game {
  id: number;
  title: string;
  exePath: string;
  installDir: string;
  appid: number | null;
  coverUrl: string | null;
  addedAt: number;
  lastPlayedAt: number | null;
  totalSeconds: number;
  playCount: number;
  achievementCount: number;
  unlockedCount: number;
  favorite: boolean;
}

export interface Achievement {
  id: number;
  gameId: number;
  apiName: string;
  title: string;
  description: string;
  iconUrl: string | null;
  iconGrayUrl: string | null;
  hidden: boolean;
  globalPercent: number | null;
  unlocked: boolean;
  unlockTime: number | null;
}

export interface Session {
  id: number;
  gameId: number;
  gameTitle: string;
  startedAt: number;
  endedAt: number;
  seconds: number;
}

export interface Stats {
  games: number;
  totalSeconds: number;
  unlockedAchievements: number;
  totalAchievements: number;
}

export interface PointsTier {
  key: string;
  label: string;
  pointsEach: number;
  count: number;
  points: number;
}

export interface AchievementPoints {
  total: number;
  unlocked: number;
  unknown: number;
  tiers: PointsTier[];
}

export interface ProfileAchievement {
  id: number;
  gameId: number;
  gameTitle: string;
  title: string;
  description: string;
  iconUrl: string | null;
  iconGrayUrl: string | null;
  globalPercent: number | null;
  unlocked: boolean;
  unlockTime: number | null;
}

export interface ScannedGame {
  exePath: string;
  title: string;
  installDir: string;
}

export interface SteamGame {
  appid: number;
  title: string;
  exePath: string;
  installDir: string;
}

export interface RunningGame {
  gameId: number;
  startedAt: number;
}

export interface UnlockedAchievement {
  apiName: string;
  title: string;
  description: string;
  iconUrl: string | null;
  globalPercent: number | null;
  unlockTime: number | null;
}

export interface WeeklyGame {
  title: string;
  seconds: number;
}

export interface WeeklyReport {
  seconds: number;
  sessions: number;
  unlockedToday: number;
  top: WeeklyGame[];
  days: DayActivity[];
}

export interface Collection {
  id: number;
  name: string;
  gameIds: number[];
}

export interface DayActivity {
  date: string;
  seconds: number;
}

export interface SyncOutcome {
  total: number;
  unlocked: number;
}

export interface CatalogueGame {
  appid: number;
  title: string;
  headerImage: string;
  heroImage: string;
  fallbackImage?: string;
}

export interface CataloguePage {
  items: CatalogueGame[];
  hasMore: boolean;
  nextStart: number;
}

export interface HomeCatalogue {
  featured: CatalogueGame[];
  hot: CatalogueGame[];
  topRated: CatalogueGame[];
  newReleases: CatalogueGame[];
}

export interface CatalogueTrailer {
  name: string;
  thumbnail: string;
  videoUrl: string;
}

export interface PcRequirements {
  minimum: string;
  recommended: string;
}

export interface CatalogueGameDetails {
  appid: number;
  title: string;
  shortDescription: string;
  aboutHtml: string;
  headerImage: string;
  heroImage: string;
  backgroundImage: string | null;
  developers: string[];
  publishers: string[];
  genres: string[];
  releaseDate: string;
  screenshots: string[];
  trailers: CatalogueTrailer[];
  pcRequirements: PcRequirements;
  controllerSupport: string | null;
}

export interface HltbTimes {
  name: string;
  main: number | null;
  mainPlus: number | null;
  completionist: number | null;
  allStyles: number | null;
}

export interface HardwareInfo {
  cpu: string;
  gpu: string;
  ramGb: number;
  cores: number;
  vramMb: number;
  gpuScore: number;
}

export interface FpsEstimate {
  device: HardwareInfo;
  recommendedGpu: string | null;
  demandScore: number;
  fpsBase: number;
  fpsMin: number;
  fpsMax: number;
  verdict: string;
  note: string;
}

export interface HydraAchievementDef {
  name: string;
  title: string;
  description: string;
  hidden: boolean;
  iconUrl: string | null;
  iconGrayUrl: string | null;
  globalPercent: number | null;
  unlocked: boolean;
  unlockTime: number | null;
}

export interface DownloadSource {
  id: number;
  name: string;
  url: string;
  downloadCount: number;
  syncedAt: number;
}

export interface SyncSourcesOutcome {
  sources: DownloadSource[];
  failed: string[];
}

export interface DownloadOption {
  sourceId: number;
  sourceName: string;
  title: string;
  uris: string[];
  fileSize: string | null;
  uploadDate: string | null;
}

export interface DownloadItem {
  id: number;
  appid: number | null;
  title: string;
  coverUrl: string | null;
  sourceName: string;
  url: string;
  saveDir: string;
  filePath: string;
  status: string;
  downloadedBytes: number;
  totalBytes: number;
  speedBps: number;
  errorMsg: string | null;
  createdAt: number;
}

