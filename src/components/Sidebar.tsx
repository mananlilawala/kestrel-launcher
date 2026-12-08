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
}

const NAV: {
  key: "home" | "discover" | "library" | "friends" | "messages" | "profile" | "settings";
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
    key: "friends",
    label: "Friends",
    path: "M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11zm0 2.2c-3.1 0-5.6 1.7-5.6 3.8V20h11.2v-3c0-2.1-2.5-3.8-5.6-3.8zM16.5 11a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4zm.4 2.3c-.5 0-1 .1-1.5.2 1.3.9 2.1 2.1 2.1 3.5v3h3.4v-2.4c0-1.9-1.8-3.4-4-4.3z",
  },
  {
    key: "messages",
    label: "Messages",
    path: "M4 5.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9.2L5 20v-3.5H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z",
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
  const { profile: socialProfile } = useSocial();
  const currentPage =
    route.page === "game"
      ? "library"
      : route.page === "catalogueGame"
        ? "discover"
        : route.page;

  return (
    <aside className="sidebar">
      <div className="brand">
        <svg viewBox="0 0 1024 1024" className="brand-mark" aria-hidden="true">
          <path
            d="M512 292 L150 430 L420 548 L470 650 L470 762 L512 722 L554 762 L554 650 L604 548 L874 430 Z"
            fill="currentColor"
          />
      </svg>
        <div className="brand-text">
          <span className="brand-name">KESTREL</span>
          <span className="brand-tag">hydra-inspired launcher</span>
        </div>
      </div>

      <div className="sidebar-nav-group">
        <span className="sidebar-label">Browse</span>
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
      </div>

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
                <span className="sidebar-game-thumb">
                  <CatalogueImage
                    title={game.title}
                    appid={game.appid}
                    sources={[game.coverUrl]}
                    variant="poster"
                  />
                </span>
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
            src={socialProfile?.profile_logo ?? active?.avatar}
            accent={active?.accent ?? "#e8873a"}
          />
          <span className="profile-switch-name">
            {active?.name ?? "Player"}
            <span className="profile-switch-meta">Your profile</span>
          </span>
        </button>
      </div>
    </aside>
  );
}
