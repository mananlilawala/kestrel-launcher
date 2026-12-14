import { useCallback, useEffect, useMemo, useState } from "react";
import { useSocial } from "../SocialProvider";
import {
  isFriendOnline,
  loadFriendFeed,
  redeemFriendCode,
  supabase,
  type FriendFeed,
  type FriendSummary,
  type KestrelSessionRow,
} from "../social";
import { formatDate } from "../format";
import Avatar from "../components/Avatar";
import { AchievementIcon } from "../components/AchievementIcon";
import { CatalogueImage } from "../components/CatalogueImage";
import { MessageIcon } from "../components/Icons";

interface FriendsProps {
  notify: (message: string) => void;
  onOpenFriend?: (userId: string) => void;
  onMessageFriend?: (userId: string) => void;
  unreadByFriend?: Record<string, number>;
}

type StatusFilter = "all" | "ingame" | "online" | "offline";

function elapsed(startedAt: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

function relativeTime(iso?: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return null;
  return formatDate(Math.floor(ms / 1000));
}

interface EnrichedFriend {
  friend: FriendSummary;
  liveSession: KestrelSessionRow | null;
  lastSession: KestrelSessionRow | null;
  isOnline: boolean;
  lastActiveIso: string | null;
}

function newestIso(...candidates: Array<string | null | undefined>): string | null {
  let bestIso: string | null = null;
  let bestMs = -Infinity;
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = new Date(iso).getTime();
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

export default function Friends({
  notify,
  onOpenFriend,
  onMessageFriend,
  unreadByFriend = {},
}: FriendsProps) {
  const { session, profile, setSharing, refreshProfile } = useSocial();
  const [feed, setFeed] = useState<FriendFeed>({
    friends: [],
    playing: [],
    recentSessions: [],
    unlocks: [],
  });
  const [codeInput, setCodeInput] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const me = session?.user.id ?? null;

  const refresh = useCallback(async () => {
    if (!me) return;
    try {
      setFeed(await loadFriendFeed(me));
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setLoaded(true);
    }
  }, [me, notify]);

  useEffect(() => {
    void refresh();
    if (!me) return;
    const timer = window.setInterval(() => {
      // Nothing is on screen while the window is hidden, so skip the round trip.
      if (document.visibilityState === "visible") void refresh();
    }, 45_000);
    return () => window.clearInterval(timer);
  }, [refresh, me]);

  // Live presence: a friend starting or stopping a game shows up immediately
  // instead of on the next poll. Polling stays as the fallback.
  useEffect(() => {
    const client = supabase;
    if (!client || !me) return;

    let handle: number | null = null;
    const schedule = () => {
      if (handle !== null) window.clearTimeout(handle);
      handle = window.setTimeout(() => {
        handle = null;
        if (document.visibilityState === "visible") void refresh();
      }, 500);
    };

    const channel = client
      .channel(`kestrel-friends-${me}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "kestrel_sessions" },
        schedule
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "kestrel_unlocks" },
        schedule
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "kestrel_profiles" },
        schedule
      )
      .subscribe();

    return () => {
      if (handle !== null) window.clearTimeout(handle);
      void client.removeChannel(channel);
    };
  }, [me, refresh]);

  const friendById = useMemo(() => {
    const map = new Map<string, FriendSummary>();
    for (const friend of feed.friends) map.set(friend.id, friend);
    return map;
  }, [feed.friends]);

  const enriched = useMemo<EnrichedFriend[]>(() => {
    const liveByUser = new Map<string, KestrelSessionRow>();
    for (const row of feed.playing) {
      if (!liveByUser.has(row.user_id)) liveByUser.set(row.user_id, row);
    }

    const lastSessionByUser = new Map<string, KestrelSessionRow>();
    for (const row of feed.recentSessions) {
      if (!lastSessionByUser.has(row.user_id)) lastSessionByUser.set(row.user_id, row);
    }

    const lastUnlockByUser = new Map<string, string>();
    for (const row of feed.unlocks) {
      if (!lastUnlockByUser.has(row.user_id)) lastUnlockByUser.set(row.user_id, row.unlocked_at);
    }

    const now = Date.now();
    return feed.friends
      .map((friend) => {
        const liveSession = liveByUser.get(friend.id) ?? null;
        const lastSession = lastSessionByUser.get(friend.id) ?? null;
        const isOnline = !liveSession && isFriendOnline(friend, now);
        const lastActiveIso = newestIso(
          liveSession?.last_seen,
          lastSession?.ended_at ?? lastSession?.last_seen,
          lastUnlockByUser.get(friend.id),
          friend.updated_at
        );

        return { friend, liveSession, lastSession, isOnline, lastActiveIso };
      })
      .sort((a, b) => {
        // In-game first, then online, then most recently active
        const rank = (entry: EnrichedFriend) =>
          entry.liveSession ? 2 : entry.isOnline ? 1 : 0;
        const diff = rank(b) - rank(a);
        if (diff !== 0) return diff;
        const ta = a.lastActiveIso ? new Date(a.lastActiveIso).getTime() : 0;
        const tb = b.lastActiveIso ? new Date(b.lastActiveIso).getTime() : 0;
        return tb - ta;
      });
  }, [feed]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enriched.filter((entry) => {
      if (filter === "ingame" && !entry.liveSession) return false;
      if (filter === "online" && !entry.isOnline) return false;
      if (filter === "offline" && (entry.liveSession || entry.isOnline)) return false;
      if (!q) return true;
      return (
        entry.friend.display_name.toLowerCase().includes(q) ||
        (entry.liveSession?.game_title.toLowerCase().includes(q) ?? false) ||
        (entry.lastSession?.game_title.toLowerCase().includes(q) ?? false)
      );
    });
  }, [enriched, filter, search]);

  const inGameFriends = useMemo(
    () => filtered.filter((e) => e.liveSession !== null),
    [filtered]
  );
  const onlineFriends = useMemo(
    () => filtered.filter((e) => e.liveSession === null && e.isOnline),
    [filtered]
  );
  const offlineFriends = useMemo(
    () => filtered.filter((e) => e.liveSession === null && !e.isOnline),
    [filtered]
  );

  const selectedEntry = useMemo(
    () => enriched.find((e) => e.friend.id === selectedId) ?? null,
    [enriched, selectedId]
  );

  const visibleUnlocks = useMemo(() => {
    if (!selectedId) return feed.unlocks;
    return feed.unlocks.filter((u) => u.user_id === selectedId);
  }, [feed.unlocks, selectedId]);

  const selectedRecentGames = useMemo(() => {
    if (!selectedId) return [];
    const seen = new Set<string>();
    const out: KestrelSessionRow[] = [];
    for (const s of feed.recentSessions) {
      if (s.user_id !== selectedId) continue;
      if (seen.has(s.game_title)) continue;
      seen.add(s.game_title);
      out.push(s);
      if (out.length >= 4) break;
    }
    return out;
  }, [feed.recentSessions, selectedId]);

  async function copyCode() {
    if (!profile) return;
    try {
      await navigator.clipboard.writeText(profile.friend_code);
      notify("Friend code copied");
    } catch {
      notify(`Your friend code is ${profile.friend_code}`);
    }
  }

  async function addFriend() {
    const code = codeInput.trim();
    if (!code) return;
    setAdding(true);
    try {
      const result = await redeemFriendCode(code);
      if (!result.ok) {
        notify(result.error ?? "Could not add that friend");
        return;
      }
      setCodeInput("");
      notify(`${result.name ?? "Friend"} added — you can see each other now`);
      await refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setAdding(false);
    }
  }

  if (!me) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>Friends</h1>
            <p className="subtle">Sign in to connect with friends and see their activity.</p>
          </div>
        </header>
      </div>
    );
  }

  if (profile && !profile.approved) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>Friends</h1>
            <p className="subtle">Your account is currently in the approval queue.</p>
          </div>
          <button
            type="button"
            className="btn ghost"
            onClick={() =>
              void refreshProfile().then(() =>
                notify("Checked approval status")
              )
            }
          >
            Refresh status
          </button>
        </header>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Pending approval</h2>
              <p className="subtle">
                New accounts are placed in a queue to prevent database abuse. Until your
                account is approved, adding friends and cloud syncing are paused—your
                library, playtime, and achievements remain saved locally on this PC.
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const totalInGame = enriched.filter((e) => e.liveSession !== null).length;
  const totalOnline = enriched.filter((e) => e.isOnline).length;
  const totalOffline = enriched.length - totalInGame - totalOnline;

  return (
    <div className="page friends-page">
      <header className="page-head">
        <div>
          <h1>Friends</h1>
          <p className="subtle">
            {totalInGame > 0 || totalOnline > 0
              ? [
                  totalInGame > 0 ? `${totalInGame} in-game` : null,
                  totalOnline > 0 ? `${totalOnline} online` : null,
                  `${feed.friends.length} friend${feed.friends.length === 1 ? "" : "s"}`,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : `${feed.friends.length} friend${feed.friends.length === 1 ? "" : "s"} · Live status updates every 45s`}
          </p>
        </div>

        <div className="friends-header-controls">
          <input
            type="search"
            className="friends-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search friends or games…"
            aria-label="Search friends"
          />
          <div className="chips">
            {(
              [
                ["all", `All ${enriched.length}`],
                ["ingame", `In-Game ${totalInGame}`],
                ["online", `Online ${totalOnline}`],
                ["offline", `Offline ${totalOffline}`],
              ] as [StatusFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`chip ${filter === key ? "active" : ""}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="friends-layout">
        {/* Left column: Steam / Epic-style Friends Roster */}
        <section className="panel friends-roster-panel">
          {!loaded ? (
            <p className="subtle friends-empty">Loading friends…</p>
          ) : feed.friends.length === 0 ? (
            <div className="empty" style={{ padding: "32px 16px" }}>
              <h2>No friends yet</h2>
              <p className="subtle">
                Share your friend code or enter a friend&apos;s code on the right to connect.
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <p className="subtle friends-empty">No friends match your filter.</p>
          ) : (
            <div className="friends-groups">
              {inGameFriends.length > 0 && (
                <div className="friends-group">
                  <div className="friends-group-head">
                    <span>In-Game</span>
                    <span className="friends-group-count">{inGameFriends.length}</span>
                  </div>
                  <div className="friends-roster-list">
                    {inGameFriends.map(({ friend, liveSession }) => {
                      const active = selectedId === friend.id;
                      return (
                        <button
                          key={friend.id}
                          type="button"
                          className={`friend-row friend-row--ingame${active ? " active" : ""}`}
                          onClick={() =>
                            setSelectedId((prev) => (prev === friend.id ? null : friend.id))
                          }
                        >
                          <span className="friend-avatar-wrap">
                            <Avatar
                              name={friend.display_name}
                              src={friend.profile_logo}
                              accent={friend.accent}
                              size="md"
                            />
                            <span className="status-dot status-dot--ingame" />
                          </span>
                          <span className="friend-row-info">
                            <span className="friend-row-name">{friend.display_name}</span>
                            <span className="friend-row-status friend-row-status--ingame">
                              Playing {liveSession!.game_title}
                            </span>
                          </span>
                          {liveSession?.appid && (
                            <span className="friend-row-game-thumb">
                              <CatalogueImage
                                title={liveSession.game_title}
                                appid={liveSession.appid}
                                sources={[]}
                              />
                            </span>
                          )}
                          <span className="friend-playing-live">
                            <span className="live-dot" aria-hidden="true" />
                            {elapsed(liveSession!.started_at)}
                          </span>
                          {onMessageFriend && (
                            <span
                              role="button"
                              tabIndex={0}
                              className="friend-row-msg-btn"
                              title={`Message ${friend.display_name}`}
                              aria-label={`Message ${friend.display_name}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onMessageFriend(friend.id);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onMessageFriend(friend.id);
                                }
                              }}
                            >
                              <MessageIcon size={14} />
                              {(unreadByFriend[friend.id] ?? 0) > 0 && (
                                <span className="friend-msg-badge">
                                  {unreadByFriend[friend.id]}
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onlineFriends.length > 0 && (
                <div className="friends-group">
                  <div className="friends-group-head">
                    <span>Online</span>
                    <span className="friends-group-count">{onlineFriends.length}</span>
                  </div>
                  <div className="friends-roster-list">
                    {onlineFriends.map(({ friend, lastSession }) => {
                      const active = selectedId === friend.id;
                      const subtitle = lastSession
                        ? `Online · Last played ${lastSession.game_title}`
                        : "Online";

                      return (
                        <button
                          key={friend.id}
                          type="button"
                          className={`friend-row${active ? " active" : ""}`}
                          onClick={() =>
                            setSelectedId((prev) => (prev === friend.id ? null : friend.id))
                          }
                        >
                          <span className="friend-avatar-wrap">
                            <Avatar
                              name={friend.display_name}
                              src={friend.profile_logo}
                              accent={friend.accent}
                              size="md"
                            />
                            <span className="status-dot status-dot--online" />
                          </span>
                          <span className="friend-row-info">
                            <span className="friend-row-name">{friend.display_name}</span>
                            <span className="friend-row-status friend-row-status--online">
                              {subtitle}
                            </span>
                          </span>
                          {onMessageFriend && (
                            <span
                              role="button"
                              tabIndex={0}
                              className="friend-row-msg-btn"
                              title={`Message ${friend.display_name}`}
                              aria-label={`Message ${friend.display_name}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onMessageFriend(friend.id);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onMessageFriend(friend.id);
                                }
                              }}
                            >
                              <MessageIcon size={14} />
                              {(unreadByFriend[friend.id] ?? 0) > 0 && (
                                <span className="friend-msg-badge">
                                  {unreadByFriend[friend.id]}
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {offlineFriends.length > 0 && (
                <div className="friends-group">
                  <div className="friends-group-head">
                    <span>Offline</span>
                    <span className="friends-group-count">{offlineFriends.length}</span>
                  </div>
                  <div className="friends-roster-list">
                    {offlineFriends.map(({ friend, lastSession, lastActiveIso }) => {
                      const active = selectedId === friend.id;
                      const when = relativeTime(lastActiveIso);
                      const subtitle = !friend.share_activity
                        ? "Activity hidden"
                        : lastSession
                          ? `Last played ${lastSession.game_title}${when ? ` · ${when}` : ""}`
                          : when
                            ? `Last active ${when}`
                            : "Offline";

                      return (
                        <button
                          key={friend.id}
                          type="button"
                          className={`friend-row${active ? " active" : ""}`}
                          onClick={() =>
                            setSelectedId((prev) => (prev === friend.id ? null : friend.id))
                          }
                        >
                          <span className="friend-avatar-wrap">
                            <Avatar
                              name={friend.display_name}
                              src={friend.profile_logo}
                              accent={friend.accent}
                              size="md"
                            />
                            <span className="status-dot status-dot--offline" />
                          </span>
                          <span className="friend-row-info">
                            <span className="friend-row-name">{friend.display_name}</span>
                            <span className="friend-row-status">{subtitle}</span>
                          </span>
                          {onMessageFriend && (
                            <span
                              role="button"
                              tabIndex={0}
                              className="friend-row-msg-btn"
                              title={`Message ${friend.display_name}`}
                              aria-label={`Message ${friend.display_name}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onMessageFriend(friend.id);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onMessageFriend(friend.id);
                                }
                              }}
                            >
                              <MessageIcon size={14} />
                              {(unreadByFriend[friend.id] ?? 0) > 0 && (
                                <span className="friend-msg-badge">
                                  {unreadByFriend[friend.id]}
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right column: Add Friend + Inspector / Recent Unlocks */}
        <aside className="friends-side">
          {profile && (
            <section className="panel friends-add-card">
              <div className="friends-code-header">
                <div>
                  <span className="friends-label">Your friend code</span>
                  <p className="subtle tiny" style={{ marginTop: 2 }}>
                    Share to connect with friends
                  </p>
                </div>
                <button
                  type="button"
                  className="friend-code"
                  onClick={() => void copyCode()}
                  title="Click to copy"
                >
                  {profile.friend_code}
                </button>
              </div>

              <div className="friends-add-row">
                <input
                  value={codeInput}
                  onChange={(event) => setCodeInput(event.target.value.toUpperCase())}
                  placeholder="Enter friend code (e.g. ABCD1234)"
                  maxLength={12}
                  className="friends-code-input"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void addFriend();
                  }}
                />
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => void addFriend()}
                  disabled={adding || !codeInput.trim()}
                >
                  {adding ? "Adding…" : "Add"}
                </button>
              </div>

              <label className="toggle-row friends-share" style={{ marginBottom: 0 }}>
                <input
                  type="checkbox"
                  checked={profile.share_activity}
                  onChange={(event) => {
                    void setSharing(event.target.checked).catch((error: unknown) =>
                      notify(error instanceof Error ? error.message : String(error))
                    );
                  }}
                />
                <span>Share my live activity with friends</span>
              </label>
            </section>
          )}

          {selectedEntry && (
            <section className="panel friends-inspector">
              {selectedEntry.friend.profile_banner && (
                <div className="friends-inspector-banner">
                  <img src={selectedEntry.friend.profile_banner} alt="" loading="lazy" />
                </div>
              )}
              <div className="friends-inspector-head">
                <Avatar
                  name={selectedEntry.friend.display_name}
                  src={selectedEntry.friend.profile_logo}
                  accent={selectedEntry.friend.accent}
                  size="md"
                />
                <div className="friends-inspector-meta">
                  <h3>{selectedEntry.friend.display_name}</h3>
                  <span className="subtle tiny">
                    {selectedEntry.liveSession
                      ? `In-Game · ${selectedEntry.liveSession.game_title}`
                      : selectedEntry.isOnline
                        ? "Online"
                        : selectedEntry.lastActiveIso
                          ? `Last active ${relativeTime(selectedEntry.lastActiveIso)}`
                          : "Offline"}
                  </span>
                </div>
                {onMessageFriend && (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => onMessageFriend(selectedEntry.friend.id)}
                  >
                    <MessageIcon size={13} />
                    <span>Message</span>
                    {(unreadByFriend[selectedEntry.friend.id] ?? 0) > 0 && (
                      <span className="friend-msg-badge">
                        {unreadByFriend[selectedEntry.friend.id]}
                      </span>
                    )}
                  </button>
                )}
                {onOpenFriend && (
                  <button
                    type="button"
                    className="btn primary small"
                    onClick={() => onOpenFriend(selectedEntry.friend.id)}
                  >
                    Full profile
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => setSelectedId(null)}
                >
                  All
                </button>
              </div>

              {selectedRecentGames.length > 0 && (
                <div className="friends-recent-games">
                  <span className="friends-label">Recently played</span>
                  <div className="friends-recent-list">
                    {selectedRecentGames.map((s) => (
                      <div key={s.id} className="friends-recent-item">
                        <span className="friends-recent-thumb">
                          <CatalogueImage
                            title={s.game_title}
                            appid={s.appid}
                            sources={[]}
                          />
                        </span>
                        <div className="friends-recent-text">
                          <span className="friends-recent-title">{s.game_title}</span>
                          <span className="subtle tiny">
                            {relativeTime(s.ended_at ?? s.last_seen) ?? "Recently"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>
                  {selectedEntry
                    ? `${selectedEntry.friend.display_name}'s unlocks`
                    : "Recent unlocks"}
                </h2>
                <p className="subtle">Achievements earned, newest first.</p>
              </div>
            </div>

            {visibleUnlocks.length === 0 ? (
              <p className="subtle friends-empty">
                Nothing yet — unlocks appear here as soon as a friend earns one.
              </p>
            ) : (
              <div className="friends-feed">
                {visibleUnlocks.slice(0, 15).map((row) => {
                  const friend = friendById.get(row.user_id);
                  return (
                    <div className="friend-feed-row" key={row.id}>
                      <span className="friend-feed-icon">
                        <AchievementIcon
                          src={row.icon_url}
                          alt={row.title}
                          locked={false}
                        />
                      </span>
                      <div className="friend-feed-text">
                        <span className="friend-feed-title">{row.title}</span>
                        <span className="friend-feed-meta">
                          {friend?.display_name ?? "Friend"} · {row.game_title}
                        </span>
                      </div>
                      <span className="subtle tiny">
                        {formatDate(Math.floor(new Date(row.unlocked_at).getTime() / 1000))}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
