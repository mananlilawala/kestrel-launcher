import { useCallback, useEffect, useMemo, useState } from "react";
import type { Game, RunningGame } from "../types";
import { formatPlaytime } from "../format";
import { CatalogueImage } from "./CatalogueImage";

interface BigPictureProps {
  games: Game[];
  running: RunningGame[];
  profileName: string;
  points: number;
  onLaunch: (id: number) => void;
  onOpenGame: (id: number) => void;
  onExit: () => void;
}

/**
 * Full-screen controller mode: one hero game, big tiles, no sidebar.
 * Arrow keys or a gamepad move, Enter plays, Esc leaves.
 */
export default function BigPicture({
  games,
  running,
  profileName,
  points,
  onLaunch,
  onOpenGame,
  onExit,
}: BigPictureProps) {
  const ordered = useMemo(
    () =>
      [...games].sort(
        (a, b) =>
          (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || a.title.localeCompare(b.title)
      ),
    [games]
  );

  const [index, setIndex] = useState(0);
  const [clock, setClock] = useState(() => new Date());

  const selected = ordered[Math.min(index, Math.max(0, ordered.length - 1))] ?? null;
  const runningGame = selected
    ? running.find((item) => item.gameId === selected.id) ?? null
    : null;

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (index > ordered.length - 1) setIndex(Math.max(0, ordered.length - 1));
  }, [index, ordered.length]);

  const move = useCallback(
    (step: number) => {
      setIndex((prev) => {
        if (ordered.length === 0) return 0;
        return (prev + step + ordered.length) % ordered.length;
      });
    },
    [ordered.length]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onExit();
        return;
      }
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        move(1);
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        move(-1);
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && selected && !runningGame) {
        event.preventDefault();
        onLaunch(selected.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, onExit, onLaunch, runningGame, selected]);

  return (
    <div className="bigpicture" role="dialog" aria-label="Big Picture mode">
      <header className="bigpicture-top">
        <div className="bp-brand">
          <svg viewBox="0 0 1024 1024" className="bp-mark" aria-hidden="true">
            <path
              d="M512 292 L150 430 L420 548 L470 650 L470 762 L512 722 L554 762 L554 650 L604 548 L874 430 Z"
              fill="currentColor"
            />
          </svg>
          <span>KESTREL · BIG PICTURE</span>
        </div>
        <div className="bp-right">
          <span className="bp-user">{profileName}</span>
          <span className="bp-points">{points.toLocaleString()} pts</span>
          <span className="bp-clock">
            {clock.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
          </span>
          <button type="button" className="btn ghost" onClick={onExit}>
            Exit · Esc
          </button>
        </div>
      </header>

      {ordered.length === 0 ? (
        <div className="bp-empty">
          <h1>No games yet</h1>
          <p>Add a game to the library, then come back here.</p>
          <button type="button" className="btn primary" onClick={onExit}>
            Back to Kestrel
          </button>
        </div>
      ) : (
        <div className="bp-stage">
          <div className="bp-hero">
            {selected && (
              <CatalogueImage
                title={selected.title}
                appid={selected.appid}
                variant="hero"
                sources={[selected.coverUrl]}
                className="bp-hero-art"
              />
            )}
            <div className="bp-hero-panel">
              <span className="bp-eyebrow">
                {runningGame ? "Running now" : "Selected"}
              </span>
              <h1 className="bp-title">{selected?.title ?? ""}</h1>
              <div className="bp-meta">
                <span>{formatPlaytime(selected?.totalSeconds ?? 0)} played</span>
                <span className="bp-sep" />
                <span>
                  {selected?.unlockedCount ?? 0}/{selected?.achievementCount ?? 0} achievements
                </span>
                <span className="bp-sep" />
                <span>
                  {(selected?.favorite ? "Favourite · " : "") + `${ordered.indexOf(selected!) + 1} of ${ordered.length}`}
                </span>
              </div>
              <div className="bp-actions">
                {runningGame ? (
                  <span className="bp-playing">
                    <span className="live-dot" aria-hidden="true" /> Playing
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn primary bp-play"
                    onClick={() => selected && onLaunch(selected.id)}
                  >
                    ▶ Play
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost bp-more"
                  onClick={() => selected && onOpenGame(selected.id)}
                >
                  Game details
                </button>
              </div>
              <p className="bp-hint">← → change game · Enter plays · Esc exits</p>
            </div>
          </div>

          <div className="bp-rail" role="listbox" aria-label="Library">
            {ordered.map((game, position) => (
              <button
                key={game.id}
                type="button"
                role="option"
                aria-selected={position === index}
                className={`bp-tile ${position === index ? "active" : ""}`}
                onClick={() => setIndex(position)}
                onDoubleClick={() => onLaunch(game.id)}
              >
                <CatalogueImage
                  title={game.title}
                  appid={game.appid}
                  sources={[game.coverUrl]}
                  variant="poster"
                />
                <span className="bp-tile-name">{game.title}</span>
                {running.some((item) => item.gameId === game.id) && (
                  <span className="bp-tile-live" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
