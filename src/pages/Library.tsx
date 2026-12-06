import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type { Game, Profile, ScannedGame } from "../types";
import GameCard from "../components/GameCard";
import { formatPlaytime } from "../format";

interface LibraryProps {
  games: Game[];
  profile: Profile | null;
  onOpen: (id: number) => void;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

export default function Library({
  games,
  profile,
  onOpen,
  onChanged,
  notify,
}: LibraryProps) {
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [results, setResults] = useState<ScannedGame[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [steamBusy, setSteamBusy] = useState(false);

  const totalPlaytime = games.reduce((sum, game) => sum + game.totalSeconds, 0);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return games;
    return games.filter((game) => game.title.toLowerCase().includes(needle));
  }, [games, query]);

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
          <button type="button" className="btn ghost" onClick={addManually}>
            Add game
          </button>
          <button type="button" className="btn primary" onClick={scan} disabled={scanning}>
            {scanning ? "Scanning…" : "Scan for games"}
          </button>
        </div>
      </header>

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
        <p className="subtle pad">No games match “{query}”.</p>
      ) : (
        <div className="game-grid">
          {filtered.map((game, index) => (
            <GameCard
              key={game.id}
              game={game}
              index={index}
              onOpen={onOpen}
              onPlay={playOrLink}
            />
          ))}
        </div>
      )}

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
