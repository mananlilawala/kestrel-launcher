import { useEffect, useMemo, useRef, useState } from "react";
import type { Game, Profile } from "../types";
import type { Route } from "../App";
import Avatar from "./Avatar";
import { CatalogueImage } from "./CatalogueImage";
import { useSocial } from "../SocialProvider";
import {
  CompassIcon,
  DownloadIcon,
  HomeIcon,
  LibraryIcon,
  LogOutIcon,
  MessageIcon,
  SearchIcon,
  SettingsIcon,
  TvIcon,
  UserIcon,
  UsersIcon,
} from "./Icons";

interface SidebarProps {
  profiles: Profile[];
  activeId: number;
  games: Game[];
  runningIds?: Set<number>;
  activeDownloadCount?: number;
  unreadMessages?: number;
  route: Route;
  onNavigate: (route: Route) => void;
  onBigPicture?: () => void;
  points?: number;
}

type NavKey = "home" | "discover" | "library" | "friends";

const NAV: {
  key: NavKey;
  label: string;
  Icon: React.ComponentType<{ size?: number }>;
}[] = [
  { key: "home", label: "Home", Icon: HomeIcon },
  { key: "discover", label: "Browse", Icon: CompassIcon },
  { key: "library", label: "Library", Icon: LibraryIcon },
  { key: "friends", label: "Friends", Icon: UsersIcon },
];

export default function Sidebar({
  profiles,
  activeId,
  games,
  runningIds,
  activeDownloadCount = 0,
  unreadMessages = 0,
  route,
  onNavigate,
  onBigPicture,
  points = 0,
}: SidebarProps) {
  const active = profiles.find((profile) => profile.id === activeId) ?? null;
  const { profile: socialProfile, session, signOut } = useSocial();
  const displayName =
    active?.name && active.name !== "Player"
      ? active.name
      : socialProfile?.display_name || active?.name || "Player";
  const [menuOpen, setMenuOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const menuRef = useRef<HTMLDivElement | null>(null);

  const currentPage =
    route.page === "game"
      ? "library"
      : route.page === "catalogueGame"
        ? "discover"
        : route.page === "friend"
          ? "friends"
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
    <aside className="ak-sidebar">
      <div className="ak-brand">
        <div className="ak-brand-left">
          <div className="ak-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 1024 1024">
              <path
                d="M512 240 L140 400 L420 535 L470 650 L470 785 L512 738 L554 785 L554 650 L604 535 L884 400 Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <span className="ak-brand-word">
            KES<span>TREL</span>
          </span>
        </div>
        <span className="ak-brand-ver">v0.3</span>
      </div>

      <nav className="ak-nav" aria-label="Main navigation">
        {NAV.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            className={`ak-nav-item ${currentPage === key ? "active" : ""}`}
            onClick={() => go({ page: key } as Route)}
          >
            <Icon size={16} />
            <span>{label}</span>
            {key === "friends" && unreadMessages > 0 && (
              <span
                className="ak-nav-badge ak-nav-badge--alert"
                title={`${unreadMessages} unread message${unreadMessages === 1 ? "" : "s"}`}
              >
                {unreadMessages > 99 ? "99+" : unreadMessages}
              </span>
            )}
          </button>
        ))}
      </nav>

      <div className="ak-sidebar-section">
        <div className="ak-sidebar-head">
          <span className="ak-sidebar-label">Installed</span>
          <span className="ak-sidebar-count">{games.length}</span>
        </div>

        <div className="ak-sidebar-filter">
          <SearchIcon size={13} />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter installed…"
            aria-label="Filter installed games"
          />
        </div>

        <div className="ak-installed-list">
          {visibleGames.length === 0 ? (
            <p className="sx-empty">{games.length === 0 ? "No games yet" : "No match"}</p>
          ) : (
            visibleGames.map((game) => {
              const isRunning = runningIds?.has(game.id) ?? false;
              const isLinked = !game.exePath.startsWith("catalogue://");
              const isSelected = route.page === "game" && route.id === game.id;

              return (
                <button
                  key={game.id}
                  type="button"
                  className={`ak-installed-item ${isSelected ? "active" : ""}`}
                  onClick={() => go({ page: "game", id: game.id })}
                  title={game.title}
                >
                  <span className="ak-installed-thumb">
                    <CatalogueImage
                      title={game.title}
                      appid={game.appid}
                      sources={[game.coverUrl]}
                      variant="poster"
                    />
                  </span>
                  <span className="ak-installed-name">{game.title}</span>
                  <span
                    className={`ak-status-dot ${
                      isRunning ? "running" : isLinked ? "ready" : "unlinked"
                    }`}
                    title={isRunning ? "Playing" : isLinked ? "Installed" : "Not linked"}
                  />
                </button>
              );
            })
          )}
        </div>
      </div>

      <div className="ak-user-wrap" ref={menuRef}>
        {menuOpen && (
          <div className="ak-user-menu" role="menu">
            <button type="button" role="menuitem" onClick={() => go({ page: "profile" })}>
              <UserIcon size={14} /> Profile
            </button>
            <button type="button" role="menuitem" onClick={() => go({ page: "friends" })}>
              <UsersIcon size={14} /> Friends
              {unreadMessages > 0 && (
                <span className="ak-nav-badge ak-nav-badge--alert">
                  {unreadMessages > 99 ? "99+" : unreadMessages}
                </span>
              )}
            </button>
            <button type="button" role="menuitem" onClick={() => go({ page: "messages" })}>
              <MessageIcon size={14} /> Messages
              {unreadMessages > 0 && (
                <span className="ak-nav-badge ak-nav-badge--alert">
                  {unreadMessages > 99 ? "99+" : unreadMessages}
                </span>
              )}
            </button>
            <button type="button" role="menuitem" onClick={() => go({ page: "settings" })}>
              <SettingsIcon size={14} /> Settings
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
                <TvIcon size={14} /> Big Picture (F11)
              </button>
            )}
            {session && (
              <>
                <span className="ak-user-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    setMenuOpen(false);
                    void signOut();
                  }}
                >
                  <LogOutIcon size={14} /> Sign out
                </button>
              </>
            )}
          </div>
        )}

        <div className="ak-user-card">
          <button
            type="button"
            className="ak-user-trigger"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            title="Account menu"
          >
            <span className="ak-user-avatar-wrap">
              <Avatar
                name={displayName}
                src={socialProfile?.profile_logo ?? active?.avatar}
                accent={active?.accent ?? "#e11d2e"}
                size="md"
              />
              {unreadMessages > 0 && (
                <span
                  className="ak-unread-dot"
                  title={`${unreadMessages} unread message${unreadMessages === 1 ? "" : "s"}`}
                />
              )}
            </span>
            <span className="ak-user-meta">
              <span className="ak-user-name">{displayName}</span>
              <span className="ak-user-sub">
                {points > 0 ? `${points.toLocaleString()} pts` : "Player"}
              </span>
            </span>
          </button>

          <div className="ak-user-actions">
            {onBigPicture && (
              <button
                type="button"
                className="ak-user-btn"
                onClick={onBigPicture}
                title="Big Picture mode (F11)"
                aria-label="Big Picture mode"
              >
                <TvIcon size={14} />
              </button>
            )}
            <button
              type="button"
              className="ak-user-btn"
              onClick={() => go({ page: "settings" })}
              title="Settings"
              aria-label="Settings"
            >
              <SettingsIcon size={14} />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
