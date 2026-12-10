import { useEffect, useMemo, useRef, useState } from "react";
import type { Game, Profile } from "../types";
import type { Route } from "../App";
import Avatar from "./Avatar";
import { CatalogueImage } from "./CatalogueImage";
import { useSocial } from "../SocialProvider";

interface SidebarProps {
  profiles: Profile[];
  activeId: number;
  games: Game[];
  route: Route;
  onNavigate: (route: Route) => void;
  onBigPicture?: () => void;
  points?: number;
}

type NavKey = "home" | "discover" | "library" | "downloads" | "friends";

const NAV: { key: NavKey; label: string; path: string }[] = [
  { key: "home", label: "Home", path: "M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" },
  {
    key: "discover",
    label: "Catalogue",
    path: "M4 5.5h6v6H4zM14 5.5h6v6h-6zM4 14.5h6v6H4zM14 14.5h6v6h-6z",
  },
  {
    key: "library",
    label: "Library",
    path: "M5 4h4v16H5zM11 4h3.2v16H11zM15.8 4.6l3.2 1v14.6l-3.2-1z",
  },
  {
    key: "downloads",
    label: "Downloads",
    path: "M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  },
  {
    key: "friends",
    label: "Friends",
    path: "M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11zm0 2.2c-3.1 0-5.6 1.7-5.6 3.8V20h11.2v-3c0-2.1-2.5-3.8-5.6-3.8zM16.5 11a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4zm.4 2.3c-.5 0-1 .1-1.5.2 1.3.9 2.1 2.1 2.1 3.5v3h3.4v-2.4c0-1.9-1.8-3.4-4-4.3z",
  },
];

/** Left rail: profile menu, navigation, then a filterable game list, like Hydra. */
export default function Sidebar({
  profiles,
  activeId,
  games,
  route,
  onNavigate,
  onBigPicture,
  points = 0,
}: SidebarProps) {
  const active = profiles.find((profile) => profile.id === activeId) ?? null;
  const { profile: socialProfile, session, signOut } = useSocial();
  const [menuOpen, setMenuOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const menuRef = useRef<HTMLDivElement | null>(null);

  const currentPage =
    route.page === "game"
      ? "library"
      : route.page === "catalogueGame"
        ? "discover"
        : route.page;

  const visibleGames = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const list = query
      ? games.filter((game) => game.title.toLowerCase().includes(query))
      : games;
    return list.slice(0, 60);
  }, [filter, games]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const go = (next: Route) => {
    setMenuOpen(false);
    onNavigate(next);
  };

  return (
    <aside className="sidebar">
      <div className="sx-head">
        <div className="sx-brand">
          <svg viewBox="0 0 1024 1024" className="sx-mark" aria-hidden="true">
            <path
              d="M512 292 L150 430 L420 548 L470 650 L470 762 L512 722 L554 762 L554 650 L604 548 L874 430 Z"
              fill="currentColor"
            />
          </svg>
          <span className="sx-brand-name">Kestrel</span>
          <span className="sx-version">v0.2.0</span>
        </div>

        <div className="sx-profile-wrap" ref={menuRef}>
          <button
            type="button"
            className={`sx-profile ${menuOpen ? "open" : ""}`}
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
          >
            <Avatar
              name={active?.name ?? "Player"}
              src={socialProfile?.profile_logo ?? active?.avatar}
              accent={active?.accent ?? "#da70d6"}
              size="md"
            />
            <span className="sx-profile-text">
              <span className="sx-profile-name">{active?.name ?? "Player"}</span>
              {points > 0 && (
                <span className="sx-profile-points">{points.toLocaleString()} pts</span>
              )}
            </span>
            <svg
              viewBox="0 0 16 16"
              className={`sx-chevron ${menuOpen ? "up" : ""}`}
              aria-hidden="true"
            >
              <path
                d="M4 6l4 4 4-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>

          {menuOpen && (
            <div className="sx-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => go({ page: "profile" })}>
                <span className="sx-menu-icon">◍</span> See profile
              </button>
              <button type="button" role="menuitem" onClick={() => go({ page: "friends" })}>
                <span className="sx-menu-icon">⚑</span> Friends
              </button>
              <button type="button" role="menuitem" onClick={() => go({ page: "messages" })}>
                <span className="sx-menu-icon">✉</span> Messages
              </button>
              <button type="button" role="menuitem" onClick={() => go({ page: "settings" })}>
                <span className="sx-menu-icon">⚙</span> Settings
              </button>
              {onBigPicture && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onBigPicture();
                  }}
                >
                  <span className="sx-menu-icon">▭</span> Big Picture
                </button>
              )}
              {session && (
                <>
                  <span className="sx-menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    onClick={() => {
                      setMenuOpen(false);
                      void signOut();
                    }}
                  >
                    <span className="sx-menu-icon">⇥</span> Sign out
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <nav className="sx-nav">
        {NAV.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`sx-nav-item ${currentPage === item.key ? "active" : ""}`}
            onClick={() => go({ page: item.key } as Route)}
          >
            <svg viewBox="0 0 24 24" className="sx-nav-icon" aria-hidden="true">
              <path
                d={item.path}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
            {item.label}
          </button>
        ))}
      </nav>

      <div className="sx-filter">
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter library"
          aria-label="Filter library"
        />
        <button
          type="button"
          className="sx-filter-btn"
          title="Clear filter"
          onClick={() => setFilter("")}
          aria-label="Clear filter"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M4 6h16M7 12h10M10 18h4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      <div className="sx-games">
        {visibleGames.length === 0 ? (
          <p className="sx-empty">{games.length === 0 ? "No games yet" : "No match"}</p>
        ) : (
          visibleGames.map((game) => (
            <button
              key={game.id}
              type="button"
              className={`sx-game ${
                route.page === "game" && route.id === game.id ? "active" : ""
              }`}
              onClick={() => go({ page: "game", id: game.id })}
              title={game.title}
            >
              <span className="sx-game-thumb">
                <CatalogueImage
                  title={game.title}
                  appid={game.appid}
                  sources={[game.coverUrl]}
                  variant="poster"
                />
              </span>
              <span className="sx-game-name">{game.title}</span>
            </button>
          ))
        )}
      </div>

      {onBigPicture && (
        <button
          type="button"
          className="sx-bigpicture"
          onClick={onBigPicture}
          title="Big Picture mode (F11)"
        >
          <svg viewBox="0 0 24 24" className="sx-nav-icon" aria-hidden="true">
            <path
              d="M3 5h18v11H3zM8 20h8M12 16v4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Big Picture
          <span className="sx-kbd">F11</span>
        </button>
      )}
    </aside>
  );
}
