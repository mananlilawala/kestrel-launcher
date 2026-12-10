import { useCallback, useEffect, useMemo, useState } from "react";
import type { FriendProfileData } from "../social";
import { loadFriendProfile } from "../social";
import { formatDate, formatPlaytime, initials } from "../format";
import Avatar from "../components/Avatar";
import { CatalogueImage } from "../components/CatalogueImage";

interface FriendProfileProps {
  userId: string;
  onBack: () => void;
  notify: (message: string) => void;
}

function secondsOf(startIso: string, endIso: string | null, lastSeen: string): number {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso ?? lastSeen).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.floor((end - start) / 1000);
}

/** The whole profile of another player: header, playtime, games and achievements. */
export default function FriendProfile({ userId, onBack, notify }: FriendProfileProps) {
  const [data, setData] = useState<FriendProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [bannerBroken, setBannerBroken] = useState(false);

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

  const stats = useMemo(() => {
    if (!data) return { seconds: 0, sessions: 0, games: 0 };
    const seen = new Set<string>();
    let seconds = 0;
    let sessions = 0;
    const games = new Set<string>();
    for (const row of data.sessions) {
      if (seen.has(row.session_key)) continue;
      seen.add(row.session_key);
      games.add(row.game_title);
      if (row.ended_at) {
        seconds += secondsOf(row.started_at, row.ended_at, row.last_seen);
        sessions += 1;
      }
    }
    return { seconds, sessions, games: games.size };
  }, [data]);

  const recentGames = useMemo(() => {
    if (!data) return [];
    const seen = new Set<string>();
    const out: FriendProfileData["sessions"] = [];
    for (const row of data.sessions) {
      if (seen.has(row.game_title)) continue;
      seen.add(row.game_title);
      out.push(row);
      if (out.length >= 8) break;
    }
    return out;
  }, [data]);

  const live = useMemo(() => {
    const cutoff = Date.now() - 12 * 60 * 1000;
    return (
      data?.sessions.find(
        (row) => !row.ended_at && new Date(row.last_seen).getTime() > cutoff
      ) ?? null
    );
  }, [data]);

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

  const accent = friend.accent || "#da70d6";

  return (
    <div className="page friend-profile">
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
              ) : (
                <span className="friend-chip">Offline</span>
              )}
            </div>
            <p className="friend-meta">
              {live
                ? `Playing ${live.game_title}`
                : friend.share_activity
                  ? "Activity shared with friends"
                  : "Activity hidden"}
              {friend.updated_at ? ` · Updated ${formatDate(Math.floor(new Date(friend.updated_at).getTime() / 1000))}` : ""}
            </p>
          </div>
        </div>
      </section>

      <div className="friend-stats">
        <div className="friend-stat">
          <span>Playtime</span>
          <strong>{formatPlaytime(stats.seconds)}</strong>
        </div>
        <div className="friend-stat">
          <span>Sessions</span>
          <strong>{stats.sessions}</strong>
        </div>
        <div className="friend-stat">
          <span>Games played</span>
          <strong>{stats.games}</strong>
        </div>
        <div className="friend-stat">
          <span>Achievements</span>
          <strong>{data?.unlocks.length ?? 0}</strong>
        </div>
      </div>

      <div className="friend-body">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Recently played</h2>
              <p className="subtle">Newest first.</p>
            </div>
          </div>
          {recentGames.length === 0 ? (
            <p className="subtle">No play sessions shared yet.</p>
          ) : (
            <div className="friend-games">
              {recentGames.map((row) => (
                <div className="friend-game" key={row.id}>
                  <span className="friend-game-thumb">
                    <CatalogueImage title={row.game_title} appid={row.appid} sources={[]} />
                  </span>
                  <div className="friend-game-text">
                    <span className="friend-game-title">{row.game_title}</span>
                    <span className="subtle tiny">
                      {formatDate(Math.floor(new Date(row.last_seen).getTime() / 1000))}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Achievements</h2>
              <p className="subtle">{data?.unlocks.length ?? 0} unlocked · newest first.</p>
            </div>
          </div>
          {!data || data.unlocks.length === 0 ? (
            <p className="subtle">No achievements shared yet.</p>
          ) : (
            <div className="friend-achievements">
              {data.unlocks.map((row) => (
                <div className="friend-ach" key={row.id} title={row.game_title}>
                  <span className="friend-ach-icon">
                    {row.icon_url ? (
                      <img src={row.icon_url} alt="" loading="lazy" />
                    ) : (
                      <span>{initials(row.title)}</span>
                    )}
                  </span>
                  <div className="friend-ach-text">
                    <span className="friend-ach-title">{row.title}</span>
                    <span className="subtle tiny">{row.game_title}</span>
                  </div>
                  <span className="subtle tiny">
                    {formatDate(Math.floor(new Date(row.unlocked_at).getTime() / 1000))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
