import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import type { Game, Profile, RunningGame } from "./types";
import { TitleBar } from "./components/TitleBar";
import Sidebar from "./components/Sidebar";
// Pages are split into their own chunks: the launcher opens on Home and the
// heavier screens (game details, friends, chat, settings) load on demand.
const Home = lazy(() => import("./pages/Home"));
const Discover = lazy(() => import("./pages/Discover"));
const CatalogueDetail = lazy(() => import("./pages/CatalogueDetail"));
const Library = lazy(() => import("./pages/Library"));
const Downloads = lazy(() => import("./pages/Downloads"));
const GameDetail = lazy(() => import("./pages/GameDetail"));
const ProfilePage = lazy(() => import("./pages/Profile"));
const Friends = lazy(() => import("./pages/Friends"));
const Messages = lazy(() => import("./pages/Messages"));
const Settings = lazy(() => import("./pages/Settings"));
const FriendProfilePage = lazy(() => import("./pages/FriendProfile"));
import BigPicture from "./components/BigPicture";
import AuthScreen from "./components/AuthScreen";
import { DetailSkeleton } from "./components/DetailSkeleton";
import { useSocial } from "./SocialProvider";
import { useActivitySync } from "./hooks/useActivitySync";
import { useUnreadMessages } from "./hooks/useUnreadMessages";
import Avatar from "./components/Avatar";

export type Route =
  | { page: "home" }
  | { page: "discover"; query?: string; tag?: string | null }
  | { page: "catalogueGame"; appid: number; from: "home" | "discover" }
  | { page: "library" }
  | { page: "downloads" }
  | { page: "game"; id: number }
  | { page: "profile" }
  | { page: "friends" }
  | { page: "friend"; userId: string }
  | { page: "messages"; friendId?: string }
  | { page: "settings" };

export default function App() {
  const social = useSocial();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeId, setActiveId] = useState(0);
  const [games, setGames] = useState<Game[]>([]);
  const [running, setRunning] = useState<RunningGame[]>([]);
  const [history, setHistory] = useState<Route[]>([{ page: "home" }]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [bigPicture, setBigPicture] = useState(false);
  const [points, setPoints] = useState(0);
  const [dlSummary, setDlSummary] = useState({ count: 0, speedBps: 0 });
  const [activeChatFriendId, setActiveChatFriendId] = useState<string | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  const route = history[historyIndex] ?? { page: "home" };
  const { unreadByFriend, totalUnread, popup, dismissPopup } = useUnreadMessages(
    route.page === "messages" ? activeChatFriendId : null
  );

  const navigate = useCallback((next: Route) => {
    setHistory((prev) => {
      const sliced = prev.slice(0, historyIndex + 1);
      return [...sliced, next];
    });
    setHistoryIndex((i) => i + 1);
  }, [historyIndex]);

  // New screen, new top of page: no leftover scroll position from the last one.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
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
      const [profileList, id, gameList, runningList, pointTotal] = await Promise.all([
        api.listProfiles(),
        api.activeProfileId(),
        api.listGames(),
        api.runningGames(),
        api.achievementPoints().catch(() => null),
      ]);
      setProfiles(profileList);
      setActiveId(id);
      setGames(gameList);
      setRunning(runningList);
      if (pointTotal) setPoints(pointTotal.total);
    } catch (error) {
      notify(String(error));
    } finally {
      setReady(true);
    }
  }, [notify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The Rust watcher notices games started outside Kestrel. Polling keeps the
  // running badge and Stop button correct inside the launcher as well.
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const list = await api.runningGames();
        if (cancelled) return;
        setRunning((current) => {
          const same =
            current.length === list.length &&
            current.every(
              (item, index) =>
                item.gameId === list[index].gameId &&
                item.startedAt === list[index].startedAt
            );
          return same ? current : list;
        });
      } catch {
        // A failed poll simply waits for the next tick.
      }
    };

    const timer = window.setInterval(() => void poll(), 4000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useActivitySync(games, running);

  // F11 is the usual console-mode key on a keyboard; Esc leaves the overlay.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "F11") {
        event.preventDefault();
        setBigPicture((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
    const syncDownloads = () => {
      void api
        .listDownloads()
        .then((list) => {
          const active = list.filter((d) => d.status === "active");
          const speedBps = active.reduce((sum, d) => sum + (d.speedBps ?? 0), 0);
          setDlSummary({ count: active.length, speedBps });
        })
        .catch(() => undefined);
    };
    syncDownloads();
    const pending = [
      listen("session-started", () => void refresh()),
      listen("session-ended", () => void refresh()),
      listen("library-updated", () => void refresh()),
      listen("downloads-updated", syncDownloads),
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
  const runningIds = new Set(running.map((r) => r.gameId));

  // Keep the shared display name in sync with the active Kestrel profile, but
  // never overwrite a real account name with a fresh install's "Player" default.
  useEffect(() => {
    const localName = activeProfile?.name.trim();
    const socialName = social.profile?.display_name.trim();
    if (!social.session || !social.profile || !activeProfile || !localName) return;

    if (localName === "Player" && socialName && socialName !== "Player") {
      void api
        .updateProfile(
          activeProfile.id,
          socialName,
          activeProfile.accent,
          activeProfile.avatar,
          activeProfile.bio
        )
        .then(() => refresh())
        .catch(() => undefined);
      return;
    }

    if (localName === "Player" || socialName === localName) return;
    void social.updateDisplayName(localName).catch(() => undefined);
  }, [activeProfile, refresh, social]);

  if (!ready || social.status === "loading") {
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

  if (social.configured && !social.session && !social.skipped) {
    return <AuthScreen />;
  }

  return (
    <div className="app-shell">
      <TitleBar
        canGoBack={historyIndex > 0}
        canGoForward={historyIndex < history.length - 1}
        onBack={goBack}
        onForward={goForward}
        onSearch={(q) => navigate({ page: "discover", query: q })}
        activeDownloadCount={dlSummary.count}
        activeDownloadSpeedBps={dlSummary.speedBps}
        onOpenDownloads={() => navigate({ page: "downloads" })}
      />

      <div className="app">
        <Sidebar
          profiles={profiles}
          activeId={activeId}
          games={games}
          runningIds={runningIds}
          activeDownloadCount={dlSummary.count}
          unreadMessages={totalUnread}
          route={route}
          onNavigate={navigate}
          onBigPicture={() => setBigPicture(true)}
          points={points}
        />

        <main className="main" ref={mainRef}>
          <Suspense
            fallback={
              route.page === "game" || route.page === "catalogueGame" ? (
                <DetailSkeleton
                  onBack={goBack}
                  backLabel={route.page === "game" ? "Library" : "Back"}
                />
              ) : (
                <div className="page">
                  <div className="ak-skel-spinner-row" style={{ padding: "24px 0" }}>
                    <span className="ak-spinner" aria-hidden="true" />
                    <span className="subtle">Loading…</span>
                  </div>
                </div>
              )
            }
          >
          {route.page === "home" && (
            <Home
              libraryGames={games}
              onOpenCatalogueGame={(appid) =>
                navigate({ page: "catalogueGame", appid, from: "home" })
              }
              onOpenLibraryGame={(id) => navigate({ page: "game", id })}
              onOpenDiscover={(tag) => navigate({ page: "discover", tag })}
              onChanged={refresh}
              notify={notify}
            />
          )}

          {route.page === "discover" && (
            <Discover
              initialQuery={route.query}
              initialTag={route.tag}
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

          {route.page === "friends" && (
            <Friends
              notify={notify}
              unreadByFriend={unreadByFriend}
              onOpenFriend={(userId) => navigate({ page: "friend", userId })}
              onMessageFriend={(userId) => navigate({ page: "messages", friendId: userId })}
            />
          )}

          {route.page === "friend" && (
            <FriendProfilePage
              userId={route.userId}
              onBack={() => navigate({ page: "friends" })}
              onMessage={(userId) => navigate({ page: "messages", friendId: userId })}
              notify={notify}
            />
          )}

          {route.page === "messages" && (
            <Messages
              notify={notify}
              initialFriendId={route.friendId}
              unreadByFriend={unreadByFriend}
              onActiveFriendChange={setActiveChatFriendId}
            />
          )}

          {route.page === "settings" && <Settings notify={notify} />}
          </Suspense>
        </main>
      </div>

      {bigPicture && (
        <BigPicture
          games={games}
          running={running}
          profileName={activeProfile?.name ?? "Player"}
          points={points}
          onLaunch={(id) => void api.launchGame(id).catch((error) => notify(String(error)))}
          onOpenGame={(id) => {
            setBigPicture(false);
            navigate({ page: "game", id });
          }}
          onExit={() => setBigPicture(false)}
        />
      )}

      {popup && (
        <div
          className="msg-overlay-toast"
          role="status"
          aria-live="polite"
          onClick={() => {
            const targetId = popup.friendId;
            dismissPopup();
            navigate({ page: "messages", friendId: targetId });
          }}
        >
          <Avatar
            name={popup.name}
            src={popup.avatar}
            accent={popup.accent}
            size="md"
          />
          <div className="msg-overlay-body">
            <span className="msg-overlay-name">{popup.name}</span>
            <span className="msg-overlay-sub">
              {popup.count === 1
                ? "Sent you a message"
                : `Sent you ${popup.count} messages`}
            </span>
          </div>
          <button
            type="button"
            className="msg-overlay-close"
            aria-label="Dismiss notification"
            onClick={(event) => {
              event.stopPropagation();
              dismissPopup();
            }}
          >
            ×
          </button>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
