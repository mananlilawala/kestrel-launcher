import { useCallback, useEffect, useMemo, useState } from "react";
import type { FriendProfileData } from "../social";
import { isFriendOnline, LIVE_SESSION_CUTOFF_MS, loadFriendProfile } from "../social";
import { formatDate, formatPlaytime, initials } from "../format";
import { formatPoints } from "../points";
import Avatar from "../components/Avatar";
import { CatalogueImage } from "../components/CatalogueImage";

interface FriendProfileProps {
  userId: string;
  onBack: () => void;
  onMessage?: (userId: string) => void;
  notify: (message: string) => void;
}

type TabKey = "library" | "achievements";

interface FriendGame {
  title: string;
  appid: number | null;
  seconds: number;
  lastPlayedAt: number;
}

interface HeatCell {
  key: string;
  seconds: number;
  label: string;
}

function secondsOf(startIso: string, endIso: string | null, lastSeen: string): number {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso ?? lastSeen).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.floor((end - start) / 1000);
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

/** Friend profile matching the user's own Profile layout: Library/Highlights, heatmap, points, stats, and weekly breakdown. */
export default function FriendProfile({
  userId,
  onBack,
  onMessage,
  notify,
}: FriendProfileProps) {
  const [data, setData] = useState<FriendProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [bannerBroken, setBannerBroken] = useState(false);
  const [tab, setTab] = useState<TabKey>("library");
  const [shelfQuery, setShelfQuery] = useState("");
  const [shelfSort, setShelfSort] = useState<"recent" | "playtime" | "name">("playtime");

  const load = useCallback(async () => {
    try {
      setData(await loadFriendProfile(userId));
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [notify, userId]);

  useEffect(() => {
    setLoading(true);
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const friend = data?.friend ?? null;

  const dedupedSessions = useMemo(() => {
    if (!data) return [];
    const seen = new Set<string>();
    const out: FriendProfileData["sessions"] = [];
    for (const row of data.sessions) {
      if (seen.has(row.session_key)) continue;
      seen.add(row.session_key);
      out.push(row);
    }
    return out;
  }, [data]);

  const games = useMemo<FriendGame[]>(() => {
    const byTitle = new Map<string, FriendGame>();
    for (const row of dedupedSessions) {
      const secs = secondsOf(row.started_at, row.ended_at, row.last_seen);
      const lastTs = Math.floor(new Date(row.last_seen).getTime() / 1000) || 0;
      const existing = byTitle.get(row.game_title);
      if (existing) {
        existing.seconds += secs;
        if (lastTs > existing.lastPlayedAt) existing.lastPlayedAt = lastTs;
        if (!existing.appid && row.appid) existing.appid = row.appid;
      } else {
        byTitle.set(row.game_title, {
          title: row.game_title,
          appid: row.appid,
          seconds: secs,
          lastPlayedAt: lastTs,
        });
      }
    }
    return Array.from(byTitle.values());
  }, [dedupedSessions]);

  const sortedGames = useMemo(() => {
    const needle = shelfQuery.trim().toLowerCase();
    const filtered = needle
      ? games.filter((g) => g.title.toLowerCase().includes(needle))
      : [...games];
    filtered.sort((a, b) => {
      if (shelfSort === "playtime") return b.seconds - a.seconds;
      if (shelfSort === "name") return a.title.localeCompare(b.title);
      return b.lastPlayedAt - a.lastPlayedAt;
    });
    return filtered;
  }, [games, shelfQuery, shelfSort]);

  const totalSeconds = useMemo(
    () => games.reduce((sum, g) => sum + g.seconds, 0),
    [games]
  );

  const mostPlayed = useMemo(() => {
    if (games.length === 0) return null;
    return games.reduce((best, g) => (g.seconds > best.seconds ? g : best), games[0]);
  }, [games]);

  const { heatmapWeeks, activeDays, heatTotal, streak } = useMemo(() => {
    const byDay = new Map<string, number>();
    for (const row of dedupedSessions) {
      const secs = secondsOf(row.started_at, row.ended_at, row.last_seen);
      if (secs <= 0) continue;
      const d = new Date(row.started_at);
      if (!Number.isFinite(d.getTime())) continue;
      const key = dayKey(d);
      byDay.set(key, (byDay.get(key) ?? 0) + secs);
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const totalWeeks = 26;
    const endSundayOffset = 6 - today.getDay();
    const start = new Date(today);
    start.setDate(today.getDate() - (totalWeeks * 7 - 1) + endSundayOffset);

    const weeks: HeatCell[][] = [];
    let daysActive = 0;
    let total = 0;

    for (let w = 0; w < totalWeeks; w++) {
      const col: HeatCell[] = [];
      for (let d = 0; d < 7; d++) {
        const cellDate = new Date(start);
        cellDate.setDate(start.getDate() + w * 7 + d);
        const key = dayKey(cellDate);
        const isFuture = cellDate.getTime() > today.getTime();
        const secs = isFuture ? 0 : byDay.get(key) ?? 0;
        if (secs > 0) {
          daysActive += 1;
          total += secs;
        }
        const label = isFuture
          ? ""
          : `${cellDate.toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
            })} · ${secs > 0 ? formatPlaytime(secs) : "No playtime"}`;
        col.push({ key, seconds: secs, label });
      }
      weeks.push(col);
    }

    let currentStreak = 0;
    const cursor = new Date(today);
    if ((byDay.get(dayKey(cursor)) ?? 0) === 0) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while ((byDay.get(dayKey(cursor)) ?? 0) > 0) {
      currentStreak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }

    return {
      heatmapWeeks: weeks,
      activeDays: daysActive,
      heatTotal: total,
      streak: currentStreak,
    };
  }, [dedupedSessions]);

  const weekReport = useMemo(() => {
    const cutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const todayPrefix = dayKey(new Date());
    let seconds = 0;
    let sessions = 0;
    const byGame = new Map<string, number>();

    for (const row of dedupedSessions) {
      const startMs = new Date(row.started_at).getTime();
      if (!Number.isFinite(startMs) || startMs < cutoffMs) continue;
      const secs = secondsOf(row.started_at, row.ended_at, row.last_seen);
      seconds += secs;
      sessions += 1;
      byGame.set(row.game_title, (byGame.get(row.game_title) ?? 0) + secs);
    }

    const top = Array.from(byGame.entries())
      .map(([title, secs]) => ({ title, seconds: secs }))
      .sort((a, b) => b.seconds - a.seconds);

    const unlockedToday = (data?.unlocks ?? []).filter((u) => {
      const d = new Date(u.unlocked_at);
      return Number.isFinite(d.getTime()) && dayKey(d) === todayPrefix;
    }).length;

    return { seconds, sessions, unlockedToday, top };
  }, [dedupedSessions, data]);

  const unlocks = data?.unlocks ?? [];
  const totalPoints = unlocks.length * 5;

  const live = useMemo(() => {
    const cutoff = Date.now() - LIVE_SESSION_CUTOFF_MS;
    return (
      data?.sessions.find(
        (row) => !row.ended_at && new Date(row.last_seen).getTime() > cutoff
      ) ?? null
    );
  }, [data]);

  const isOnline = !live && friend ? isFriendOnline(friend) : false;

  if (loading && !data) {
    return (
      <div className="page">
        <p className="subtle">Loading profile…</p>
      </div>
    );
  }

  if (!friend) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>Profile not found</h1>
            <p className="subtle">This player is not on your friend list any more.</p>
          </div>
          <button type="button" className="btn ghost" onClick={onBack}>
            Back to friends
          </button>
        </header>
      </div>
    );
  }

  const accent = friend.accent || "#e11d2e";

  return (
    <div className="page profile-page friend-profile">
      <section className="friend-cover" style={{ borderColor: `${accent}55` }}>
        {friend.profile_banner && !bannerBroken ? (
          <img
            className="friend-cover-img"
            src={friend.profile_banner}
            alt=""
            onError={() => setBannerBroken(true)}
          />
        ) : null}
        <div className="friend-cover-fill" style={{ background: accent }} />
        <div className="friend-cover-actions">
          <button type="button" className="btn ghost" onClick={onBack}>
            ← Friends
          </button>
          {onMessage && (
            <button
              type="button"
              className="btn primary"
              onClick={() => onMessage(friend.id)}
            >
              Message
            </button>
          )}
        </div>
        <div className="friend-identity">
          <Avatar
            name={friend.display_name}
            src={friend.profile_logo}
            accent={accent}
            size="xl"
          />
          <div className="friend-identity-text">
            <div className="friend-name-row">
              <h1>{friend.display_name}</h1>
              {live ? (
                <span className="friend-chip friend-chip--live">
                  <span className="live-dot" aria-hidden="true" /> In game
                </span>
              ) : isOnline ? (
                <span className="friend-chip friend-chip--online">
                  <span className="live-dot" aria-hidden="true" /> Online
                </span>
              ) : (
                <span className="friend-chip">Offline</span>
              )}
              <span className="profile-points-chip">
                {formatPoints(totalPoints)} pts
              </span>
            </div>
            <p className="friend-meta">
              {live
                ? `Playing ${live.game_title}`
                : isOnline
                  ? "Online in Kestrel"
                  : friend.share_activity
                    ? "Activity shared with friends"
                    : "Activity hidden"}
              {friend.updated_at
                ? ` · Updated ${formatDate(Math.floor(new Date(friend.updated_at).getTime() / 1000))}`
                : ""}
            </p>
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
              <span className="profile-tab-count">{unlocks.length}</span>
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
                <h2>No games shared yet</h2>
                <p>Sessions will appear here once {friend.display_name} plays a game.</p>
              </div>
            ) : (
              <div className="profile-shelf">
                {sortedGames.map((game) => (
                  <div
                    key={game.title}
                    className="profile-tile"
                    title={`${game.title} · ${formatPlaytime(game.seconds)}`}
                  >
                    <CatalogueImage
                      title={game.title}
                      appid={game.appid}
                      sources={[]}
                      variant="poster"
                    />
                    <span className="profile-tile-time">
                      {hoursLabel(game.seconds)}
                    </span>
                    <span className="profile-tile-title">{game.title}</span>
                  </div>
                ))}
              </div>
            )
          ) : unlocks.length === 0 ? (
            <div className="empty">
              <h2>No achievements shared yet</h2>
              <p>Unlocked achievements will appear here as {friend.display_name} plays.</p>
            </div>
          ) : (
            <div className="profile-achievements">
              {unlocks.map((item) => (
                <div className="pach" key={item.id}>
                  {item.icon_url ? (
                    <img className="pach-icon" src={item.icon_url} alt="" loading="lazy" />
                  ) : (
                    <span className="pach-icon pach-icon--fallback">
                      {initials(item.title)}
                    </span>
                  )}
                  <div className="pach-text">
                    <span className="pach-title">{item.title}</span>
                    <span className="pach-game">{item.game_title}</span>
                  </div>
                  <div className="pach-meta">
                    <span className="rarity-chip rarity-common">Common +5</span>
                    <span className="subtle tiny">
                      {formatDate(Math.floor(new Date(item.unlocked_at).getTime() / 1000))}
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
            <div className="points-total">{formatPoints(totalPoints)}</div>
            <span className="rail-note">
              From {unlocks.length} unlocked achievement
              {unlocks.length === 1 ? "" : "s"}
            </span>
            {unlocks.length > 0 && (
              <div className="points-tiers">
                <div className="points-tier rarity-common">
                  <span className="points-tier-name">Common</span>
                  <span className="points-tier-count">{unlocks.length} × 5</span>
                  <span className="points-tier-value">+{totalPoints}</span>
                </div>
              </div>
            )}
          </section>

          <section className="rail-card">
            <h2 className="rail-title">Stats</h2>
            <div className="rail-achievement">
              <span className="rail-label">Achievements unlocked</span>
              <div className="rail-big">{unlocks.length}</div>
            </div>
            <div className="rail-stat">
              <span>Total playtime</span>
              <strong>{formatPlaytime(totalSeconds)}</strong>
            </div>
            <div className="rail-stat">
              <span>Games played</span>
              <strong>{games.length}</strong>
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
            <div className="rail-big">{formatPlaytime(weekReport.seconds)}</div>
            <span className="rail-note">
              {weekReport.sessions} session{weekReport.sessions === 1 ? "" : "s"} ·{" "}
              {weekReport.unlockedToday} unlocked today
            </span>
            {weekReport.top.length > 0 && (
              <div className="week-bars">
                {weekReport.top.slice(0, 3).map((item) => (
                  <div className="week-bar" key={item.title}>
                    <span className="week-bar-title">{item.title}</span>
                    <span className="week-bar-track">
                      <span
                        style={{
                          width: `${Math.max(
                            6,
                            Math.round((item.seconds / Math.max(1, weekReport.top[0].seconds)) * 100)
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
    </div>
  );
}
