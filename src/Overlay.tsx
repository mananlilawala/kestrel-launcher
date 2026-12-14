import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";

interface OverlayData {
  gameId: number | null;
  gameTitle: string | null;
  startedAt: number | null;
  unlockedCount: number;
  totalCount: number;
}

function formatElapsed(startedAt: number): string {
  const secs = Math.max(0, Math.floor(Date.now() / 1000) - startedAt);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export default function OverlayView() {
  const [data, setData] = useState<OverlayData | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [, setTick] = useState(0);

  document.documentElement.classList.add("toast-window");

  const refresh = useCallback(async () => {
    try {
      setData(await api.overlayState());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => setTick((n) => n + 1), 1000);
    const poll = window.setInterval(() => void refresh(), 5000);
    const unlisten = listen("overlay-toggled", () => {
      void refresh();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void api.toggleOverlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(poll);
      window.removeEventListener("keydown", onKey);
      void unlisten.then((fn) => fn());
    };
  }, [refresh]);

  async function takeScreenshot() {
    try {
      const saved = await api.captureScreenshot();
      const name = saved.split(/[\\/]/).pop() ?? "screenshot.png";
      setStatus(`Saved ${name}`);
      window.setTimeout(() => setStatus(null), 3000);
    } catch (err) {
      setStatus(String(err));
    }
  }

  async function testToast() {
    try {
      await api.testAchievementNotification();
      setStatus("Sent test notification");
      window.setTimeout(() => setStatus(null), 2500);
    } catch (err) {
      setStatus(String(err));
    }
  }

  const pct =
    data && data.totalCount > 0
      ? Math.round((data.unlockedCount / data.totalCount) * 100)
      : 0;

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        padding: 16,
        boxSizing: "border-box",
        background: "rgba(13, 13, 17, 0.94)",
        border: "1px solid rgba(255, 255, 255, 0.14)",
        borderRadius: 14,
        color: "#f4f4f6",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        fontFamily: "Inter, system-ui, sans-serif",
        boxShadow: "0 18px 48px rgba(0, 0, 0, 0.65)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: "#e11d2e",
              display: "inline-block",
            }}
          />
          <strong style={{ fontSize: 12, letterSpacing: 0.8 }}>KESTREL OVERLAY</strong>
          <span
            style={{
              fontSize: 10,
              padding: "2px 6px",
              borderRadius: 6,
              background: "rgba(255,255,255,0.08)",
              color: "#a1a1aa",
            }}
          >
            Alt + K
          </span>
        </div>
        <button
          type="button"
          onClick={() => void api.toggleOverlay()}
          style={{
            background: "transparent",
            border: "none",
            color: "#a1a1aa",
            cursor: "pointer",
            fontSize: 14,
          }}
          aria-label="Close overlay"
        >
          ✕
        </button>
      </div>

      <div style={{ margin: "10px 0" }}>
        {data?.gameTitle ? (
          <>
            <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>
              {data.gameTitle}
            </div>
            <div style={{ fontSize: 12, color: "#2fbf8f", marginBottom: 10 }}>
              Playing · {data.startedAt ? formatElapsed(data.startedAt) : "0:00"}
            </div>
            {data.totalCount > 0 && (
              <div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11,
                    color: "#a1a1aa",
                    marginBottom: 4,
                  }}
                >
                  <span>Achievements</span>
                  <span>
                    {data.unlockedCount} / {data.totalCount} ({pct}%)
                  </span>
                </div>
                <div
                  style={{
                    height: 6,
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.08)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${pct}%`,
                      height: "100%",
                      background: "#e11d2e",
                    }}
                  />
                </div>
              </div>
            )}
          </>
        ) : (
          <div style={{ color: "#a1a1aa", fontSize: 13 }}>
            No game is currently running. Launch a game from Kestrel to see live stats.
          </div>
        )}
      </div>

      <div>
        {status && (
          <div style={{ fontSize: 11, color: "#2fbf8f", marginBottom: 8 }}>{status}</div>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className="ak-btn primary sm"
            style={{ flex: 1 }}
            onClick={() => void takeScreenshot()}
          >
            Screenshot
          </button>
          <button
            type="button"
            className="ak-btn sm"
            style={{ flex: 1 }}
            onClick={() => void testToast()}
          >
            Test Notification
          </button>
        </div>
      </div>
    </div>
  );
}
