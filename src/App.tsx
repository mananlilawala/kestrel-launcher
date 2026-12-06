import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import type { Game, Profile, RunningGame } from "./types";
import { TitleBar } from "./components/TitleBar";
import Sidebar from "./components/Sidebar";
import Home from "./pages/Home";
import Discover from "./pages/Discover";
import CatalogueDetail from "./pages/CatalogueDetail";
import Library from "./pages/Library";
import GameDetail from "./pages/GameDetail";
import ProfilePage from "./pages/Profile";
import Settings from "./pages/Settings";

export type Route =
  | { page: "home" }
  | { page: "discover"; query?: string }
  | { page: "catalogueGame"; appid: number; from: "home" | "discover" }
  | { page: "library" }
  | { page: "game"; id: number }
  | { page: "profile" }
  | { page: "settings" };

export default function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeId, setActiveId] = useState(0);
  const [games, setGames] = useState<Game[]>([]);
  const [running, setRunning] = useState<RunningGame[]>([]);
  const [history, setHistory] = useState<Route[]>([{ page: "home" }]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const route = history[historyIndex] ?? { page: "home" };

  const navigate = useCallback((next: Route) => {
    setHistory((prev) => {
      const sliced = prev.slice(0, historyIndex + 1);
      return [...sliced, next];
    });
    setHistoryIndex((i) => i + 1);
  }, [historyIndex]);

  const goBack = useCallback(() => {
    setHistoryIndex((i) => Math.max(0, i - 1));
  }, []);

  const goForward = useCallback(() => {
    setHistoryIndex((i) => Math.min(history.length - 1, i + 1));
  }, [history.length]);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 3800);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [profileList, id, gameList, runningList] = await Promise.all([
        api.listProfiles(),
        api.activeProfileId(),
        api.listGames(),
        api.runningGames(),
      ]);
      setProfiles(profileList);
      setActiveId(id);
      setGames(gameList);
      setRunning(runningList);
    } catch (error) {
      notify(String(error));
    } finally {
      setReady(true);
    }
  }, [notify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const stopGame = useCallback(
    async (id: number) => {
      try {
        await api.stopGame(id);
        notify("Game stopped — session saved");
        await refresh();
      } catch (error) {
        notify(String(error));
      }
    },
    [notify, refresh]
  );

  useEffect(() => {
    const pending = [
      listen("session-started", () => void refresh()),
      listen("session-ended", () => void refresh()),
      listen("library-updated", () => void refresh()),
      listen<{ achievements?: Array<{ title: string }> }>(
        "achievement-unlocked",
        (event) => {
          const first = event.payload?.achievements?.[0];
          if (first) notify(`Achievement unlocked · ${first.title}`);
        }
      ),
    ];
    return () => {
      pending.forEach((item) =>
        item.then((unlisten) => unlisten()).catch(() => undefined)
      );
    };
  }, [refresh]);

  // Scanned or hand-added games start without a Steam App ID. Match them once per
  // launch so library and profile artwork fill in everywhere, not just in Library.
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      void api
        .resolveMissingArtwork()
        .then((found) => {
          if (found > 0) void refresh();
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [ready, refresh]);

  const activeProfile = profiles.find((profile) => profile.id === activeId) ?? null;

  if (!ready) {
    return (
      <div className="app-shell">
        <TitleBar
          canGoBack={false}
          canGoForward={false}
          onBack={goBack}
          onForward={goForward}
          onSearch={(q) => navigate({ page: "discover", query: q })}
        />
        <div className="boot">
          <div className="boot-mark" />
          <span>Warming up</span>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <TitleBar
        canGoBack={historyIndex > 0}
        canGoForward={historyIndex < history.length - 1}
        onBack={goBack}
        onForward={goForward}
        onSearch={(q) => navigate({ page: "discover", query: q })}
      />

      <div className="app">
        <Sidebar
          profiles={profiles}
          activeId={activeId}
          games={games}
          route={route}
          onNavigate={navigate}
        />

        <main className="main">
          {route.page === "home" && (
            <Home
              onOpenCatalogueGame={(appid) =>
                navigate({ page: "catalogueGame", appid, from: "home" })
              }
              onOpenDiscover={() => navigate({ page: "discover" })}
              notify={notify}
            />
          )}

          {route.page === "discover" && (
            <Discover
              initialQuery={route.query}
              onOpenCatalogueGame={(appid) =>
                navigate({ page: "catalogueGame", appid, from: "discover" })
              }
              notify={notify}
            />
          )}

          {route.page === "catalogueGame" && (
            <CatalogueDetail
              appid={route.appid}
              libraryGames={games}
              onBack={goBack}
              onOpenLibraryGame={(id) => navigate({ page: "game", id })}
              onChanged={refresh}
              notify={notify}
            />
          )}

          {route.page === "library" && (
            <Library
              games={games}
              running={running}
              profile={activeProfile}
              onOpen={(id) => navigate({ page: "game", id })}
              onStop={stopGame}
              onChanged={refresh}
              notify={notify}
            />
          )}

          {route.page === "game" && (
            <GameDetail
              gameId={route.id}
              running={running.find((item) => item.gameId === route.id) ?? null}
              onStop={stopGame}
              onBack={() => navigate({ page: "library" })}
              onChanged={refresh}
              notify={notify}
            />
          )}

          {route.page === "profile" && (
            <ProfilePage
              profile={activeProfile}
              games={games}
              onChanged={refresh}
              onOpenGame={(id) => navigate({ page: "game", id })}
              onOpenLibrary={() => navigate({ page: "library" })}
              notify={notify}
            />
          )}

          {route.page === "settings" && <Settings notify={notify} />}
        </main>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
