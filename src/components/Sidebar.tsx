import type { Game, Profile } from "../types";
import type { Route } from "../App";
import Avatar from "./Avatar";

interface SidebarProps {
  profiles: Profile[];
  activeId: number;
  games: Game[];
  route: Route;
  onNavigate: (route: Route) => void;
}

const NAV: {
  key: "home" | "discover" | "library" | "profile" | "settings";
  label: string;
  path: string;
}[] = [
  {
    key: "home",
    label: "Home",
    path: "M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  },
  {
    key: "discover",
    label: "Discover",
    path: "M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm3.5 6.5l-2.2 5.3-5.3 2.2 2.2-5.3z",
  },
  {
    key: "library",
    label: "Library",
    path: "M4 5.5h6v6H4zM14 5.5h6v6h-6zM4 14.5h6v6H4zM14 14.5h6v6h-6z",
  },
  {
    key: "profile",
    label: "Profile",
    path: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0",
  },
  {
    key: "settings",
    label: "Settings",
    path: "M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.4-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4z",
  },
];

export default function Sidebar({
  profiles,
  activeId,
  games,
  route,
  onNavigate,
}: SidebarProps) {
  const active = profiles.find((profile) => profile.id === activeId) ?? null;
  const currentPage =
    route.page === "game"
      ? "library"
      : route.page === "catalogueGame"
        ? "discover"
        : route.page;

  return (
    <aside className="sidebar">
      <div className="brand">
        <svg viewBox="0 0 32 32" className="brand-mark" aria-hidden="true">
          <path
            d="M4 26 L14 6 L18 6 L11 20 L20 20 L26 26 Z"
            fill="currentColor"
            opacity="0.92"
          />
          <path d="M17 6 L26 6 L21.5 14 Z" fill="currentColor" opacity="0.55" />
        </svg>
        <div className="brand-text">
          <span className="brand-name">KESTREL</span>
          <span className="brand-tag">hydra-inspired launcher</span>
        </div>
      </div>

      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`nav-item ${currentPage === item.key ? "active" : ""}`}
            onClick={() => onNavigate({ page: item.key } as Route)}
          >
            <svg viewBox="0 0 24 24" className="nav-icon" aria-hidden="true">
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

      {games.length > 0 && (
        <div className="sidebar-games">
          <span className="sidebar-label">My Library</span>
          <div className="sidebar-games-list">
            {games.slice(0, 12).map((game) => (
              <button
                key={game.id}
                type="button"
                className={`sidebar-game-item ${
                  route.page === "game" && route.id === game.id ? "active" : ""
                }`}
                onClick={() => onNavigate({ page: "game", id: game.id })}
                title={game.title}
              >
                <span className="sidebar-game-dot" />
                <span className="sidebar-game-title">{game.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="sidebar-footer">
        <span className="sidebar-label">Your profile</span>
        <button
          type="button"
          className="profile-switch"
          onClick={() => onNavigate({ page: "profile" })}
          title="Open your profile"
        >
          <Avatar
            name={active?.name ?? "Player"}
            src={active?.avatar}
            accent={active?.accent ?? "#e8873a"}
          />
          <span className="profile-switch-name">
            {active?.name ?? "Player"}
            <span className="profile-switch-meta">Local profile</span>
          </span>
        </button>
      </div>
    </aside>
  );
}
