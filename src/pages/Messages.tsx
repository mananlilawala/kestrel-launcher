import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSocial } from "../SocialProvider";
import {
  CHAT_RETENTION_HOURS,
  loadConversations,
  loadFriends,
  loadMessages,
  purgeOldMessages,
  sendMessage,
  supabase,
  type FriendSummary,
  type KestrelMessageRow,
} from "../social";
import Avatar from "../components/Avatar";
import { formatDate } from "../format";

interface MessagesProps {
  notify: (message: string) => void;
  initialFriendId?: string;
  unreadByFriend?: Record<string, number>;
  onActiveFriendChange?: (friendId: string | null) => void;
}

function timeLabel(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return formatDate(Math.floor(date.getTime() / 1000));
}

interface Conversation {
  friend: FriendSummary;
  last: KestrelMessageRow | null;
}

export default function Messages({
  notify,
  initialFriendId,
  unreadByFriend,
  onActiveFriendChange,
}: MessagesProps) {
  const { session } = useSocial();
  const me = session?.user.id ?? null;

  const [friends, setFriends] = useState<FriendSummary[]>([]);
  const [all, setAll] = useState<KestrelMessageRow[]>([]);
  const [thread, setThread] = useState<KestrelMessageRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialFriendId ?? null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (initialFriendId) setSelectedId(initialFriendId);
  }, [initialFriendId]);

  useEffect(() => {
    onActiveFriendChange?.(selectedId);
    return () => onActiveFriendChange?.(null);
  }, [selectedId, onActiveFriendChange]);

  const threadRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const fail = useCallback(
    (error: unknown) => notify(error instanceof Error ? error.message : String(error)),
    [notify]
  );

  useEffect(() => {
    if (!me) return;
    let active = true;
    void Promise.all([loadFriends(me), loadConversations(me)])
      .then(([rows, messages]) => {
        if (!active) return;
        setFriends(rows);
        setAll(messages);
      })
      .catch(fail)
      .finally(() => {
        if (active) setLoaded(true);
      });
    void purgeOldMessages();
    return () => {
      active = false;
    };
  }, [me, fail]);

  // Live delivery: rows arrive only for conversations this account can read.
  useEffect(() => {
    const client = supabase;
    if (!client || !me) return;

    const channel = client
      .channel(`kestrel-messages-${me}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "kestrel_messages" },
        (payload) => {
          const row = payload.new as KestrelMessageRow;
          setAll((prev) => (prev.some((item) => item.id === row.id) ? prev : [row, ...prev]));

          const openWith = selectedRef.current;
          if (openWith && (row.sender_id === openWith || row.recipient_id === openWith)) {
            setThread((prev) =>
              prev.some((item) => item.id === row.id) ? prev : [...prev, row]
            );
          } else if (row.sender_id !== me) {
            setUnread((prev) => ({
              ...prev,
              [row.sender_id]: (prev[row.sender_id] ?? 0) + 1,
            }));
          }
        }
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [me]);

  useEffect(() => {
    if (!me || !selectedId) {
      setThread([]);
      return;
    }
    setDraft("");
    setUnread((prev) => {
      if (!prev[selectedId]) return prev;
      const next = { ...prev };
      delete next[selectedId];
      return next;
    });

    let active = true;
    void loadMessages(me, selectedId)
      .then((rows) => {
        if (active) setThread(rows);
      })
      .catch(fail);
    return () => {
      active = false;
    };
  }, [me, selectedId, fail]);

  useEffect(() => {
    const threadEl = threadRef.current;
    if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;
  }, [thread, selectedId]);

  const conversations = useMemo<Conversation[]>(() => {
    const lastByFriend = new Map<string, KestrelMessageRow>();
    for (const message of all) {
      const other = message.sender_id === me ? message.recipient_id : message.sender_id;
      const current = lastByFriend.get(other);
      if (!current || new Date(message.created_at) > new Date(current.created_at)) {
        lastByFriend.set(other, message);
      }
    }

    return friends
      .map((friend) => ({ friend, last: lastByFriend.get(friend.id) ?? null }))
      .sort((a, b) => {
        const ta = a.last ? new Date(a.last.created_at).getTime() : 0;
        const tb = b.last ? new Date(b.last.created_at).getTime() : 0;
        return tb - ta || a.friend.display_name.localeCompare(b.friend.display_name);
      });
  }, [all, friends, me]);

  const selected = conversations.find((entry) => entry.friend.id === selectedId) ?? null;

  async function sendChat() {
    const body = draft.trim();
    if (!me || !selectedId || !body || sending) return;
    setSending(true);
    try {
      const row = await sendMessage(me, selectedId, body);
      setAll((prev) => (prev.some((item) => item.id === row.id) ? prev : [row, ...prev]));
      setThread((prev) =>
        prev.some((item) => item.id === row.id) ? prev : [...prev, row]
      );
      setDraft("");
    } catch (error) {
      fail(error);
    } finally {
      setSending(false);
    }
  }

  if (!me) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>Messages</h1>
            <p className="subtle">Sign in to chat with your friends.</p>
          </div>
        </header>
      </div>
    );
  }

  return (
    <div className="page messages-page">
      <header className="page-head">
        <div>
          <h1>Messages</h1>
          <p className="subtle">
            Friends-only chat · messages clear after {CHAT_RETENTION_HOURS} hours
          </p>
        </div>
      </header>

      <div className="chat-shell">
        <aside className="chat-list">
          {!loaded ? (
            <p className="subtle tiny chat-list-empty">Loading chats…</p>
          ) : conversations.length === 0 ? (
            <div className="chat-list-empty">
              <h2>No friends yet</h2>
              <p className="subtle tiny">
                Add a friend from the Friends page and they show up here.
              </p>
            </div>
          ) : (
            conversations.map(({ friend, last }) => {
              const mine = last?.sender_id === me;
              const count = unread[friend.id] ?? unreadByFriend?.[friend.id] ?? 0;
              return (
                <button
                  key={friend.id}
                  type="button"
                  className={`chat-item ${selectedId === friend.id ? "active" : ""}`}
                  onClick={() => setSelectedId(friend.id)}
                >
                  <Avatar
                    name={friend.display_name}
                    src={friend.profile_logo}
                    accent={friend.accent}
                  />
                  <span className="chat-item-text">
                    <span className="chat-item-top">
                      <span className="chat-item-name">{friend.display_name}</span>
                      {last && (
                        <span className="chat-item-time">{timeLabel(last.created_at)}</span>
                      )}
                    </span>
                    <span className="chat-item-preview">
                      {last ? `${mine ? "You: " : ""}${last.body}` : "Say hi 👋"}
                    </span>
                  </span>
                  {count > 0 && <span className="chat-item-badge">{count}</span>}
                </button>
              );
            })
          )}
        </aside>

        <section className="chat-pane">
          {!selected ? (
            <div className="chat-placeholder">
              <h2>Pick a chat</h2>
              <p className="subtle">Choose a friend on the left to open the conversation.</p>
            </div>
          ) : (
            <>
              <header className="chat-pane-head">
                <Avatar
                  name={selected.friend.display_name}
                  src={selected.friend.profile_logo}
                  accent={selected.friend.accent}
                />
                <div className="chat-pane-meta">
                  <span className="chat-pane-name">{selected.friend.display_name}</span>
                  <span className="subtle tiny">
                    Messages here clear after {CHAT_RETENTION_HOURS}h
                  </span>
                </div>
              </header>

              <div className="chat-thread" ref={threadRef}>
                {thread.length === 0 ? (
                  <p className="subtle tiny chat-thread-empty">
                    No messages yet — say hi.
                  </p>
                ) : (
                  thread.map((message) => {
                    const mine = message.sender_id === me;
                    return (
                      <div
                        key={message.id}
                        className={`chat-line ${mine ? "chat-line--mine" : ""}`}
                      >
                        <div
                          className={`chat-bubble ${
                            mine ? "chat-bubble--mine" : "chat-bubble--theirs"
                          }`}
                        >
                          {message.body}
                        </div>
                        <span className="chat-time">{timeLabel(message.created_at)}</span>
                      </div>
                    );
                  })
                )}
              </div>

              <form
                className="chat-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  void sendChat();
                }}
              >
                <input
                  className="friends-code-input chat-composer-input"
                  value={draft}
                  maxLength={2000}
                  placeholder={`Message ${selected.friend.display_name}…`}
                  aria-label="Message"
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button
                  type="submit"
                  className="btn primary small"
                  disabled={sending || !draft.trim()}
                >
                  {sending ? "…" : "Send"}
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
