import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type {
  Achievement,
  Collection,
  Game,
  Profile,
  RunningGame,
  ScannedGame,
} from "../types";
import GameCard from "../components/GameCard";
import { AchievementIcon } from "../components/AchievementIcon";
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
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [railAchievements, setRailAchievements] = useState<Achievement[]>([]);
  const [railLoading, setRailLoading] = useState(false);
  const achievementCache = useRef(new Map<number, Achievement[]>());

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

  const continueGames = useMemo(() => {
    return [...games]
      .filter((game) => game.lastPlayedAt)
      .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
      .slice(0, 6);
  }, [games]);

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

  // The rail previews whichever card the pointer is over, otherwise the game you
  // are most likely to open next.
  const railGame = useMemo(
    () =>
      games.find((game) => game.id === focusedId) ??
      filtered[0] ??
      continueGames[0] ??
      null,
    [games, focusedId, filtered, continueGames]
  );

  const railGameId = railGame?.id ?? null;

  useEffect(() => {
    if (!railGameId) {
      setRailAchievements([]);
      setRailLoading(false);
      return;
    }
    const cached = achievementCache.current.get(railGameId);
    if (cached) {
      setRailAchievements(cached);
      setRailLoading(false);
      return;
    }
    let cancelled = false;
    setRailLoading(true);
    void api
      .listAchievements(railGameId)
      .then((list) => {
        achievementCache.current.set(railGameId, list);
        if (!cancelled) setRailAchievements(list);
      })
      .catch(() => {
        if (!cancelled) setRailAchievements([]);
      })
      .finally(() => {
        if (!cancelled) setRailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [railGameId]);

  const railUnlocked = railAchievements.filter((item) => item.unlocked).length;
  const railTotal = railAchievements.length;
  const railPercent = railTotal > 0 ? Math.round((railUnlocked / railTotal) * 100) : 0;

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

  const achievementRail = railGame ? (
    <aside className="library-rail">
      <div className="rail-head">
        <span className="sidebar-label">Achievements</span>
        <span className="rail-count">
          {railUnlocked}/{railTotal}
        </span>
      </div>
      <h3 className="rail-title" title={railGame.title}>
        {railGame.title}
      </h3>
      <div className="rail-progress">
        <span style={{ width: `${railPercent}%` }} />
      </div>
      <p className="subtle tiny">
        {railLoading
          ? "Reading achievements…"
          : railTotal === 0
            ? "Nothing synced yet — open the game page to sync it."
            : `${railUnlocked} of ${railTotal} unlocked · ${railPercent}%`}
      </p>
      {railTotal > 0 && (
        <ul className="rail-list">
          {railAchievements.slice(0, 7).map((item) => (
            <li key={item.id} className={item.unlocked ? "is-unlocked" : ""}>
              <span className="rail-ach-icon">
                <AchievementIcon
                  src={item.iconUrl}
                  alt={item.title}
                  locked={!item.unlocked}
                />
              </span>
              <span className="rail-ach-text">
                <b>{item.title}</b>
                <i>
                  {item.unlocked
                    ? "Unlocked"
                    : item.globalPercent != null
                      ? `${item.globalPercent.toFixed(1)}% of players`
                      : "Locked"}
                </i>
              </span>
            </li>
          ))}
        </ul>
      )}
      {railTotal > 7 && (
        <span className="subtle tiny">+{railTotal - 7} more on the game page</span>
      )}
      <button
        type="button"
        className="btn ghost small"
        onClick={() => onOpen(railGame.id)}
      >
        Open game page
      </button>
    </aside>
  ) : null;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Library</h1>
          <p className="subtle">
            {games.length} game{games.length === 1 ? "" : "s"}
            {totalPlaytime > 0 && ` · ${formatPlaytime(totalPlaytime)} tracked`}
            {profile && ` · ${profile.name}`}
          </p>
        </div>
        <div className="head-actions">
          <div className="search">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
              <path d="M16 16l4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search library"
              aria-label="Search library"
            />
          </div>
          <button
            type="button"
            className="btn ghost"
            onClick={importFromSteam}
            disabled={steamBusy}
          >
            {steamBusy ? "Reading Steam…" : "Import from Steam"}
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={refreshArtwork}
            disabled={artBusy}
          >
            {artBusy ? "Fetching art…" : "Refresh artwork"}
          </button>
          <button type="button" className="btn ghost" onClick={addManually}>
            Add game
          </button>
          <button type="button" className="btn primary" onClick={scan} disabled={scanning}>
            {scanning ? "Scanning…" : "Scan for games"}
          </button>
        </div>
      </header>

      <div className="library-toolbar">
        <div className="filter-chips" role="group" aria-label="Filter library">
          <button
            type="button"
            className={`chip${filter === "all" ? " is-on" : ""}`}
            onClick={() => setFilter("all")}
          >
            All games
          </button>
          <button
            type="button"
            className={`chip${filter === "favorites" ? " is-on" : ""}`}
            onClick={() => setFilter("favorites")}
          >
            Favorites{favorites > 0 ? ` · ${favorites}` : ""}
          </button>
          {collections.map((collection) => (
            <button
              key={collection.id}
              type="button"
              className={`chip${filter === `c:${collection.id}` ? " is-on" : ""}`}
              onClick={() => setFilter(`c:${collection.id}`)}
            >
              {collection.name}
              {collection.gameIds.length > 0 ? ` · ${collection.gameIds.length}` : ""}
            </button>
          ))}
          <button type="button" className="chip chip--add" onClick={addCollection}>
            + New
          </button>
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

      <div className="library-body">
      <div className="library-main">
      {!query.trim() && filter === "all" && continueGames.length > 0 && (
        <section className="continue">
          <div className="continue-head">
            <h2>Continue playing</h2>
            <span className="subtle">Jump back into your recent games</span>
          </div>
          <div className="continue-row">
            {continueGames.map((game, index) => (
              <div
                key={game.id}
                className="card-slot"
                onMouseEnter={() => setFocusedId(game.id)}
              >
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
        </section>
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
        <div className="game-grid">
          {filtered.map((game, index) => (
            <div
              key={game.id}
              className="card-slot"
              onMouseEnter={() => setFocusedId(game.id)}
            >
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
      )}
      </div>

      {achievementRail}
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
