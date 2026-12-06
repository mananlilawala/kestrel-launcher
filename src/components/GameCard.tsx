import type { Game } from "../types";
import { CatalogueImage } from "./CatalogueImage";

interface GameCardProps {
  game: Game;
  index?: number;
  running?: boolean;
  onOpen: (id: number) => void;
  onPlay?: (game: Game) => void;
  onStop?: (id: number) => void;
  onToggleFavorite?: (game: Game) => void;
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3.5 2" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" strokeWidth="1.8" />
      <path d="M8 12.4l2.6 2.6L16 9.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StarIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path
        d="M12 4.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4-3.9-3.8 5.4-.8Z"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function TrophyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M7 4h10v4.5a5 5 0 0 1-10 0V4Z" strokeLinejoin="round" />
      <path d="M7 5.5H4.5V7a3 3 0 0 0 3 3M17 5.5h2.5V7a3 3 0 0 1-3 3" strokeLinejoin="round" />
      <path d="M12 13.5V17M8.5 20h7" strokeLinecap="round" />
    </svg>
  );
}

/** Compact playtime shown in the corner badge, like "7h" or "42m". */
function badgePlaytime(seconds: number): string {
  if (!seconds || seconds <= 0) return "0h";
  const hours = Math.floor(seconds / 3600);
  if (hours > 0) return `${hours}h`;
  return `${Math.max(1, Math.floor(seconds / 60))}m`;
}

export default function GameCard({
  game,
  index = 0,
  running = false,
  onOpen,
  onPlay,
  onStop,
  onToggleFavorite,
}: GameCardProps) {
  const isLinked = !game.exePath.startsWith("catalogue://");
  const total = game.achievementCount ?? 0;
  const unlocked = game.unlockedCount ?? 0;
  const percent = total > 0 ? Math.round((unlocked / total) * 100) : 0;

  return (
    <div
      className="game-card anim-card"
      style={{ animationDelay: `${Math.min(index, 16) * 28}ms` }}
      onClick={() => onOpen(game.id)}
      role="button"
      tabIndex={0}
      title={game.title}
      aria-label={game.title}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(game.id);
        }
      }}
    >
      <div className="game-poster">
        <CatalogueImage
          title={game.title}
          appid={game.appid}
          sources={[game.coverUrl]}
          variant="poster"
        />

        <div className="game-card-top">
          <span className="gbadge">
            <ClockIcon />
            {badgePlaytime(game.totalSeconds)}
          </span>
          <span
            className={`gbadge ${
              running ? "gbadge--playing" : isLinked ? "gbadge--ready" : "gbadge--muted"
            }`}
          >
            {running ? (
              <span className="live-dot" aria-hidden="true" />
            ) : isLinked ? (
              <CheckIcon />
            ) : (
              <ClockIcon />
            )}
            {running ? "Playing" : isLinked ? "Ready" : "No .exe"}
          </span>
        </div>

        {total > 0 && (
          <div className="game-card-stats">
            <span className="gstat">
              <TrophyIcon />
              {unlocked} / {total}
            </span>
            <span className="gstat">{percent}%</span>
          </div>
        )}

        <div className="game-card-progress" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </div>

        {onToggleFavorite && (
          <button
            type="button"
            className={`gc-star${game.favorite ? " is-on" : ""}`}
            aria-label={game.favorite ? `Unfavorite ${game.title}` : `Favorite ${game.title}`}
            title={game.favorite ? "Remove from favorites" : "Add to favorites"}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(game);
            }}
          >
            <StarIcon />
          </button>
        )}

        <div className="game-card-overlay">
          {onPlay && (
            <button
              type="button"
              className={`btn ${running ? "ghost" : "primary"} btn-sm game-card-play`}
              onClick={(e) => {
                e.stopPropagation();
                if (running && onStop) onStop(game.id);
                else onPlay(game);
              }}
            >
              {running ? "■ Stop" : isLinked ? "▶ Play" : "Link .exe"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
