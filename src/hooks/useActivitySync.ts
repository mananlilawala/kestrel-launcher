import { useEffect, useRef } from "react";
import { api } from "../api";
import { useSocial } from "../SocialProvider";
import { supabase } from "../social";
import type { Game, RunningGame } from "../types";

const HEARTBEAT_MS = 30_000;
const PRESENCE_MS = 45_000;
const UNLOCK_SCAN_MS = 10 * 60_000;

function sessionKey(game: RunningGame): string {
  return `${game.gameId}:${game.startedAt}`;
}

/**
 * Mirrors *only* friend-visible facts to Supabase while a game runs: the game
 * title, its app id and when the session started. Local paths never leave the PC.
 */
export function useActivitySync(games: Game[], running: RunningGame[]) {
  const { session, profile } = useSocial();
  const userId = session?.user.id ?? null;
  const sharing = Boolean(profile?.approved && profile?.share_activity);
  const previous = useRef<Map<string, RunningGame>>(new Map());
  const gameRef = useRef<Game[]>(games);
  gameRef.current = games;

  useEffect(() => {
    if (!supabase || !userId || !sharing) {
      previous.current = new Map();
      return;
    }
    const client = supabase;

    const titleFor = (gameId: number) =>
      gameRef.current.find((game) => game.id === gameId)?.title ?? "Unknown game";
    const appidFor = (gameId: number) =>
      gameRef.current.find((game) => game.id === gameId)?.appid ?? null;

    const current = new Map<string, RunningGame>();
    for (const game of running) current.set(sessionKey(game), game);

    let cancelled = false;

    async function pushState() {
      const nowIso = new Date().toISOString();

      for (const [key] of previous.current) {
        if (!current.has(key)) {
          await client
            .from("kestrel_sessions")
            .update({ ended_at: nowIso, last_seen: nowIso })
            .eq("user_id", userId)
            .eq("session_key", key);
        }
      }

      for (const [key, game] of current) {
        await client.from("kestrel_sessions").upsert(
          {
            user_id: userId,
            session_key: key,
            game_title: titleFor(game.gameId),
            appid: appidFor(game.gameId),
            started_at: new Date(game.startedAt * 1000).toISOString(),
            last_seen: nowIso,
            ended_at: null,
          },
          { onConflict: "user_id,session_key" }
        );
      }

      previous.current = current;
    }

    void pushState().catch(() => undefined);
    const timer = window.setInterval(() => {
      if (cancelled) return;
      void pushState().catch(() => undefined);
    }, HEARTBEAT_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [userId, sharing, running]);

  // Presence heartbeat: keep updated_at fresh while Kestrel is open so friends
  // see you as Online even when you are not currently in a game.
  useEffect(() => {
    if (!supabase || !userId || !sharing) return;
    const client = supabase;
    let cancelled = false;

    async function pulse() {
      if (cancelled) return;
      await client
        .from("kestrel_profiles")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", userId);
    }

    void pulse().catch(() => undefined);
    const timer = window.setInterval(() => {
      if (!cancelled) void pulse().catch(() => undefined);
    }, PRESENCE_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void pulse().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [userId, sharing]);

  useEffect(() => {
    if (!supabase || !userId || !sharing) return;
    const client = supabase;
    let cancelled = false;

    async function pushUnlocks() {
      const items = await api.profileAchievements(300);
      const rows = items
        .filter((item) => item.unlocked && item.unlockTime)
        .map((item) => ({
          user_id: userId,
          game_title: item.gameTitle,
          appid:
            gameRef.current.find((game) => game.id === item.gameId)?.appid ?? null,
          api_name: item.title,
          title: item.title,
          icon_url: item.iconUrl,
          unlocked_at: new Date((item.unlockTime ?? 0) * 1000).toISOString(),
        }));
      if (rows.length === 0 || cancelled) return;
      await client.from("kestrel_unlocks").upsert(rows, {
        onConflict: "user_id,game_title,api_name",
        ignoreDuplicates: true,
      });
    }

    void pushUnlocks().catch(() => undefined);
    const timer = window.setInterval(() => {
      if (cancelled) return;
      void pushUnlocks().catch(() => undefined);
    }, UNLOCK_SCAN_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [userId, sharing]);
}
