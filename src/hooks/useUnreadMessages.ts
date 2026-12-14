import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSocial } from "../SocialProvider";
import {
  loadConversations,
  loadFriends,
  supabase,
  type FriendSummary,
  type KestrelMessageRow,
} from "../social";

export interface MessagePopup {
  friendId: string;
  name: string;
  avatar: string | null;
  accent: string;
  count: number;
}

const POPUP_TTL_MS = 6000;

function readStorageKey(userId: string): string {
  return `kestrel.messages.read_map.${userId}`;
}

function loadReadMap(userId: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(readStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveReadMap(userId: string, map: Record<string, number>) {
  try {
    window.localStorage.setItem(readStorageKey(userId), JSON.stringify(map));
  } catch {
    // Best effort only.
  }
}

/**
 * Tracks unread direct messages across the app (including messages received
 * while the launcher was closed) and emits a Steam-style privacy-preserving
 * popup when a new message arrives in real time.
 */
export function useUnreadMessages(activeChatFriendId: string | null) {
  const { session } = useSocial();
  const me = session?.user.id ?? null;

  const [unreadByFriend, setUnreadByFriend] = useState<Record<string, number>>({});
  const [popup, setPopup] = useState<MessagePopup | null>(null);

  const friendsRef = useRef<Map<string, FriendSummary>>(new Map());
  const readMapRef = useRef<Record<string, number>>({});
  const activeFriendRef = useRef<string | null>(activeChatFriendId);
  activeFriendRef.current = activeChatFriendId;
  const popupTimerRef = useRef<number | null>(null);

  const dismissPopup = useCallback(() => {
    if (popupTimerRef.current !== null) {
      window.clearTimeout(popupTimerRef.current);
      popupTimerRef.current = null;
    }
    setPopup(null);
  }, []);

  const markRead = useCallback(
    (friendId: string) => {
      if (!me || !friendId) return;
      const nextMap = { ...readMapRef.current, [friendId]: Date.now() };
      readMapRef.current = nextMap;
      saveReadMap(me, nextMap);

      setUnreadByFriend((prev) => {
        if (!prev[friendId]) return prev;
        const next = { ...prev };
        delete next[friendId];
        return next;
      });
      setPopup((prev) => (prev?.friendId === friendId ? null : prev));
    },
    [me]
  );

  // If the user is actively viewing a chat, keep it marked read.
  useEffect(() => {
    if (activeChatFriendId) markRead(activeChatFriendId);
  }, [activeChatFriendId, markRead]);

  // Initial sync: detect messages sent while the launcher was closed.
  useEffect(() => {
    if (!me) {
      setUnreadByFriend({});
      setPopup(null);
      friendsRef.current = new Map();
      readMapRef.current = {};
      return;
    }

    let cancelled = false;
    readMapRef.current = loadReadMap(me);

    void Promise.all([loadFriends(me), loadConversations(me)])
      .then(([friends, messages]) => {
        if (cancelled) return;
        const map = new Map<string, FriendSummary>();
        for (const friend of friends) map.set(friend.id, friend);
        friendsRef.current = map;

        const counts: Record<string, number> = {};
        for (const msg of messages) {
          if (msg.sender_id === me || msg.recipient_id !== me) continue;
          if (msg.sender_id === activeFriendRef.current) continue;
          const seenAt = readMapRef.current[msg.sender_id] ?? 0;
          const msgAt = new Date(msg.created_at).getTime();
          if (Number.isFinite(msgAt) && msgAt > seenAt) {
            counts[msg.sender_id] = (counts[msg.sender_id] ?? 0) + 1;
          }
        }
        setUnreadByFriend(counts);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [me]);

  // Realtime listener for incoming messages while the app is open.
  useEffect(() => {
    const client = supabase;
    if (!client || !me) return;

    const channel = client
      .channel(`kestrel-unread-${me}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "kestrel_messages" },
        (payload) => {
          const row = payload.new as KestrelMessageRow;
          if (row.recipient_id !== me || row.sender_id === me) return;

          if (activeFriendRef.current === row.sender_id) {
            markRead(row.sender_id);
            return;
          }

          setUnreadByFriend((prev) => {
            const nextCount = (prev[row.sender_id] ?? 0) + 1;
            const friend = friendsRef.current.get(row.sender_id);

            const showPopup = (profile?: FriendSummary | null) => {
              if (popupTimerRef.current !== null) {
                window.clearTimeout(popupTimerRef.current);
              }
              setPopup({
                friendId: row.sender_id,
                name: profile?.display_name ?? "Friend",
                avatar: profile?.profile_logo ?? null,
                accent: profile?.accent ?? "#e11d2e",
                count: nextCount,
              });
              popupTimerRef.current = window.setTimeout(() => {
                popupTimerRef.current = null;
                setPopup(null);
              }, POPUP_TTL_MS);
            };

            if (friend) {
              showPopup(friend);
            } else {
              void loadFriends(me)
                .then((list) => {
                  const map = new Map<string, FriendSummary>();
                  for (const item of list) map.set(item.id, item);
                  friendsRef.current = map;
                  showPopup(map.get(row.sender_id) ?? null);
                })
                .catch(() => showPopup(null));
            }

            return { ...prev, [row.sender_id]: nextCount };
          });
        }
      )
      .subscribe();

    return () => {
      if (popupTimerRef.current !== null) {
        window.clearTimeout(popupTimerRef.current);
        popupTimerRef.current = null;
      }
      void client.removeChannel(channel);
    };
  }, [me, markRead]);

  const totalUnread = useMemo(
    () => Object.values(unreadByFriend).reduce((sum, n) => sum + n, 0),
    [unreadByFriend]
  );

  return { unreadByFriend, totalUnread, markRead, popup, dismissPopup };
}
