import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

/** True when the build was given a Supabase project; otherwise social features hide. */
export const socialConfigured = Boolean(url && anonKey);

/**
 * The publishable/anon key is meant for the client. Every table is guarded by
 * row-level security, so it can only ever read its own rows and its friends'.
 */
export const supabase =
  url && anonKey
    ? createClient(url, anonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
          storageKey: "kestrel.auth",
        },
      })
    : null;

export interface KestrelProfileRow {
  id: string;
  display_name: string;
  accent: string;
  friend_code: string;
  share_activity: boolean;
  approved?: boolean;
  profile_logo: string | null;
  profile_banner: string | null;
  profile_banner_type: string | null;
  created_at: string;
  updated_at: string;
}

export interface KestrelSessionRow {
  id: number;
  user_id: string;
  session_key: string;
  game_title: string;
  appid: number | null;
  started_at: string;
  last_seen: string;
  ended_at: string | null;
}

export interface KestrelUnlockRow {
  id: number;
  user_id: string;
  game_title: string;
  appid: number | null;
  api_name: string;
  title: string;
  icon_url: string | null;
  unlocked_at: string;
}

/** Only a friend's public bits; nothing about paths, drives or sessions of theirs. */
export interface FriendSummary {
  id: string;
  display_name: string;
  accent: string;
  share_activity: boolean;
  approved?: boolean;
  profile_logo: string | null;
  profile_banner: string | null;
  profile_banner_type: string | null;
  updated_at?: string;
}

export function friendCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

export const LIVE_SESSION_CUTOFF_MS = 3 * 60 * 1000;
export const ONLINE_CUTOFF_MS = 150 * 1000;

export function isFriendOnline(friend: FriendSummary, now = Date.now()): boolean {
  if (!friend.share_activity || !friend.updated_at) return false;
  const ms = new Date(friend.updated_at).getTime();
  return Number.isFinite(ms) && now - ms < ONLINE_CUTOFF_MS;
}

export interface FriendFeed {
  friends: FriendSummary[];
  playing: KestrelSessionRow[];
  recentSessions: KestrelSessionRow[];
  unlocks: KestrelUnlockRow[];
}

/** Reads the friend list plus everyone's live sessions, recent sessions, and recent unlocks. */
export async function loadFriendFeed(me: string): Promise<FriendFeed> {
  if (!supabase) return { friends: [], playing: [], recentSessions: [], unlocks: [] };

  const { data: edges, error: edgeError } = await supabase
    .from("kestrel_friendships")
    .select("friend_id")
    .eq("user_id", me);
  if (edgeError) throw new Error(edgeError.message);

  const ids = (edges ?? []).map((row) => (row as { friend_id: string }).friend_id);
  if (ids.length === 0) return { friends: [], playing: [], recentSessions: [], unlocks: [] };

  const [{ data: profiles, error: profileError }, { data: sessions, error: sessionsError }, { data: unlocks, error: unlockError }] =
    await Promise.all([
      supabase
        .from("kestrel_profiles")
        .select("id, display_name, accent, share_activity, profile_logo, profile_banner, profile_banner_type, updated_at")
        .in("id", ids),
      supabase
        .from("kestrel_sessions")
        .select("id, user_id, session_key, game_title, appid, started_at, last_seen, ended_at")
        .in("user_id", ids)
        .order("last_seen", { ascending: false })
        .limit(60),
      supabase
        .from("kestrel_unlocks")
        .select("id, user_id, game_title, appid, api_name, title, icon_url, unlocked_at")
        .in("user_id", ids)
        .order("unlocked_at", { ascending: false })
        .limit(30),
    ]);

  const error = profileError ?? sessionsError ?? unlockError;
  if (error) throw new Error(error.message);

  const allSessions = (sessions ?? []) as KestrelSessionRow[];
  const liveCutoff = Date.now() - LIVE_SESSION_CUTOFF_MS;
  const playing = allSessions.filter(
    (s) => !s.ended_at && new Date(s.last_seen).getTime() > liveCutoff
  );

  return {
    friends: (profiles ?? []) as FriendSummary[],
    playing,
    recentSessions: allSessions,
    unlocks: (unlocks ?? []) as KestrelUnlockRow[],
  };
}

/// Friend rows only: two round trips instead of four, which is all the chat list needs.
export async function loadFriends(me: string): Promise<FriendSummary[]> {
  if (!supabase) return [];

  const { data: edges, error: edgeError } = await supabase
    .from("kestrel_friendships")
    .select("friend_id")
    .eq("user_id", me);
  if (edgeError) throw new Error(edgeError.message);

  const ids = (edges ?? []).map((row) => (row as { friend_id: string }).friend_id);
  if (ids.length === 0) return [];

  const { data: profiles, error: profileError } = await supabase
    .from("kestrel_profiles")
    .select("id, display_name, accent, share_activity, profile_logo, profile_banner, profile_banner_type, updated_at")
    .in("id", ids);
  if (profileError) throw new Error(profileError.message);

  return (profiles ?? []) as FriendSummary[];
}

export interface FriendProfileData {
  friend: FriendSummary | null;
  sessions: KestrelSessionRow[];
  unlocks: KestrelUnlockRow[];
}

/** Everything a signed-in user may see about one friend: profile, play sessions, unlocks. */
export async function loadFriendProfile(
  id: string
): Promise<FriendProfileData> {
  if (!supabase) return { friend: null, sessions: [], unlocks: [] };

  const [{ data: friend, error: friendError }, { data: sessions }, { data: unlocks }] =
    await Promise.all([
      supabase
        .from("kestrel_profiles")
        .select(
          "id, display_name, accent, share_activity, profile_logo, profile_banner, profile_banner_type, updated_at"
        )
        .eq("id", id)
        .maybeSingle<FriendSummary>(),
      supabase
        .from("kestrel_sessions")
        .select("id, user_id, session_key, game_title, appid, started_at, last_seen, ended_at")
        .eq("user_id", id)
        .order("last_seen", { ascending: false })
        .limit(80),
      supabase
        .from("kestrel_unlocks")
        .select("id, user_id, game_title, appid, api_name, title, icon_url, unlocked_at")
        .eq("user_id", id)
        .order("unlocked_at", { ascending: false })
        .limit(60),
    ]);

  if (friendError) throw new Error(friendError.message);

  return {
    friend: (friend ?? null) as FriendSummary | null,
    sessions: (sessions ?? []) as KestrelSessionRow[],
    unlocks: (unlocks ?? []) as KestrelUnlockRow[],
  };
}

export interface KestrelMessageRow {
  id: number;
  sender_id: string;
  recipient_id: string;
  body: string;
  created_at: string;
}

/** Chat is only kept for this long, then purged to keep the free plan small. */
export const CHAT_RETENTION_HOURS = 12;

export function chatCutoffIso(): string {
  return new Date(Date.now() - CHAT_RETENTION_HOURS * 60 * 60 * 1000).toISOString();
}

/** The last 12 hours of chat with one friend, oldest first. */
export async function loadMessages(
  me: string,
  friendId: string
): Promise<KestrelMessageRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("kestrel_messages")
    .select("id, sender_id, recipient_id, body, created_at")
    .or(
      `and(sender_id.eq.${me},recipient_id.eq.${friendId}),and(sender_id.eq.${friendId},recipient_id.eq.${me})`
    )
    .gte("created_at", chatCutoffIso())
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []) as KestrelMessageRow[];
}

/** Every message this account can see inside the retention window, newest first. */
export async function loadConversations(me: string): Promise<KestrelMessageRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("kestrel_messages")
    .select("id, sender_id, recipient_id, body, created_at")
    .or(`sender_id.eq.${me},recipient_id.eq.${me}`)
    .gte("created_at", chatCutoffIso())
    .order("created_at", { ascending: false })
    .limit(240);
  if (error) throw new Error(error.message);
  return (data ?? []) as KestrelMessageRow[];
}

export async function sendMessage(
  me: string,
  friendId: string,
  body: string
): Promise<KestrelMessageRow> {
  if (!supabase) throw new Error("Chat needs a signed-in account.");
  const { data, error } = await supabase
    .from("kestrel_messages")
    .insert({ sender_id: me, recipient_id: friendId, body: body.trim().slice(0, 2000) })
    .select("*")
    .single<KestrelMessageRow>();
  if (error) throw new Error(error.message);
  return data as KestrelMessageRow;
}

/**
 * Deletes everything older than the retention window. Runs at most once an hour
 * per machine, so opening Messages does not fire an RPC every single time.
 */
const PURGE_STAMP_KEY = "kestrel.chat.purged_at";

export async function purgeOldMessages(force = false): Promise<void> {
  if (!supabase) return;

  try {
    const last = Number(window.localStorage.getItem(PURGE_STAMP_KEY) ?? 0);
    if (!force && Date.now() - last < 60 * 60 * 1000) return;
  } catch {
    // No storage: fall through and let the server decide.
  }

  const { error } = await supabase.rpc("kestrel_purge_messages");
  if (error) {
    console.warn("Kestrel chat cleanup failed:", error.message);
    return;
  }

  try {
    window.localStorage.setItem(PURGE_STAMP_KEY, String(Date.now()));
  } catch {
    // Best effort only.
  }
}

/** Adds a friend from their code; the server creates both directions at once. */
export async function redeemFriendCode(code: string): Promise<{ ok: boolean; name?: string; error?: string }> {
  if (!supabase) return { ok: false, error: "Social features are not configured" };
  const { data, error } = await supabase.rpc("kestrel_redeem_friend_code", {
    code: code.trim(),
  });
  if (error) throw new Error(error.message);
  return (data ?? { ok: false, error: "Could not add that friend" }) as {
    ok: boolean;
    name?: string;
    error?: string;
  };
}
