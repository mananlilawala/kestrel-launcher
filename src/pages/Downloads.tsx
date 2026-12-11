import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type { DownloadItem, DownloadSource } from "../types";
import { CatalogueImage } from "../components/CatalogueImage";

interface DownloadsProps {
  notify: (message: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx >= 2 ? 2 : 0)} ${units[idx]}`;
}

function formatEta(downloaded: number, total: number, speedBps: number): string {
  if (speedBps <= 0 || total <= downloaded) return "";
  const secs = Math.ceil((total - downloaded) / speedBps);
  if (secs < 60) return `${secs}s left`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s left`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m left`;
}

export default function Downloads({ notify }: DownloadsProps) {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [sources, setSources] = useState<DownloadSource[]>([]);
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [addingSource, setAddingSource] = useState(false);
  const [syncingSources, setSyncingSources] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [speedHistory, setSpeedHistory] = useState<number[]>(() => Array(20).fill(0));

  const load = useCallback(async () => {
    try {
      const [dlList, srcList] = await Promise.all([
        api.listDownloads(),
        api.listDownloadSources(),
      ]);
      setItems(dlList);
      setSources(srcList);
    } catch (error) {
      notify(String(error));
    } finally {
      setLoaded(true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
    const unlistenDownloads = listen("downloads-updated", () => {
      void api.listDownloads().then(setItems).catch(() => undefined);
    });
    const unlistenSources = listen("sources-updated", () => {
      void api.listDownloadSources().then((list) => {
        setSources(list);
        notify("Download source verified and imported!");
      }).catch(() => undefined);
    });
    return () => {
      unlistenDownloads.then((fn) => fn()).catch(() => undefined);
      unlistenSources.then((fn) => fn()).catch(() => undefined);
    };
  }, [load, notify]);

  const active = useMemo(
    () => items.filter((d) => d.status === "active" || d.status === "paused"),
    [items]
  );
  const completed = useMemo(
    () => items.filter((d) => d.status === "completed"),
    [items]
  );
  const failed = useMemo(
    () => items.filter((d) => d.status === "error"),
    [items]
  );

  const totalSpeedBps = useMemo(
    () =>
      active
        .filter((d) => d.status === "active")
        .reduce((sum, d) => sum + (d.speedBps ?? 0), 0),
    [active]
  );

  const queueBytes = useMemo(() => {
    const done = items.reduce((s, d) => s + (d.downloadedBytes ?? 0), 0);
    const knownTotal = items.reduce(
      (s, d) => (d.totalBytes > 0 && d.totalBytes >= d.downloadedBytes ? s + d.totalBytes : s),
      0
    );
    const hasUnknown = items.some((d) => d.status === "active" && (!d.totalBytes || d.totalBytes < d.downloadedBytes));
    const remaining = knownTotal > 0 ? Math.max(0, knownTotal - done) : 0;
    return { done, knownTotal, remaining, hasUnknown };
  }, [items]);

  useEffect(() => {
    setSpeedHistory((prev) => [...prev.slice(1), totalSpeedBps]);
  }, [totalSpeedBps]);

  async function addSource() {
    const url = sourceUrlInput.trim();
    if (!url) return;
    setAddingSource(true);
    try {
      const added = await api.addDownloadSource(url);
      setSourceUrlInput("");
      setSources(await api.listDownloadSources());
      notify(`Added “${added.name}” (${added.downloadCount} titles)`);
    } catch (error) {
      const msg = String(error);
      if (msg.includes("VERIFICATION_OPENED")) {
        setSourceUrlInput("");
        notify("Complete the check in the opened window — it will auto-import and close.");
      } else {
        notify(msg);
      }
    } finally {
      setAddingSource(false);
    }
  }

  async function importSourceJson() {
    try {
      const picked = await open({
        multiple: false,
        title: "Import Hydra download source (.json)",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof picked !== "string") return;
      const added = await api.importDownloadSourceFile(picked);
      setSources(await api.listDownloadSources());
      notify(`Imported “${added.name}” (${added.downloadCount} titles)`);
    } catch (error) {
      notify(String(error));
    }
  }

  async function syncSources() {
    setSyncingSources(true);
    try {
      const updated = await api.syncDownloadSources();
      setSources(updated.sources);
      if (updated.failed.length > 0) {
        notify(`Synced ${updated.sources.length} source(s) · ${updated.failed.length} failed`);
      } else {
        notify("Download sources synced");
      }
    } catch (error) {
      notify(String(error));
    } finally {
      setSyncingSources(false);
    }
  }

  async function removeSource(id: number) {
    try {
      await api.removeDownloadSource(id);
      setSources(await api.listDownloadSources());
      notify("Download source removed");
    } catch (error) {
      notify(String(error));
    }
  }

  async function pause(id: number) {
    try {
      await api.pauseDownload(id);
      await load();
    } catch (error) {
      notify(String(error));
    }
  }

  async function resume(id: number) {
    try {
      await api.resumeDownload(id);
      await load();
    } catch (error) {
      notify(String(error));
    }
  }

  async function cancel(id: number) {
    try {
      await api.cancelDownload(id);
      await load();
      notify("Download removed");
    } catch (error) {
      notify(String(error));
    }
  }

  async function openFolder(path: string) {
    try {
      await api.openDownloadFolder(path);
    } catch (error) {
      notify(String(error));
    }
  }

  const maxSpark = Math.max(1, ...speedHistory);
  const sparkPoints = speedHistory
    .map((val, idx) => {
      const x = (idx / Math.max(1, speedHistory.length - 1)) * 280;
      const y = 48 - (val / maxSpark) * 40;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="page">
      <header className="ak-lib-head">
        <div>
          <div className="ak-lib-title-row">
            <h1>Downloads</h1>
            <span className="ak-pill">{active.length} active</span>
            <span className="ak-pill">{sources.length} sources</span>
          </div>
        </div>
        {totalSpeedBps > 0 && (
          <span className="ak-pill ak-pill--red">
            ↓ {formatBytes(totalSpeedBps)}/s
          </span>
        )}
      </header>

      <div className="ak-dl-layout">
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {!loaded ? (
            <div className="ak-panel">
              <p className="subtle">Loading downloads…</p>
            </div>
          ) : items.length === 0 ? (
            <div className="ak-panel" style={{ textAlign: "center", padding: "42px 24px" }}>
              <h2 style={{ margin: "0 0 6px" }}>No downloads in queue</h2>
              <p className="subtle" style={{ margin: 0 }}>
                Open any game in Browse or Library and click <strong>Download options</strong>{" "}
                to start a transfer.
              </p>
            </div>
          ) : (
            <>
              {active.length > 0 && (
                <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="ak-section-head" style={{ marginBottom: 4 }}>
                    <h2>In Progress ({active.length})</h2>
                  </div>
                  {active.map((item) => {
                    const hasTotal =
                      item.totalBytes > 0 && item.totalBytes >= item.downloadedBytes;
                    const pct = hasTotal
                      ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100))
                      : -1;
                    const eta = hasTotal
                      ? formatEta(item.downloadedBytes, item.totalBytes, item.speedBps)
                      : "";

                    return (
                      <div key={item.id} className="ak-dl-card">
                        <div className="ak-dl-card-top">
                          <div className="ak-dl-thumb">
                            <CatalogueImage
                              title={item.title}
                              appid={item.appid}
                              sources={[item.coverUrl]}
                            />
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 700, fontSize: 14 }}>{item.title}</span>
                              <span className="ak-pill">{item.sourceName}</span>
                              <span className={`ak-pill ${item.status === "paused" ? "" : "ak-pill--red"}`}>
                                {item.status === "paused" ? "Paused" : "Downloading"}
                              </span>
                            </div>
                            <div className="subtle tiny" style={{ marginTop: 4 }}>
                              {formatBytes(item.downloadedBytes)}
                              {hasTotal
                                ? ` / ${formatBytes(item.totalBytes)} (${pct}%)`
                                : " downloaded"}
                              {" · "}
                              {item.status === "paused"
                                ? "Paused"
                                : item.speedBps > 0
                                  ? `${formatBytes(item.speedBps)}/s${eta ? ` · ${eta}` : ""}`
                                  : "Starting…"}
                            </div>
                          </div>
                          <div style={{ display: "flex", gap: 6 }}>
                            {item.saveDir && (
                              <button
                                type="button"
                                className="ak-btn ghost sm"
                                onClick={() => void openFolder(item.saveDir)}
                              >
                                Folder
                              </button>
                            )}
                            {item.status === "active" ? (
                              <button
                                type="button"
                                className="ak-btn sm"
                                onClick={() => void pause(item.id)}
                              >
                                Pause
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="ak-btn primary sm"
                                onClick={() => void resume(item.id)}
                              >
                                Resume
                              </button>
                            )}
                            <button
                              type="button"
                              className="ak-btn ghost sm"
                              onClick={() => void cancel(item.id)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>

                        <div className={`progress${pct < 0 ? " indeterminate" : ""}`}>
                          <div
                            className="progress-fill"
                            style={pct >= 0 ? { width: `${pct}%` } : undefined}
                          />
                        </div>
                      </div>
                    );
                  })}
                </section>
              )}

              {failed.length > 0 && (
                <section className="ak-panel">
                  <div className="ak-panel-head">
                    <h2 className="ak-panel-title">Didn&apos;t finish ({failed.length})</h2>
                  </div>
                  <div className="dl-list">
                    {failed.map((item) => (
                      <div key={item.id} className="dl-row">
                        <div className="dl-thumb">
                          <CatalogueImage
                            title={item.title}
                            appid={item.appid}
                            sources={[item.coverUrl]}
                          />
                        </div>
                        <div className="dl-body">
                          <div className="dl-head">
                            <span className="dl-title">{item.title}</span>
                            <span className="dl-source">{item.sourceName}</span>
                          </div>
                          <p className="subtle tiny">{item.errorMsg ?? "Download failed"}</p>
                        </div>
                        <div className="dl-actions">
                          <button
                            type="button"
                            className="ak-btn primary sm"
                            onClick={() => void resume(item.id)}
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            className="ak-btn ghost sm"
                            onClick={() => void cancel(item.id)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {completed.length > 0 && (
                <section className="ak-panel">
                  <div className="ak-panel-head">
                    <h2 className="ak-panel-title">Completed ({completed.length})</h2>
                    <span className="ak-pill ak-pill--ok">✓ Verified</span>
                  </div>
                  <div className="dl-list">
                    {completed.map((item) => (
                      <div key={item.id} className="dl-row">
                        <div className="dl-thumb">
                          <CatalogueImage
                            title={item.title}
                            appid={item.appid}
                            sources={[item.coverUrl]}
                          />
                        </div>
                        <div className="dl-body">
                          <div className="dl-head">
                            <span className="dl-title">{item.title}</span>
                            <span className="dl-source">{item.sourceName}</span>
                          </div>
                          <span className="subtle tiny">
                            {formatBytes(item.downloadedBytes)} · Saved to {item.saveDir}
                          </span>
                        </div>
                        <div className="dl-actions">
                          <button
                            type="button"
                            className="ak-btn sm"
                            onClick={() => void openFolder(item.saveDir)}
                          >
                            Open folder
                          </button>
                          <button
                            type="button"
                            className="ak-btn ghost sm"
                            onClick={() => void cancel(item.id)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        <aside style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="ak-panel">
            <div className="ak-panel-head">
              <h2 className="ak-panel-title">Throughput</h2>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, color: "#fff" }}>
                {formatBytes(totalSpeedBps)}/s
              </span>
            </div>
            <svg viewBox="0 0 280 54" className="ak-sparkline" aria-hidden="true">
              <polyline
                fill="none"
                stroke="#e11d2e"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={sparkPoints}
              />
            </svg>
            <p className="subtle tiny" style={{ margin: "6px 0 0" }}>
              8-connection parallel range downloader
            </p>
          </div>

          <div className="ak-panel">
            <div className="ak-panel-head">
              <h2 className="ak-panel-title">Queue Storage</h2>
              <span className="subtle tiny">
                {queueBytes.knownTotal > 0
                  ? `${formatBytes(queueBytes.done)} / ${formatBytes(queueBytes.knownTotal)}`
                  : formatBytes(queueBytes.done)}
              </span>
            </div>
            <div className="ak-storage-bar">
              <div
                className="ak-storage-used"
                style={{
                  width: `${
                    queueBytes.knownTotal > 0
                      ? Math.min(100, (queueBytes.done / queueBytes.knownTotal) * 100)
                      : queueBytes.done > 0
                        ? 100
                        : 0
                  }%`,
                }}
              />
              {queueBytes.knownTotal > 0 && (
                <div
                  className="ak-storage-queued"
                  style={{
                    width: `${Math.min(100, (queueBytes.remaining / queueBytes.knownTotal) * 100)}%`,
                  }}
                />
              )}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--muted)" }}>
              <span>Downloaded: {formatBytes(queueBytes.done)}</span>
              <span>
                {queueBytes.knownTotal > 0
                  ? `Remaining: ${formatBytes(queueBytes.remaining)}`
                  : queueBytes.hasUnknown
                    ? "Total size not reported by host"
                    : "Complete"}
              </span>
            </div>
          </div>

          <div className="ak-panel">
            <div className="ak-panel-head">
              <h2 className="ak-panel-title">Sources ({sources.length})</h2>
              {sources.length > 0 && (
                <button
                  type="button"
                  className="ak-btn ghost sm"
                  onClick={() => void syncSources()}
                  disabled={syncingSources}
                >
                  {syncingSources ? "Syncing…" : "Sync"}
                </button>
              )}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <input
                id="dl-page-source-url"
                value={sourceUrlInput}
                onChange={(event) => setSourceUrlInput(event.target.value)}
                placeholder="https://example.com/source.json"
                spellCheck={false}
                style={{
                  width: "100%",
                  height: 34,
                  padding: "0 10px",
                  borderRadius: 7,
                  background: "var(--bg)",
                  border: "1px solid var(--line)",
                  color: "var(--text)",
                  fontSize: 12,
                }}
              />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="ak-btn primary sm"
                  style={{ flex: 1 }}
                  onClick={() => void addSource()}
                  disabled={addingSource || !sourceUrlInput.trim()}
                >
                  {addingSource ? "Adding…" : "Add source"}
                </button>
                <button
                  type="button"
                  className="ak-btn sm"
                  onClick={() => void importSourceJson()}
                >
                  Import .json
                </button>
              </div>
            </div>

            {sources.length === 0 ? (
              <p className="subtle tiny" style={{ marginTop: 12 }}>
                No download sources added yet.
              </p>
            ) : (
              <div className="sources-list" style={{ marginTop: 12 }}>
                {sources.map((src) => (
                  <div key={src.id} className="source-item">
                    <div className="source-item-info">
                      <div className="source-item-head">
                        <span className="source-item-name">{src.name}</span>
                        <span className="ak-pill">{src.downloadCount}</span>
                      </div>
                      <span className="subtle tiny source-item-url">{src.url}</span>
                    </div>
                    <button
                      type="button"
                      className="ak-btn ghost sm"
                      onClick={() => void removeSource(src.id)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
