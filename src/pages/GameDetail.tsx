import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type {
  Achievement,
  CatalogueGameDetails,
  Collection,
  FpsEstimate,
  Game,
  HltbTimes,
  RunningGame,
} from "../types";
import { formatDate, formatPlaytime } from "../format";
import { formatPoints, rarityOf } from "../points";
import {
  AchievementIcon,
  AchievementIconPreload,
} from "../components/AchievementIcon";
import { CatalogueImage } from "../components/CatalogueImage";
import { DownloadOptionsModal } from "../components/DownloadOptionsModal";

interface GameDetailProps {
  gameId: number;
  running: RunningGame | null;
  onStop: (id: number) => void | Promise<void>;
  onBack: () => void;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

type Filter = "all" | "unlocked" | "locked";
type SortOption = "most_common" | "most_rare" | "recently_unlocked";
const RESOLUTIONS = [
  { key: "720p", label: "720p", scale: 1.45 },
  { key: "1080p", label: "1080p", scale: 1 },
  { key: "1440p", label: "1440p", scale: 0.66 },
  { key: "4k", label: "4K", scale: 0.36 },
] as const;

type ResolutionKey = (typeof RESOLUTIONS)[number]["key"];

function formatHours(value: number | null): string {
  if (value === null) return "—";
  if (value < 1) return "Less than an hour";
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return rounded === 1 ? "1 hour" : `${rounded} hours`;
}

type MediaItem =
  | { kind: "video"; title: string; thumb: string; url: string }
  | { kind: "image"; thumb: string; url: string };

function sanitizeAboutHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\s(?:on\w+|width|height|style)="[^"]*"/gi, "")
    .replace(/\s(?:on\w+|width|height|style)='[^']*'/gi, "");
}

export default function GameDetail({
  gameId,
  running,
  onStop,
  onBack,
  onChanged,
  notify,
}: GameDetailProps) {
  const [game, setGame] = useState<Game | null>(null);
  const [storeDetails, setStoreDetails] = useState<CatalogueGameDetails | null>(
    null
  );
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<SortOption>("most_common");
  const [search, setSearch] = useState("");
  const [revealedNames, setRevealedNames] = useState<Set<string>>(
    () => new Set()
  );
  const [lastRevealedName, setLastRevealedName] = useState<string | null>(null);
  const [appidInput, setAppidInput] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [mediaIndex, setMediaIndex] = useState(0);
  const [showDownloads, setShowDownloads] = useState(false);
  const [tab, setTab] = useState<"overview" | "achievements">("overview");
  const [playtimes, setPlaytimes] = useState<HltbTimes | null>(null);
  const [fps, setFps] = useState<FpsEstimate | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [resolution, setResolution] = useState<ResolutionKey>("1080p");

  const load = useCallback(async () => {
    try {
      const [loadedGame, loadedAchievements, loadedCollections] = await Promise.all([
        api.getGame(gameId),
        api.listAchievements(gameId),
        api.listCollections(),
      ]);
      setGame(loadedGame);
      setAchievements(loadedAchievements);
      setCollections(loadedCollections);
      setAppidInput(loadedGame.appid ? String(loadedGame.appid) : "");
      if (loadedGame.appid) {
        api
          .getCatalogueGameDetails(loadedGame.appid)
          .then(setStoreDetails)
          .catch(() => setStoreDetails(null));
      } else {
        setStoreDetails(null);
      }
    } catch (error) {
      notify(String(error));
    }
  }, [gameId, notify]);

  useEffect(() => {
    setMediaIndex(0);
    void load();
  }, [load]);

  useEffect(() => {
    const unlisten = listen<{ gameId: number }>("achievements-updated", (event) => {
      if (event.payload?.gameId === gameId) {
        void load();
      }
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, [gameId, load]);

  const gameTitle = game?.title ?? "";

  useEffect(() => {
    if (!gameTitle) return;
    let alive = true;
    setPlaytimes(null);
    api
      .howLongToBeat(gameTitle)
      .then((times) => {
        if (alive) setPlaytimes(times);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [gameTitle]);

  const mediaItems = useMemo<MediaItem[]>(() => {
    if (!storeDetails) return [];
    const items: MediaItem[] = [];
    for (const t of storeDetails.trailers) {
      items.push({
        kind: "video",
        title: t.name,
        thumb: t.thumbnail || storeDetails.headerImage,
        url: t.videoUrl,
      });
    }
    for (const s of storeDetails.screenshots) {
      items.push({ kind: "image", thumb: s, url: s });
    }
    return items;
  }, [storeDetails]);

  const activeMedia = mediaItems[mediaIndex] ?? null;

  const unlocked = achievements.filter((item) => item.unlocked).length;
  const unlockedList = useMemo(
    () => achievements.filter((item) => item.unlocked),
    [achievements]
  );
  const progress = achievements.length
    ? Math.round((unlocked / achievements.length) * 100)
    : 0;

  const isConcealed = useCallback(
    (achievement: Achievement) =>
      achievement.hidden &&
      !achievement.unlocked &&
      !revealedNames.has(achievement.apiName),
    [revealedNames]
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = achievements.filter((item) => {
      if (filter === "unlocked" && !item.unlocked) return false;
      if (filter === "locked" && item.unlocked) return false;
      if (!q) return true;
      if (isConcealed(item)) return false;
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      if (sort === "recently_unlocked") {
        if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
        return (b.unlockTime ?? 0) - (a.unlockTime ?? 0);
      }
      if (sort === "most_rare") {
        const pa = a.globalPercent ?? Number.POSITIVE_INFINITY;
        const pb = b.globalPercent ?? Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
      } else {
        const pa = a.globalPercent ?? -1;
        const pb = b.globalPercent ?? -1;
        if (pa !== pb) return pb - pa;
      }
      return a.title.localeCompare(b.title);
    });
  }, [achievements, filter, isConcealed, search, sort]);

  function revealAchievement(apiName: string) {
    setRevealedNames((prev) => {
      const next = new Set(prev);
      next.add(apiName);
      return next;
    });
    setLastRevealedName(apiName);
  }

  async function linkExe() {
    if (!game) return;
    try {
      const picked = await open({
        multiple: false,
        title: `Select executable for ${game.title}`,
        filters: [{ name: "Executables", extensions: ["exe"] }],
      });
      if (typeof picked !== "string") return;
      const updated = await api.linkGameExe(game.id, picked);
      setGame(updated);
      await onChanged();
      notify(`Linked executable for ${game.title}`);
    } catch (error) {
      notify(String(error));
    }
  }

  async function play() {
    setLaunching(true);
    try {
      await api.launchGame(gameId);
      notify("Game launched — playtime & achievements are being watched");
      await onChanged();
      void load();
    } catch (error) {
      notify(String(error));
    } finally {
      setLaunching(false);
    }
  }

  async function sync() {
    setSyncing(true);
    try {
      const outcome = await api.syncAchievements(gameId);
      await load();
      await onChanged();
      notify(
        `Synced ${outcome.total} achievements · ${outcome.unlocked} unlocked`
      );
    } catch (error) {
      notify(String(error));
    } finally {
      setSyncing(false);
    }
  }

  async function scanLocal() {
    setSyncing(true);
    try {
      const outcome = await api.scanLocalAchievements(gameId);
      await load();
      await onChanged();
      notify(`Local scan complete · ${outcome.unlocked} of ${outcome.total} unlocked`);
    } catch (error) {
      notify(String(error));
    } finally {
      setSyncing(false);
    }
  }

  async function resetAll() {
    if (!window.confirm("Reset unlocked status for all achievements of this game?")) {
      return;
    }
    try {
      await api.resetAchievements(gameId);
      await load();
      await onChanged();
      notify("Achievements reset");
    } catch (error) {
      notify(String(error));
    }
  }

  async function saveAppid() {
    const trimmed = appidInput.trim();
    const parsed = trimmed ? Number.parseInt(trimmed, 10) : NaN;
    const appid = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    try {
      const updated = await api.updateGameAppid(gameId, appid);
      setGame(updated);
      notify(appid ? "Steam App ID linked" : "Steam App ID cleared");
      await onChanged();
      void load();
    } catch (error) {
      notify(String(error));
    }
  }

  async function toggleCollection(collection: Collection, active: boolean) {
    if (!game) return;
    const next = collections.map((item) => {
      if (item.id !== collection.id) return item;
      const ids = new Set(item.gameIds);
      if (active) ids.delete(game.id);
      else ids.add(game.id);
      return { ...item, gameIds: [...ids] };
    });
    setCollections(next);
    try {
      await api.setGameCollections(
        game.id,
        next.filter((item) => item.gameIds.includes(game.id)).map((item) => item.id)
      );
    } catch (error) {
      notify(String(error));
      void load();
    }
  }

  async function addCollection() {
    const name = window.prompt("Name this collection", "");
    if (!name || !name.trim()) return;
    try {
      const created = await api.createCollection(name.trim());
      setCollections((current) => [...current, created]);
      if (game) {
        await api.setGameCollections(game.id, [
          ...collections.filter((item) => item.gameIds.includes(game.id)).map((item) => item.id),
          created.id,
        ]);
        setCollections((current) =>
          current.map((item) =>
            item.id === created.id ? { ...item, gameIds: [game.id] } : item
          )
        );
      }
    } catch (error) {
      notify(String(error));
    }
  }

  async function toggleFavorite() {
    if (!game) return;
    try {
      const updated = await api.setGameFavorite(game.id, !game.favorite);
      setGame(updated);
      await onChanged();
    } catch (error) {
      notify(String(error));
    }
  }

  async function removeFromLibrary() {
    if (!game) return;
    if (
      !window.confirm(
        `Remove “${game.title}” from your library?\n\nIts playtime, sessions and achievements are deleted from Kestrel. The game files on disk are not touched.`
      )
    ) {
      return;
    }
    try {
      await api.removeGame(game.id);
      await onChanged();
      notify(`${game.title} removed from library`);
      onBack();
    } catch (error) {
      notify(String(error));
    }
  }

  async function detectFps() {
    if (!game?.appid) return;
    setDetecting(true);
    try {
      setFps(await api.estimateFps(game.appid));
    } catch (error) {
      notify(String(error));
    } finally {
      setDetecting(false);
    }
  }

  if (!game) {
    return (
      <div className="page">
        <p className="subtle">Loading…</p>
      </div>
    );
  }

  async function unlinkExe() {
    if (!game) return;
    try {
      const updated = await api.unlinkGameExe(game.id);
      setGame(updated);
      await onChanged();
      notify(`Unlinked the .exe for ${game.title}`);
    } catch (error) {
      notify(String(error));
    }
  }

  const isLinked = !game.exePath.startsWith("catalogue://");

  return (
    <div className="page detail">
      <section className="detail-hero">
        <CatalogueImage
          title={game.title}
          appid={game.appid}
          variant="hero"
          sources={[
            storeDetails?.heroImage,
            storeDetails?.backgroundImage,
            storeDetails?.headerImage,
            game.coverUrl,
          ]}
          className="detail-hero-bg"
        />
        <div className="detail-hero-scrim" />

        <div className="detail-hero-top">
          <button type="button" className="back-pill" onClick={onBack}>
            ← Library
          </button>
          <h1>{game.title}</h1>
        </div>

        <div className="detail-hero-bar">
          <div className="detail-hero-meta">
            <span>
              {running && (
                <span className="playing-chip">
                  <span className="live-dot" aria-hidden="true" />
                  Playing now
                </span>
              )}
              {formatPlaytime(game.totalSeconds)} played · {game.playCount} session
              {game.playCount === 1 ? "" : "s"}
            </span>
            <span className="subtle">
              Last played {formatDate(game.lastPlayedAt).toLowerCase()}
              {storeDetails?.developers?.length
                ? ` · ${storeDetails.developers.join(", ")}`
                : ""}
            </span>
          </div>

          <div className="detail-hero-actions">
            {isLinked ? (
              <>
                {running ? (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => void onStop(game.id)}
                  >
                    ■ Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={play}
                    disabled={launching}
                  >
                    {launching ? "Launching…" : "▶ Play"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => navigator.clipboard?.writeText(game.exePath)}
                >
                  Copy path
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void unlinkExe()}
                >
                  Unlink .exe
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn primary"
                  onClick={linkExe}
                >
                  Link .exe to Play
                </button>
                <button type="button" className="btn ghost" onClick={() => setShowDownloads(true)}>
                  Download options
                </button>
              </>
            )}
            <button type="button" className="btn ghost" onClick={() => void toggleFavorite()}>
              {game.favorite ? "★ Favorited" : "☆ Favorite"}
            </button>
            <button
              type="button"
              className="btn ghost danger"
              onClick={() => void removeFromLibrary()}
            >
              Remove
            </button>
          </div>
        </div>
      </section>

      <div className="detail-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overview"}
          className={`detail-tab ${tab === "overview" ? "active" : ""}`}
          onClick={() => setTab("overview")}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "achievements"}
          className={`detail-tab ${tab === "achievements" ? "active" : ""}`}
          onClick={() => setTab("achievements")}
        >
          Achievements
          <span className="detail-tab-count">
            {unlocked}/{achievements.length}
          </span>
        </button>
        <span className="detail-tabs-note">
          {formatPoints(
            achievements.reduce(
              (sum, item) => sum + (item.unlocked ? rarityOf(item.globalPercent).points : 0),
              0
            )
          )}{" "}
          pts earned
        </span>
      </div>

      <DownloadOptionsModal
        visible={showDownloads}
        appid={game.appid}
        title={game.title}
        coverUrl={storeDetails?.headerImage ?? game.coverUrl}
        onClose={() => setShowDownloads(false)}
        notify={notify}
      />

      <div className="detail-grid">
        <div className="detail-main">
          {tab === "overview" && (
            <>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Collections</h2>
                <p className="subtle">
                  Group this game with others; collections become filters in your library.
                </p>
              </div>
              <button type="button" className="btn ghost small" onClick={() => void addCollection()}>
                + New collection
              </button>
            </div>
            {collections.length === 0 ? (
              <p className="subtle tiny">No collections yet — create one to group your games.</p>
            ) : (
              <div className="filter-chips wrap">
                {collections.map((collection) => {
                  const active = collection.gameIds.includes(game.id);
                  return (
                    <button
                      key={collection.id}
                      type="button"
                      className={`chip${active ? " is-on" : ""}`}
                      onClick={() => void toggleCollection(collection, active)}
                    >
                      {collection.name}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {mediaItems.length > 0 && (
            <section className="panel media-panel">
              <div className="media-stage">
                {activeMedia?.kind === "video" ? (
                  <video
                    key={activeMedia.url}
                    src={activeMedia.url}
                    poster={activeMedia.thumb}
                    controls
                    playsInline
                    className="media-player"
                  />
                ) : activeMedia ? (
                  <img
                    src={activeMedia.url}
                    alt=""
                    className="media-player"
                  />
                ) : null}

                {mediaItems.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="media-arrow media-arrow--prev"
                      onClick={() =>
                        setMediaIndex(
                          (i) => (i - 1 + mediaItems.length) % mediaItems.length
                        )
                      }
                      aria-label="Previous media"
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      className="media-arrow media-arrow--next"
                      onClick={() =>
                        setMediaIndex((i) => (i + 1) % mediaItems.length)
                      }
                      aria-label="Next media"
                    >
                      ›
                    </button>
                  </>
                )}
              </div>

              {mediaItems.length > 1 && (
                <div className="media-thumbs">
                  {mediaItems.map((item, idx) => (
                    <button
                      key={`${item.url}-${idx}`}
                      type="button"
                      className={`media-thumb ${idx === mediaIndex ? "active" : ""}`}
                      onClick={() => setMediaIndex(idx)}
                    >
                      <img src={item.thumb} alt="" loading="lazy" />
                      {item.kind === "video" && (
                        <span className="media-thumb-play" aria-hidden="true">
                          ▶
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {storeDetails && (
            <section className="panel">
              <h2 className="panel-title">About this game</h2>
              {storeDetails.aboutHtml ? (
                <div
                  className="about-html"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeAboutHtml(storeDetails.aboutHtml),
                  }}
                />
              ) : (
                <p className="store-desc">{storeDetails.shortDescription}</p>
              )}
            </section>
          )}

            </>
          )}

          {tab === "achievements" && (
          <section className="panel" id="achievements">
            <div className="panel-head">
              <div>
                <h2>Achievements</h2>
                <p className="subtle">
                  {achievements.length === 0
                    ? "Link a Steam App ID to load achievements and watch local saves."
                    : `${unlocked} / ${achievements.length} unlocked · ${progress}% · ${formatPoints(
                        achievements.reduce(
                          (sum, item) =>
                            sum + (item.unlocked ? rarityOf(item.globalPercent).points : 0),
                          0
                        )
                      )} pts earned`}
                </p>
              </div>
              <div className="head-actions">
                {achievements.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={scanLocal}
                      disabled={syncing || !game.appid}
                    >
                      Scan local
                    </button>
                    <button
                      type="button"
                      className="btn ghost small danger"
                      onClick={resetAll}
                      disabled={syncing || unlocked === 0}
                    >
                      Reset
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  onClick={sync}
                  disabled={syncing || !game.appid}
                >
                  {syncing ? "Syncing…" : "Sync achievements"}
                </button>
              </div>
            </div>

            <div className="appid-row">
              <label htmlFor="appid">Steam App ID</label>
              <input
                id="appid"
                value={appidInput}
                onChange={(event) => setAppidInput(event.target.value)}
                placeholder="e.g. 1245620"
                inputMode="numeric"
              />
              <button
                type="button"
                className="btn ghost small"
                onClick={saveAppid}
              >
                Save
              </button>
              <span className="subtle tiny">
                Used for artwork, trailers &amp; achievements.
              </span>
            </div>

            {achievements.length > 0 && (
              <>
                <div className="progress">
                  <div
                    className="progress-fill"
                    style={{ width: `${progress}%` }}
                  />
                </div>

                <div className="ach-toolbar">
                  <input
                    type="search"
                    className="ach-search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search achievements…"
                    aria-label="Search achievements"
                  />

                  <div className="chips">
                    {(["all", "unlocked", "locked"] as Filter[]).map(
                      (option) => (
                        <button
                          key={option}
                          type="button"
                          className={`chip ${filter === option ? "active" : ""}`}
                          onClick={() => setFilter(option)}
                        >
                          {option === "all"
                            ? `All ${achievements.length}`
                            : option === "unlocked"
                              ? `Unlocked ${unlocked}`
                              : `Locked ${achievements.length - unlocked}`}
                        </button>
                      )
                    )}
                  </div>

                  <select
                    className="ach-sort"
                    value={sort}
                    onChange={(event) =>
                      setSort(event.target.value as SortOption)
                    }
                    aria-label="Sort achievements"
                  >
                    <option value="most_common">Most common</option>
                    <option value="most_rare">Most rare</option>
                    <option value="recently_unlocked">Recently unlocked</option>
                  </select>
                </div>

                <div className="achievement-list">
                  {visible.length === 0 ? (
                    <p className="subtle ach-empty">
                      No achievements match your filter.
                    </p>
                  ) : (
                    visible.map((achievement) => (
                      <AchievementRow
                        key={achievement.id}
                        achievement={achievement}
                        concealed={isConcealed(achievement)}
                        revealed={achievement.apiName === lastRevealedName}
                        onReveal={() => revealAchievement(achievement.apiName)}
                      />
                    ))
                  )}
                </div>
              </>
            )}
          </section>
          )}
        </div>

        <aside className="detail-side">
          <section className="panel side-card detail-ach-card">
            <div className="side-card-head">
              <h3>Achievements</h3>
              <span className="rail-count">
                {unlocked}/{achievements.length}
              </span>
            </div>
            <div className="rail-progress">
              <span style={{ width: `${progress}%` }} />
            </div>
            {achievements.length === 0 ? (
              <p className="subtle tiny" style={{ marginTop: 10 }}>
                Nothing loaded yet — sync below, or add the Steam App ID.
              </p>
            ) : (
              <p className="subtle tiny" style={{ marginTop: 8 }}>
                {progress}% complete · {unlockedList.length} unlocked
              </p>
            )}
            {unlockedList.length > 0 && (
              <ul className="rail-list detail-ach-list">
                {unlockedList.slice(0, 8).map((item) => (
                  <li key={item.id} className="is-unlocked">
                    <span className="rail-ach-icon">
                      <AchievementIcon
                        src={item.iconUrl ?? item.iconGrayUrl}
                        alt={item.title}
                        locked={false}
                      />
                    </span>
                    <span className="rail-ach-text">
                      <b>{item.title}</b>
                      <i>{item.unlockTime ? formatDate(item.unlockTime) : "Unlocked"}</i>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {achievements.length > 0 && unlockedList.length === 0 && (
              <p className="subtle tiny">
                Nothing unlocked yet — the next trophy lands here.
              </p>
            )}
            <div className="side-card-actions">
              <button
                type="button"
                className="btn ghost small"
                onClick={sync}
                disabled={syncing || !game.appid}
              >
                {syncing ? "Syncing…" : "Sync"}
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setTab("achievements")}
              >
                See all achievements
              </button>
            </div>
          </section>

          {storeDetails?.controllerSupport && (
            <section className="panel side-card controller-card">
              <h3>Controller support</h3>
              <div className="pad-row">
                <span className="pad-badge">XBOX</span>
                <span className="pad-badge">PS</span>
              </div>
              <span
                className={`support-chip ${
                  storeDetails.controllerSupport === "full" ? "is-full" : "is-partial"
                }`}
              >
                {storeDetails.controllerSupport === "full" ? "Full support" : "Partial support"}
              </span>
              <p className="subtle tiny">
                {storeDetails.controllerSupport === "full"
                  ? "Plays great with Xbox and PlayStation controllers."
                  : "Menus or some actions may still need the keyboard and mouse."}
              </p>
            </section>
          )}

          {storeDetails && (
            <section className="panel side-card">
              <h3 style={{ marginBottom: 12 }}>Details</h3>
              <dl className="info-dl">
                {storeDetails.developers.length > 0 && (
                  <div>
                    <dt>Developer</dt>
                    <dd>{storeDetails.developers.join(", ")}</dd>
                  </div>
                )}
                {storeDetails.publishers.length > 0 && (
                  <div>
                    <dt>Publisher</dt>
                    <dd>{storeDetails.publishers.join(", ")}</dd>
                  </div>
                )}
                {storeDetails.releaseDate && (
                  <div>
                    <dt>Released</dt>
                    <dd>{storeDetails.releaseDate}</dd>
                  </div>
                )}
              </dl>
              {storeDetails.genres.length > 0 && (
                <div className="chips" style={{ marginTop: 14, marginBottom: 0 }}>
                  {storeDetails.genres.map((genre) => (
                    <span key={genre} className="chip">
                      {genre}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}
          {storeDetails &&
            (storeDetails.pcRequirements?.minimum ||
              storeDetails.pcRequirements?.recommended) && (
              <section className="panel req-panel">
                <div className="panel-head">
                  <div>
                    <h2>System requirements</h2>
                    <p className="subtle">From the Steam store page.</p>
                  </div>
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => void detectFps()}
                    disabled={detecting || !game.appid}
                  >
                    {detecting ? "Checking…" : "Estimate FPS"}
                  </button>
                </div>

                <div className="req-grid">
                  <div className="req-col">
                    <h4>Minimum</h4>
                    <p className="req-text">
                      {storeDetails.pcRequirements.minimum || "Not listed."}
                    </p>
                  </div>
                  <div className="req-col">
                    <h4>Recommended</h4>
                    <p className="req-text">
                      {storeDetails.pcRequirements.recommended || "Not listed."}
                    </p>
                  </div>
                </div>

                {fps && (
                  <div className="fps-card">
                    <div className="fps-head">
                      <div className="fps-score">
                        <span className="fps-label">Estimated FPS</span>
                        <strong className="fps-value">
                          {Math.round((fps.fpsMin * RESOLUTIONS.find((r) => r.key === resolution)!.scale) / 5) * 5}
                          –
                          {Math.round((fps.fpsMax * RESOLUTIONS.find((r) => r.key === resolution)!.scale) / 5) * 5}
                        </strong>
                        <span className="fps-verdict">{fps.verdict}</span>
                      </div>
                      <div className="fps-res" role="group" aria-label="Resolution">
                        {RESOLUTIONS.map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            className={`fps-res-btn ${option.key === resolution ? "is-on" : ""}`}
                            onClick={() => setResolution(option.key)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <dl className="fps-specs">
                      <div>
                        <dt>GPU</dt>
                        <dd>{fps.device.gpu}</dd>
                      </div>
                      <div>
                        <dt>CPU</dt>
                        <dd>{fps.device.cpu}</dd>
                      </div>
                      <div>
                        <dt>Memory</dt>
                        <dd>{fps.device.ramGb > 0 ? `${fps.device.ramGb} GB RAM` : "Unknown"}</dd>
                      </div>
                    </dl>
                    <p className="subtle tiny">{fps.note}</p>
                  </div>
                )}
              </section>
            )}

          {playtimes &&
            (playtimes.main !== null ||
              playtimes.mainPlus !== null ||
              playtimes.completionist !== null) && (
              <section className="panel hltb-panel">
                <div className="panel-head">
                  <div>
                    <h2>How long to beat</h2>
                    <p className="subtle">Community averages from HowLongToBeat.</p>
                  </div>
                </div>
                <div className="hltb-grid">
                  <div className="hltb-item">
                    <b>Main Story</b>
                    <strong>{formatHours(playtimes.main)}</strong>
                    <span>Community average</span>
                  </div>
                  <div className="hltb-item">
                    <b>Main + Sides</b>
                    <strong>{formatHours(playtimes.mainPlus)}</strong>
                    <span>Community average</span>
                  </div>
                  <div className="hltb-item">
                    <b>Completionist</b>
                    <strong>{formatHours(playtimes.completionist)}</strong>
                    <span>Community average</span>
                  </div>
                </div>
              </section>
            )}

        </aside>
      </div>
    </div>
  );
}

function AchievementRow({
  achievement,
  concealed,
  revealed,
  onReveal,
}: {
  achievement: Achievement;
  concealed: boolean;
  revealed: boolean;
  onReveal: () => void;
}) {
  const iconSrc = achievement.iconUrl ?? achievement.iconGrayUrl;
  const rare =
    achievement.globalPercent !== null && achievement.globalPercent < 10;

  if (concealed) {
    return (
      <div className="ach ach--concealed">
        <button type="button" className="ach-reveal" onClick={onReveal}>
          <span className="ach-icon ach-icon--concealed" aria-hidden="true">
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M3 3l18 18" />
              <path d="M10.58 10.58a2 2 0 0 0 2.83 2.83" />
              <path d="M9.88 4.24A10.94 10.94 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19" />
              <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 8 10 8a9.74 9.74 0 0 0 5.39-1.61" />
            </svg>
            <AchievementIconPreload src={iconSrc} />
          </span>
          <span className="ach-body">
            <span className="ach-title">Hidden achievement</span>
            <span className="ach-desc">Click to reveal</span>
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`ach ${achievement.unlocked ? "unlocked" : "locked"}${revealed ? " ach--revealed" : ""}`}
    >
      <div className="ach-icon">
        <AchievementIcon
          src={iconSrc}
          alt={achievement.title}
          locked={!achievement.unlocked}
        />
        {achievement.unlocked && (
          <span className="ach-check" title="Unlocked" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <path d="M8 16A8 8 0 1 1 8 0a8 8 0 0 1 0 16Zm3.78-9.72a.751.751 0 0 0-.018-1.042.751.751 0 0 0-1.042-.018L6.75 9.19 5.28 7.72a.751.751 0 0 0-1.042.018.751.751 0 0 0-.018 1.042l2 2a.75.75 0 0 0 1.06 0Z" />
            </svg>
          </span>
        )}
      </div>

      <div className="ach-body">
        <div className="ach-title">
          <span>{achievement.title}</span>
          {achievement.hidden && !achievement.unlocked && (
            <span className="ach-hidden-badge" title="Hidden achievement">
              Hidden
            </span>
          )}
        </div>
        {achievement.description && (
          <p className="ach-desc">{achievement.description}</p>
        )}
      </div>

      <div className="ach-side">
        {(() => {
          const rarity = rarityOf(achievement.globalPercent);
          return (
            <span
              className={`rarity-chip rarity-${rarity.key}`}
              title={`${rarity.label} · ${rarity.points} points`}
            >
              {rarity.label} +{rarity.points}
            </span>
          );
        })()}
        {achievement.globalPercent !== null && (
          <span className={`rarity ${rare ? "rare" : ""}`}>
            {achievement.globalPercent.toFixed(1)}%
          </span>
        )}
        {achievement.unlocked && achievement.unlockTime && (
          <span className="ach-date">{formatDate(achievement.unlockTime)}</span>
        )}
      </div>
    </div>
  );
}
