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

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Downloads</h1>
          <p className="subtle">
            8-connection parallel range downloader · Manage sources and transfers.
          </p>
        </div>
        <span className="pill">
          {sources.length} source{sources.length === 1 ? "" : "s"} · {active.length} active
        </span>
      </header>

      <section className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-head">
          <div>
            <h2>Added sources ({sources.length})</h2>
            <p className="subtle">
              Your Hydra-compatible JSON sources. Open any game page to pick a release.
            </p>
          </div>
          {sources.length > 0 && (
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void syncSources()}
              disabled={syncingSources}
            >
              {syncingSources ? "Syncing…" : "Sync all"}
            </button>
          )}
        </div>

        <div className="appid-row">
          <label htmlFor="dl-page-source-url">Add source JSON</label>
          <input
            id="dl-page-source-url"
            value={sourceUrlInput}
            onChange={(event) => setSourceUrlInput(event.target.value)}
            placeholder="https://example.com/source.json"
            spellCheck={false}
          />
          <button
            type="button"
            className="btn primary small"
            onClick={() => void addSource()}
            disabled={addingSource || !sourceUrlInput.trim()}
          >
            {addingSource ? "Adding…" : "Add source"}
          </button>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void importSourceJson()}
          >
            Import .json…
          </button>
        </div>

        {sources.length === 0 ? (
          <p className="subtle tiny" style={{ marginTop: 10 }}>
            No download sources added yet.
          </p>
        ) : (
          <div className="sources-list">
            {sources.map((src) => (
              <div key={src.id} className="source-item">
                <div className="source-item-info">
                  <div className="source-item-head">
                    <span className="source-item-name">{src.name}</span>
                    <span className="pill">{src.downloadCount} titles</span>
                  </div>
                  <span className="subtle tiny source-item-url">{src.url}</span>
                </div>
                <button
                  type="button"
                  className="btn ghost small danger"
                  onClick={() => void removeSource(src.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {!loaded ? (
        <p className="subtle">Loading downloads…</p>
      ) : items.length === 0 ? (
        <div className="empty">
          <h2>No downloads yet</h2>
          <p className="subtle">
            Open any game in Discover or Library and click <strong>Download options</strong>{" "}
            to start a transfer.
          </p>
        </div>
      ) : (
        <div className="downloads-groups">
          {active.length > 0 && (
            <section className="panel">
              <h2 className="panel-title">In Progress ({active.length})</h2>
              <div className="dl-list">
                {active.map((item) => {
                  // A total smaller than the bytes on disk is not a real size.
                  const pct =
                    item.totalBytes > 0 && item.totalBytes >= item.downloadedBytes
                      ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100))
                      : -1;
                  const eta = formatEta(item.downloadedBytes, item.totalBytes, item.speedBps);

                  return (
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
                        <div
                          className={`progress${pct < 0 ? " indeterminate" : ""}`}
                          style={{ margin: "6px 0" }}
                        >
                          <div
                            className="progress-fill"
                            style={pct >= 0 ? { width: `${pct}%` } : undefined}
                          />
                        </div>
                        <div className="dl-meta">
                          <span>
                            {formatBytes(item.downloadedBytes)}
                            {item.totalBytes > 0
                              ? ` / ${formatBytes(item.totalBytes)} (${pct}%)`
                              : " downloaded"}
                          </span>
                          <span>
                            {item.status === "paused"
                              ? "Paused"
                              : item.speedBps > 0
                                ? `${formatBytes(item.speedBps)}/s${eta ? ` · ${eta}` : ""}`
                                : "Starting…"}
                          </span>
                        </div>
                      </div>
                      <div className="dl-actions">
                        {item.status === "active" ? (
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => void pause(item.id)}
                          >
                            Pause
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn primary small"
                            onClick={() => void resume(item.id)}
                          >
                            Resume
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn ghost small danger"
                          onClick={() => void cancel(item.id)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {failed.length > 0 && (
            <section className="panel">
              <h2 className="panel-title">Failed ({failed.length})</h2>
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
                        className="btn primary small"
                        onClick={() => void resume(item.id)}
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        className="btn ghost small danger"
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
            <section className="panel">
              <h2 className="panel-title">Completed ({completed.length})</h2>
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
                        className="btn ghost small"
                        onClick={() => void openFolder(item.saveDir)}
                      >
                        Open folder
                      </button>
                      <button
                        type="button"
                        className="btn ghost small danger"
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
        </div>
      )}
    </div>
  );
}
