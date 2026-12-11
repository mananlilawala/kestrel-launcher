import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type {
  Collection,
  Game,
  Profile,
  RunningGame,
  ScannedGame,
} from "../types";
import GameCard from "../components/GameCard";
import { CatalogueImage } from "../components/CatalogueImage";
import { PlusIcon, SearchIcon } from "../components/Icons";
import { formatPlaytime } from "../format";

type SortOption = "recent" | "title" | "playtime" | "achievements";

const SORT_LABELS: Record<SortOption, string> = {
  recent: "Recently played",
  title: "A–Z",
  playtime: "Most played",
  achievements: "Achievement progress",
};

interface LibraryProps {
  games: Game[];
  running: RunningGame[];
  profile: Profile | null;
  onOpen: (id: number) => void;
  onStop: (id: number) => void | Promise<void>;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

export default function Library({
  games,
  running,
  profile,
  onOpen,
  onStop,
  onChanged,
  notify,
}: LibraryProps) {
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [results, setResults] = useState<ScannedGame[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [steamBusy, setSteamBusy] = useState(false);
  const [artBusy, setArtBusy] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [collections, setCollections] = useState<Collection[]>([]);
  const [sortBy, setSortBy] = useState<SortOption>("recent");
  const [visibleCount, setVisibleCount] = useState(36);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const totalPlaytime = games.reduce((sum, game) => sum + game.totalSeconds, 0);

  const loadCollections = useCallback(async () => {
    try {
      setCollections(await api.listCollections());
    } catch {
      // Collections are optional; a failure must not block the library.
    }
  }, []);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections, games]);

  const collectionGameIds = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const collection of collections) {
      map.set(collection.id, new Set(collection.gameIds));
    }
    return map;
  }, [collections]);

  async function addCollection() {
    const name = window.prompt("Name this collection", "");
    if (!name || !name.trim()) return;
    try {
      const created = await api.createCollection(name.trim());
      await loadCollections();
      setFilter(`c:${created.id}`);
      notify(`“${created.name}” created — open a game to add it`);
    } catch (error) {
      notify(String(error));
    }
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const collectionMatch = filter.startsWith("c:")
      ? collectionGameIds.get(Number(filter.slice(2)))
      : null;

    const list = games.filter((game) => {
      if (filter === "favorites" && !game.favorite) return false;
      if (collectionMatch && !collectionMatch.has(game.id)) return false;
      return !needle || game.title.toLowerCase().includes(needle);
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case "title":
          return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
        case "playtime":
          return b.totalSeconds - a.totalSeconds;
        case "achievements": {
          const ratio = (game: Game) =>
            game.achievementCount > 0 ? game.unlockedCount / game.achievementCount : -1;
          return ratio(b) - ratio(a) || a.title.localeCompare(b.title);
        }
        default:
          return (
            (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) ||
            a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
          );
      }
    });
    return sorted;
  }, [games, query, filter, sortBy, collectionGameIds]);

  const favorites = games.filter((game) => game.favorite).length;

  useEffect(() => {
    setVisibleCount(36);
  }, [query, filter, sortBy]);

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || visibleCount >= filtered.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((c) => Math.min(filtered.length, c + 36));
        }
      },
      { rootMargin: "320px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, filtered.length]);

  async function toggleFavorite(game: Game) {
    try {
      await api.setGameFavorite(game.id, !game.favorite);
      await onChanged();
    } catch (error) {
      notify(String(error));
    }
  }

  async function addManually() {
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        title: "Add a game executable",
        filters: [{ name: "Executables", extensions: ["exe"] }],
      });
      if (typeof picked !== "string") return;
      const file = picked.split(/[\\/]/).pop() ?? "Game";
      const title = file.replace(/\.exe$/i, "");
      await api.addGame(title, picked);
      await onChanged();
      notify(`Added ${title}`);
    } catch (error) {
      notify(String(error));
    }
  }

  async function scan() {
    setScanning(true);
    notify("Scanning common install folders…");
    try {
      const found = await api.scanGames();
      setResults(found);
      setSelected(new Set(found.map((game) => game.exePath)));
      if (found.length === 0) {
        notify("No new games found. Add one manually instead.");
      }
    } catch (error) {
      notify(String(error));
    } finally {
      setScanning(false);
    }
  }

  async function refreshArtwork() {
    setArtBusy(true);
    notify("Fetching artwork from Steam by game name…");
    try {
      const updated = await api.refreshLibraryArtwork();
      await onChanged();
      notify(
        updated > 0
          ? `Artwork updated for ${updated} game${updated === 1 ? "" : "s"}`
          : "Every game already has its current Steam artwork"
      );
    } catch (error) {
      notify(String(error));
    } finally {
      setArtBusy(false);
    }
  }

  async function importFromSteam() {
    setSteamBusy(true);
    try {
      const found = await api.scanSteamGames();
      if (found.length === 0) {
        notify("No new Steam games found. Install one, or add a game manually.");
        return;
      }
      if (
        !window.confirm(
          `Found ${found.length} installed Steam game${found.length === 1 ? "" : "s"} with store artwork. Add them to Kestrel?`
        )
      ) {
        return;
      }
      const added = await api.importSteamGames(found);
      await onChanged();
      notify(`Imported ${added} Steam game${added === 1 ? "" : "s"} with artwork`);
    } catch (error) {
      notify(String(error));
    } finally {
      setSteamBusy(false);
    }
  }

  async function importSelected() {
    if (!results) return;
    const items = results.filter((game) => selected.has(game.exePath));
    if (items.length === 0) return;
    setImporting(true);
    try {
      const added = await api.importGames(items);
      setResults(null);
      await onChanged();
      notify(`Added ${added} game${added === 1 ? "" : "s"} to your library`);
    } catch (error) {
      notify(String(error));
    } finally {
      setImporting(false);
    }
  }

  function toggle(path: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function playOrLink(game: Game) {
    if (game.exePath.startsWith("catalogue://")) {
      try {
        const picked = await open({
          multiple: false,
          directory: false,
          title: `Select executable for ${game.title}`,
          filters: [{ name: "Executables", extensions: ["exe"] }],
        });
        if (typeof picked !== "string") return;
        await api.linkGameExe(game.id, picked);
        await onChanged();
        notify(`Linked executable for ${game.title}`);
      } catch (error) {
        notify(String(error));
      }
      return;
    }

    try {
      await api.launchGame(game.id);
      notify(`Launching ${game.title}…`);
      await onChanged();
    } catch (error) {
      notify(String(error));
    }
  }

  return (
    <div className="page">
      <header className="ak-lib-head">
        <div>
          <div className="ak-lib-title-row">
            <h1>Library</h1>
            <span className="ak-pill">
              {games.length} game{games.length === 1 ? "" : "s"}
            </span>
            {totalPlaytime > 0 && (
              <span className="ak-pill">{formatPlaytime(totalPlaytime)}</span>
            )}
            {profile && <span className="ak-pill">{profile.name}</span>}
          </div>
        </div>
        <div className="ak-lib-actions">
          <button
            type="button"
            className="ak-btn sm"
            onClick={importFromSteam}
            disabled={steamBusy}
          >
            {steamBusy ? "Reading Steam…" : "Import Steam"}
          </button>
          <button
            type="button"
            className="ak-btn sm"
            onClick={refreshArtwork}
            disabled={artBusy}
          >
            {artBusy ? "Fetching art…" : "Refresh Art"}
          </button>
          <button type="button" className="ak-btn sm" onClick={addManually}>
            Add .exe
          </button>
          <button type="button" className="ak-btn primary sm" onClick={scan} disabled={scanning}>
            {scanning ? "Scanning…" : "Scan PC"}
          </button>
        </div>
      </header>

      <div className="ak-lib-toolbar">
        <div className="ak-chips" role="group" aria-label="Filter library">
          <button
            type="button"
            className={`ak-chip${filter === "all" ? " active" : ""}`}
            onClick={() => setFilter("all")}
          >
            All games · {games.length}
          </button>
          <button
            type="button"
            className={`ak-chip${filter === "favorites" ? " active" : ""}`}
            onClick={() => setFilter("favorites")}
          >
            Favorites{favorites > 0 ? ` · ${favorites}` : ""}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="ak-lib-search">
            <SearchIcon size={13} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search your library…"
              aria-label="Search library"
            />
          </div>
          <label className="sort-field">
            <span className="subtle">Sort</span>
            <select
              className="ach-sort"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as SortOption)}
              aria-label="Sort library"
            >
              {(Object.keys(SORT_LABELS) as SortOption[]).map((key) => (
                <option key={key} value={key}>
                  {SORT_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {!query.trim() && games.length > 0 && (
        <section style={{ marginBottom: 22 }}>
          <div className="ak-section-head">
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
              <h2>Collections</h2>
              <span className="subtle tiny">{collections.length}</span>
            </div>
          </div>
          <div className="ak-collections-grid">
            {collections.map((collection) => {
              const isOn = filter === `c:${collection.id}`;
              const memberGames = games.filter((g) => collection.gameIds.includes(g.id)).slice(0, 3);
              return (
                <button
                  key={collection.id}
                  type="button"
                  className={`ak-collection-card ${isOn ? "active" : ""}`}
                  onClick={() => setFilter(isOn ? "all" : `c:${collection.id}`)}
                >
                  <div className="ak-collection-thumbs">
                    {memberGames.length === 0 ? (
                      <span className="subtle tiny">Empty collection</span>
                    ) : (
                      memberGames.map((g) => (
                        <div key={g.id} className="ak-collection-mini">
                          <CatalogueImage
                            title={g.title}
                            appid={g.appid}
                            sources={[g.coverUrl]}
                            variant="poster"
                          />
                        </div>
                      ))
                    )}
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{collection.name}</div>
                    <div className="subtle tiny">
                      {collection.gameIds.length} game{collection.gameIds.length === 1 ? "" : "s"}
                    </div>
                  </div>
                </button>
              );
            })}
            <button type="button" className="ak-collection-add" onClick={addCollection}>
              <PlusIcon size={18} />
              <span style={{ fontWeight: 600, fontSize: 13 }}>New collection</span>
            </button>
          </div>
        </section>
      )}

      <div>
      <div>
      {games.length > 0 && (
        <div className="ak-section-head" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <h2>
              {filter.startsWith("c:")
                ? collections.find((c) => `c:${c.id}` === filter)?.name ?? "Collection"
                : filter === "favorites"
                  ? "Favorites"
                  : "All games"}
            </h2>
            <span className="subtle tiny">{filtered.length}</span>
          </div>
        </div>
      )}
      {games.length === 0 ? (
        <div className="empty">
          <h2>Your library is empty</h2>
          <p>
            Kestrel does not need an account or a store. Scan your drives, or point it
            straight at a game executable.
          </p>
          <div className="empty-actions">
            <button type="button" className="btn primary" onClick={scan} disabled={scanning}>
              {scanning ? "Scanning…" : "Scan my drives"}
            </button>
            <button type="button" className="btn ghost" onClick={addManually}>
              Pick an .exe
            </button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <p className="subtle pad">
          {filter === "favorites" && !query.trim()
            ? "No favorites yet — star a game to pin it here."
            : filter.startsWith("c:") && !query.trim()
              ? "This collection is empty — open a game and add it to a collection."
              : `No games match “${query}”.`}
        </p>
      ) : (
        <>
          <div className="game-grid">
            {filtered.slice(0, visibleCount).map((game, index) => (
              <div key={game.id} className="card-slot">
                <GameCard
                  game={game}
                  index={index}
                  running={running.some((item) => item.gameId === game.id)}
                  onOpen={onOpen}
                  onPlay={playOrLink}
                  onStop={onStop}
                  onToggleFavorite={toggleFavorite}
                />
              </div>
            ))}
          </div>
          {visibleCount < filtered.length && (
            <div ref={loadMoreRef} className="discover-more">
              <span className="subtle tiny">Loading more games…</span>
            </div>
          )}
        </>
      )}
      </div>
      </div>

      {results && (
        <div className="modal-overlay" onClick={() => setResults(null)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>Found {results.length} game{results.length === 1 ? "" : "s"}</h2>
                <p className="subtle">Nothing is added until you confirm.</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setResults(null)}
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <div className="modal-list">
              {results.map((game) => (
                <label key={game.exePath} className="scan-row">
                  <input
                    type="checkbox"
                    checked={selected.has(game.exePath)}
                    onChange={() => toggle(game.exePath)}
                  />
                  <span className="scan-title">{game.title}</span>
                  <span className="scan-path" title={game.exePath}>
                    {game.installDir}
                  </span>
                </label>
              ))}
            </div>

            <div className="modal-foot">
              <span className="subtle">{selected.size} selected</span>
              <div className="head-actions">
                <button type="button" className="btn ghost" onClick={() => setResults(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={importSelected}
                  disabled={importing || selected.size === 0}
                >
                  {importing ? "Adding…" : "Add selected"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
