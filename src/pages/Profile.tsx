import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api";
import type {
  AchievementPoints,
  DayActivity,
  Game,
  Profile,
  ProfileAchievement,
  Session,
  Stats,
  WeeklyReport,
} from "../types";
import { formatPoints, rarityOf } from "../points";
import { formatDate, formatPlaytime, initials } from "../format";
import { CatalogueImage } from "../components/CatalogueImage";
import Avatar from "../components/Avatar";
import { useSocial } from "../SocialProvider";

interface ProfilePageProps {
  profile: Profile | null;
  games: Game[];
  onChanged: () => void | Promise<void>;
  onOpenGame: (id: number) => void;
  onOpenLibrary: () => void;
  notify: (message: string) => void;
}

const ACCENTS = [
  "#e11d2e",
  "#ff3b4a",
  "#4d8df0",
  "#22d3ee",
  "#2fbf8f",
  "#a3e635",
  "#facc15",
  "#f59e0b",
  "#f97362",
  "#f472b6",
  "#fb7185",
  "#e8e8ee",
];

const FRAMES: { key: string; label: string }[] = [
  { key: "none", label: "Plain" },
  { key: "crimson", label: "Crimson" },
  { key: "gold", label: "Gold" },
  { key: "frost", label: "Frost" },
];

type TabKey = "library" | "achievements";

interface HeatCell {
  key: string;
  seconds: number;
  label: string;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;
}

function heatLevel(seconds: number): number {
  if (!seconds) return 0;
  if (seconds < 1800) return 1;
  if (seconds < 3600) return 2;
  if (seconds < 7200) return 3;
  return 4;
}

function hoursLabel(seconds: number): string {
  if (!seconds) return "0h";
  const hours = Math.floor(seconds / 3600);
  if (hours > 0) return `${hours}h`;
  return `${Math.max(1, Math.floor(seconds / 60))}m`;
}

/** Centre-crops the picked picture to a square JPEG so the avatars stay tiny. */
function downscaleToDataUrl(file: File, size = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That file is not a readable image."));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Could not process that image."));
          return;
        }
        const side = Math.min(img.width, img.height);
        ctx.drawImage(
          img,
          (img.width - side) / 2,
          (img.height - side) / 2,
          side,
          side,
          0,
          0,
          size,
          size
        );
        resolve(canvas.toDataURL("image/jpeg", 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export default function ProfilePage({
  profile,
  games,
  onChanged,
  onOpenGame,
  onOpenLibrary,
  notify,
}: ProfilePageProps) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [points, setPoints] = useState<AchievementPoints | null>(null);
  const [frame, setFrame] = useState("none");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [achievements, setAchievements] = useState<ProfileAchievement[]>([]);
  const [activity, setActivity] = useState<DayActivity[]>([]);
  const [week, setWeek] = useState<WeeklyReport | null>(null);
  const [tab, setTab] = useState<TabKey>("library");
  const [shelfQuery, setShelfQuery] = useState("");
  const [shelfSort, setShelfSort] = useState<"recent" | "playtime" | "name">("playtime");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [draftName, setDraftName] = useState("");
  const [draftBio, setDraftBio] = useState("");
  const [draftAccent, setDraftAccent] = useState(ACCENTS[0]);
  const [draftAvatar, setDraftAvatar] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const {
    status: socialStatus,
    profile: socialProfile,
    uploadProfileImage,
    removeProfileImage,
  } = useSocial();
  const [logoBusy, setLogoBusy] = useState(false);
  const [bannerBusy, setBannerBusy] = useState(false);
  const [logoBroken, setLogoBroken] = useState(false);
  const [bannerBroken, setBannerBroken] = useState(false);
  const logoRef = useRef<HTMLInputElement | null>(null);
  const bannerRef = useRef<HTMLInputElement | null>(null);

  const signedIn = socialStatus === "signed-in" && socialProfile !== null;
  const sharedLogo =
    !logoBroken && socialProfile?.profile_logo ? socialProfile.profile_logo : null;
  const sharedBanner =
    !bannerBroken && socialProfile?.profile_banner ? socialProfile.profile_banner : null;

  async function pickShared(file: File | undefined, target: "logo" | "banner") {
    if (!file) return;
    const setBusy = target === "logo" ? setLogoBusy : setBannerBusy;
    setBusy(true);
    try {
      await uploadProfileImage(file, target);
      if (target === "logo") setLogoBroken(false);
      else setBannerBroken(false);
      notify(
        target === "logo"
          ? "Logo saved — your friends can see it"
          : "Banner saved — your friends can see it"
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function clearShared(target: "logo" | "banner") {
    const setBusy = target === "logo" ? setLogoBusy : setBannerBusy;
    setBusy(true);
    try {
      await removeProfileImage(target);
      notify(target === "logo" ? "Logo removed" : "Banner removed");
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(async () => {
    try {
      const [
        loadedStats,
        loadedSessions,
        loadedAchievements,
        loadedActivity,
        loadedWeek,
        loadedPoints,
        settings,
      ] = await Promise.all([
        api.stats(),
        api.recentSessions(8),
        api.profileAchievements(18),
        api.activityHeatmap(182),
        api.weeklyReport(7),
        api.achievementPoints().catch(() => null),
        api.settings().catch(() => ({}) as Record<string, string>),
      ]);
      setPoints(loadedPoints);
      if (profile) setFrame(settings[`profile_frame_${profile.id}`] ?? "none");
      setStats(loadedStats);
      setSessions(loadedSessions);
      setAchievements(loadedAchievements);
      setActivity(loadedActivity);
      setWeek(loadedWeek);
    } catch (error) {
      notify(String(error));
    }
  }, [notify, profile]);

  useEffect(() => {
    void load();
  }, [load, profile?.id]);

  useEffect(() => {
    const pending = [
      listen("session-started", () => void load()),
      listen("session-ended", () => void load()),
    ];
    return () => {
      pending.forEach((item) =>
        item.then((unlisten) => unlisten()).catch(() => undefined)
      );
    };
  }, [load]);

  const completion =
    stats && stats.totalAchievements > 0
      ? Math.round((stats.unlockedAchievements / stats.totalAchievements) * 100)
      : 0;

  const sortedGames = useMemo(() => {
    const query = shelfQuery.trim().toLowerCase();
    return [...games]
      .filter((game) => !query || game.title.toLowerCase().includes(query))
      .sort((a, b) => {
        if (shelfSort === "recent") {
          return (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || a.title.localeCompare(b.title);
        }
        if (shelfSort === "name") return a.title.localeCompare(b.title);
        return (
          b.totalSeconds - a.totalSeconds ||
          (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) ||
          a.title.localeCompare(b.title)
        );
      });
  }, [games, shelfQuery, shelfSort]);

  /** Most-played game that has Steam art, used as the banner behind the profile. */
  const bannerGame = useMemo(
    () => sortedGames.find((game) => game.appid != null) ?? null,
    [sortedGames]
  );

  const gameById = useMemo(() => {
    const map = new Map<number, Game>();
    for (const game of games) map.set(game.id, game);
    return map;
  }, [games]);

  const mostPlayed = sortedGames[0] ?? null;

  const heatmapWeeks = useMemo<HeatCell[][]>(() => {
    const byDay = new Map(activity.map((day) => [day.date, day.seconds]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(start.getDate() - 181);
    start.setDate(start.getDate() - start.getDay());

    const weeks: HeatCell[][] = [];
    let week: HeatCell[] = [];
    for (const cursor = new Date(start); cursor <= today; cursor.setDate(cursor.getDate() + 1)) {
      const key = dayKey(cursor);
      const seconds = byDay.get(key) ?? 0;
      week.push({
        key,
        seconds,
        label: `${seconds ? formatPlaytime(seconds) : "No playtime"} · ${cursor.toLocaleDateString(
          undefined,
          { month: "short", day: "numeric" }
        )}`,
      });
      if (cursor.getDay() === 6) {
        weeks.push(week);
        week = [];
      }
    }
    if (week.length > 0) weeks.push(week);
    return weeks;
  }, [activity]);

  const heatTotal = activity.reduce((sum, day) => sum + day.seconds, 0);
  const activeDays = activity.filter((day) => day.seconds > 0).length;
  const streak = useMemo(() => {
    const byDay = new Set(activity.filter((day) => day.seconds > 0).map((day) => day.date));
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    // Today may not have playtime yet, so a run ending yesterday still counts.
    if (!byDay.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
    let count = 0;
    while (byDay.has(dayKey(cursor))) {
      count += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return count;
  }, [activity]);

  function openEditor() {
    if (!profile) return;
    setDraftName(profile.name);
    setDraftBio(profile.bio ?? "");
    setDraftAccent(profile.accent);
    setDraftAvatar(profile.avatar);
    setEditing(true);
  }

  async function pickAvatar(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      notify("Pick a PNG, JPEG or WebP image.");
      return;
    }
    try {
      setDraftAvatar(await downscaleToDataUrl(file));
    } catch (error) {
      notify(String(error));
    }
  }

  async function save() {
    if (!profile) return;
    setSaving(true);
    try {
      await api.updateProfile(
        profile.id,
        draftName,
        draftAccent,
        draftAvatar,
        draftBio
      );
      await onChanged();
      setEditing(false);
      notify("Profile updated");
    } catch (error) {
      notify(String(error));
    } finally {
      setSaving(false);
    }
  }

  if (!profile) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>Profile</h1>
            <p className="subtle">Kestrel is still setting up your local profile.</p>
          </div>
        </header>
      </div>
    );
  }

  const memberSince = new Date(profile.createdAt * 1000).toLocaleDateString(
    undefined,
    { month: "long", year: "numeric" }
  );

  return (
    <div className="page profile-page">
      <section className="profile-cover">
        {sharedBanner ? (
          <img
            className="profile-cover-img profile-cover-banner"
            src={sharedBanner}
            alt=""
            onError={() => setBannerBroken(true)}
          />
        ) : (
          bannerGame && (
            <CatalogueImage
              title={bannerGame.title}
              appid={bannerGame.appid}
              variant="hero"
              sources={[bannerGame.coverUrl]}
              className="profile-cover-img"
            />
          )
        )}
        <div className="profile-cover-scrim" />

        <div className="profile-cover-actions">
          <button type="button" className="btn ghost" onClick={openEditor}>
            Edit profile
          </button>
          <button type="button" className="btn primary" onClick={onOpenLibrary}>
            Open library
          </button>
        </div>

        <div className="profile-identity">
          <Avatar
            name={profile.name}
            src={sharedLogo ?? profile.avatar}
            accent={profile.accent}
            size="xl"
            className={`profile-avatar frame-${frame}`}
          />
          <div className="profile-identity-text">
            <div className="profile-name-row">
              <h1>{profile.name}</h1>
              <span className="profile-chip">
                {signedIn ? "Shared with friends" : "This device only"}
              </span>
              <span className="profile-points-chip">
                {formatPoints(points?.total ?? 0)} pts
              </span>
            </div>
            <p className="profile-meta">
              Member since {memberSince} · {stats?.games ?? games.length} games ·{" "}
              {formatPlaytime(stats?.totalSeconds ?? 0)} played
            </p>
            {profile.bio && <p className="profile-bio">{profile.bio}</p>}
          </div>
        </div>
      </section>

      <div className="profile-body">
        <div className="profile-main">
          <div className="profile-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "library"}
              className={`profile-tab ${tab === "library" ? "active" : ""}`}
              onClick={() => setTab("library")}
            >
              Library
              <span className="profile-tab-count">{games.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "achievements"}
              className={`profile-tab ${tab === "achievements" ? "active" : ""}`}
              onClick={() => setTab("achievements")}
            >
              Highlights
              <span className="profile-tab-count">{achievements.length}</span>
            </button>
          </div>

          {tab === "library" && (
            <div className="profile-toolbar">
              <input
                type="search"
                className="profile-filter"
                value={shelfQuery}
                onChange={(event) => setShelfQuery(event.target.value)}
                placeholder="Filter library"
                aria-label="Filter library"
              />
              <label className="profile-sort">
                Sort by
                <select
                  value={shelfSort}
                  onChange={(event) =>
                    setShelfSort(event.target.value as "recent" | "playtime" | "name")
                  }
                >
                  <option value="playtime">Playtime</option>
                  <option value="recent">Played recently</option>
                  <option value="name">Name</option>
                </select>
              </label>
              <span className="profile-count">
                Library <b>{games.length}</b>
              </span>
            </div>
          )}

          {tab === "library" ? (
            games.length === 0 ? (
              <div className="empty">
                <h2>Nothing here yet</h2>
                <p>Scan your drives or add an executable and your shelf fills up.</p>
                <div className="empty-actions">
                  <button type="button" className="btn primary" onClick={onOpenLibrary}>
                    Go to library
                  </button>
                </div>
              </div>
            ) : (
              <div className="profile-shelf">
                {sortedGames.map((game) => (
                  <button
                    key={game.id}
                    type="button"
                    className="profile-tile"
                    onClick={() => onOpenGame(game.id)}
                    title={`${game.title} · ${formatPlaytime(game.totalSeconds)}`}
                  >
                    <CatalogueImage
                      title={game.title}
                      appid={game.appid}
                      sources={[game.coverUrl]}
                      variant="poster"
                    />
                    <span className="profile-tile-time">
                      {hoursLabel(game.totalSeconds)}
                    </span>
                    <span className="profile-tile-title">{game.title}</span>
                  </button>
                ))}
              </div>
            )
          ) : achievements.length === 0 ? (
            <div className="empty">
              <h2>No achievements unlocked yet</h2>
              <p>
                Sync a game from its detail page and Kestrel will collect what you have
                earned. Unlocks show up here as you play.
              </p>
              <div className="empty-actions">
                <button type="button" className="btn primary" onClick={onOpenLibrary}>
                  Pick a game
                </button>
              </div>
            </div>
          ) : (
            <div className="profile-achievements">
              {achievements.map((item) => (
                <div className="pach" key={item.id}>
                  {item.iconUrl ? (
                    <img className="pach-icon" src={item.iconUrl} alt="" loading="lazy" />
                  ) : (
                    <span className="pach-icon pach-icon--fallback">
                      {initials(item.title)}
                    </span>
                  )}
                  <div className="pach-text">
                    <span className="pach-title">{item.title}</span>
                    <span className="pach-game">{item.gameTitle}</span>
                  </div>
                  <div className="pach-meta">
                    {(() => {
                      const rarity = rarityOf(item.globalPercent);
                      return (
                        <span
                          className={`rarity-chip rarity-${rarity.key}`}
                          title={`${rarity.label} · ${rarity.points} points`}
                        >
                          {rarity.label} +{rarity.points}
                        </span>
                      );
                    })()}
                    {item.globalPercent != null && (
                      <span className="pach-percent">
                        {item.globalPercent.toFixed(1)}%
                      </span>
                    )}
                    <span className="subtle tiny">
                      {item.unlockTime ? formatDate(item.unlockTime) : "Unlocked"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <section className="panel heatmap-panel">
            <div className="panel-head">
              <div>
                <h2>Play activity</h2>
                <p className="subtle">
                  Last 6 months · {activeDays} active day{activeDays === 1 ? "" : "s"} ·{" "}
                  {formatPlaytime(heatTotal)} tracked
                </p>
              </div>
              <span className={`heat-streak ${streak > 0 ? "on" : ""}`}>
                {streak > 0 ? `${streak}-day streak` : "No streak yet"}
              </span>
            </div>
            <div className="heatmap" role="img" aria-label="Daily playtime heatmap">
              {heatmapWeeks.map((week, weekIndex) => (
                <div className="heat-week" key={weekIndex}>
                  {week.map((cell) => (
                    <span
                      key={cell.key}
                      className={`heat-cell heat-${heatLevel(cell.seconds)}`}
                      title={cell.label}
                    />
                  ))}
                </div>
              ))}
            </div>
            <div className="heat-legend">
              <span>Less</span>
              {[0, 1, 2, 3, 4].map((level) => (
                <span key={level} className={`heat-cell heat-${level}`} />
              ))}
              <span>More</span>
            </div>
          </section>
        </div>

        <aside className="profile-rail">
          <section className="rail-card points-card">
            <h2 className="rail-title">Kestrel points</h2>
            <div className="points-total">{formatPoints(points?.total ?? 0)}</div>
            <span className="rail-note">
              From {points?.unlocked ?? 0} unlocked achievement
              {(points?.unlocked ?? 0) === 1 ? "" : "s"} · rarer ones score more
            </span>
            {points && points.tiers.length > 0 && (
              <div className="points-tiers">
                {points.tiers.map((tier) => (
                  <div className={`points-tier rarity-${tier.key}`} key={tier.key}>
                    <span className="points-tier-name">{tier.label}</span>
                    <span className="points-tier-count">
                      {tier.count} × {tier.pointsEach}
                    </span>
                    <span className="points-tier-value">+{tier.points}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rail-card">
            <h2 className="rail-title">Stats</h2>
            <div className="rail-achievement">
              <span className="rail-label">Achievements unlocked</span>
              <div className="rail-big">
                {stats?.unlockedAchievements ?? 0}
                <span className="rail-big-sub">/ {stats?.totalAchievements ?? 0}</span>
              </div>
              <div className="rail-bar">
                <span style={{ width: `${completion}%` }} />
              </div>
              <span className="rail-note">{completion}% complete</span>
            </div>
            <div className="rail-stat">
              <span>Total playtime</span>
              <strong>{formatPlaytime(stats?.totalSeconds ?? 0)}</strong>
            </div>
            <div className="rail-stat">
              <span>Games owned</span>
              <strong>{stats?.games ?? games.length}</strong>
            </div>
            <div className="rail-stat">
              <span>Most played</span>
              <strong className="rail-ellipsis">
                {mostPlayed ? mostPlayed.title : "—"}
              </strong>
            </div>
          </section>

          <section className="rail-card">
            <h2 className="rail-title">This week</h2>
            <div className="rail-big">{formatPlaytime(week?.seconds ?? 0)}</div>
            <span className="rail-note">
              {week?.sessions ?? 0} session{week?.sessions === 1 ? "" : "s"} ·{" "}
              {week?.unlockedToday ?? 0} unlocked today
            </span>
            {week && week.top.length > 0 && (
              <div className="week-bars">
                {week.top.slice(0, 3).map((item) => (
                  <div className="week-bar" key={item.title}>
                    <span className="week-bar-title">{item.title}</span>
                    <span className="week-bar-track">
                      <span
                        style={{
                          width: `${Math.max(
                            6,
                            Math.round((item.seconds / Math.max(1, week.top[0].seconds)) * 100)
                          )}%`,
                        }}
                      />
                    </span>
                    <span className="week-bar-time">{formatPlaytime(item.seconds)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>

      {editing && (
        <div className="modal-overlay" onClick={() => setEditing(false)}>
          <div className="modal profile-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>Edit profile</h2>
                <p className="subtle">
                  {signedIn
                    ? "Only your friends can see your profile."
                    : "Saved on this PC only — sign in to share with friends."}
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setEditing(false)}
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <div className="profile-edit">
              <div className="profile-avatar-edit">
                <Avatar
                  name={draftName || profile.name}
                  src={signedIn ? sharedLogo : draftAvatar}
                  accent={draftAccent}
                  size="xl"
                  className={`profile-avatar frame-${frame}`}
                />
                <div className="profile-avatar-actions">
                  <button
                    type="button"
                    className="btn ghost btn-sm"
                    disabled={signedIn && logoBusy}
                    onClick={() => (signedIn ? logoRef.current : fileRef.current)?.click()}
                  >
                    {signedIn && logoBusy ? "Saving…" : "Upload picture"}
                  </button>
                  {(signedIn ? sharedLogo : draftAvatar) && (
                    <button
                      type="button"
                      className="btn ghost btn-sm"
                      disabled={signedIn && logoBusy}
                      onClick={() => {
                        if (signedIn) void clearShared("logo");
                        else setDraftAvatar(null);
                      }}
                    >
                      Remove
                    </button>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="visually-hidden"
                    onChange={(event) => {
                      void pickAvatar(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                  <input
                    ref={logoRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="visually-hidden"
                    onChange={(event) => {
                      void pickShared(event.target.files?.[0], "logo");
                      event.target.value = "";
                    }}
                  />
                  <span className="hint">
                    {signedIn
                      ? "Square image or animated GIF. Your friends see this."
                      : "Cropped square, saved on this PC."}
                  </span>
                </div>
              </div>

              <div className="field">
                <label htmlFor="profile-name">Display name</label>
                <input
                  id="profile-name"
                  value={draftName}
                  maxLength={32}
                  onChange={(event) => setDraftName(event.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="profile-bio">Status line</label>
                <textarea
                  id="profile-bio"
                  className="input-area"
                  value={draftBio}
                  maxLength={140}
                  rows={2}
                  placeholder="Playing through Hades for the fifth time."
                  onChange={(event) => setDraftBio(event.target.value)}
                />
                <span className="hint">{draftBio.length}/140</span>
              </div>

              <div className="field">
                <label>Accent</label>
                <div className="swatches">
                  {ACCENTS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch ${draftAccent === color ? "active" : ""}`}
                      style={{ background: color }}
                      onClick={() => setDraftAccent(color)}
                      aria-label={`Accent ${color}`}
                    />
                  ))}
                </div>
              </div>

              <div className="field">
                <label>Avatar frame</label>
                <div className="chips">
                  {FRAMES.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`chip ${frame === item.key ? "active" : ""}`}
                      onClick={() => {
                        setFrame(item.key);
                        void api
                          .setSetting(`profile_frame_${profile.id}`, item.key)
                          .catch(() => undefined);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <label htmlFor="profile-banner">Banner</label>
                {!signedIn ? (
                  <p className="hint">
                    Sign in from Settings to share a banner with your friends.
                  </p>
                ) : (
                  <div className="profile-share">
                    <div className="profile-share-row">
                      <span className="profile-share-thumb">
                        {sharedBanner ? (
                          <img
                            src={sharedBanner}
                            alt=""
                            onError={() => setBannerBroken(true)}
                          />
                        ) : (
                          <span className="profile-share-empty">—</span>
                        )}
                      </span>
                      <div className="profile-share-text">
                        <span className="hint">
                          Wide image or animated GIF behind your profile header.
                        </span>
                      </div>
                      <div className="profile-share-actions">
                        <button
                          type="button"
                          className="btn ghost btn-sm"
                          disabled={bannerBusy}
                          onClick={() => bannerRef.current?.click()}
                        >
                          {bannerBusy ? "Saving…" : sharedBanner ? "Replace" : "Upload"}
                        </button>
                        {sharedBanner && (
                          <button
                            type="button"
                            className="btn ghost btn-sm"
                            disabled={bannerBusy}
                            onClick={() => void clearShared("banner")}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <input
                        ref={bannerRef}
                        id="profile-banner"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="visually-hidden"
                        onChange={(event) => {
                          void pickShared(event.target.files?.[0], "banner");
                          event.target.value = "";
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="modal-foot">
              <span className="subtle tiny">
                {signedIn ? "Visible only to your friends." : "Saved on this PC only."}
              </span>
              <div className="head-actions">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={save}
                  disabled={saving || !draftName.trim()}
                >
                  {saving ? "Saving…" : "Save profile"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
