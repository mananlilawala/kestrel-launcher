import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type { DownloadOption } from "../types";

interface DownloadOptionsModalProps {
  visible: boolean;
  appid: number | null;
  title: string;
  coverUrl: string | null;
  onClose: () => void;
  onStarted?: () => void;
  notify: (message: string) => void;
}

interface StartParams {
  appid: number | null;
  title: string;
  coverUrl: string | null;
  sourceName: string;
  url: string;
  saveDir?: string;
  saveName?: string;
}

interface ResolvedLink {
  url: string;
  name: string | null;
}

export function DownloadOptionsModal({
  visible,
  appid,
  title,
  coverUrl,
  onClose,
  onStarted,
  notify,
}: DownloadOptionsModalProps) {
  const [options, setOptions] = useState<DownloadOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saveDir, setSaveDir] = useState("");
  const [startingUri, setStartingUri] = useState<string | null>(null);
  const pendingRef = useRef<StartParams | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [opts, dir] = await Promise.all([
        api.matchDownloadOptions(title),
        api.defaultDownloadDir(),
      ]);
      setOptions(opts);
      setSaveDir(dir);
    } catch (error) {
      notify(String(error));
    } finally {
      setLoading(false);
    }
  }, [title, notify]);

  const startWithUrl = useCallback(
    async (params: StartParams) => {
      setStartingUri(params.url);
      try {
        const id = await api.startDownload(params);
        pendingRef.current = null;
        onClose();
        if (id === 0) {
          notify("Opened magnet link in your torrent client");
        } else {
          notify(`Started downloading “${params.title}”`);
          onStarted?.();
        }
      } catch (error) {
        const msg = String(error);
        if (msg.includes("NEEDS_BROWSER")) {
          pendingRef.current = params;
          notify(
            "A window opened to pass this site's check. The file goes straight to your chosen folder and the progress shows on the Downloads page."
          );
        } else {
          notify(msg);
        }
      } finally {
        setStartingUri(null);
      }
    },
    [notify, onClose, onStarted]
  );

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  // The resolver window sends either "download-link" (direct URL) or
  // "downloads-updated" (when Tauri intercepts the browser download directly).
  useEffect(() => {
    const unlistenLink = listen<ResolvedLink>("download-link", (event) => {
      const pending = pendingRef.current;
      if (!pending) return;
      pendingRef.current = null;
      const link = typeof event.payload === "string" ? { url: event.payload, name: null } : event.payload;
      void startWithUrl({
        ...pending,
        url: link.url,
        saveName: link.name ?? pending.saveName,
      });
    });

    const unlistenUpdated = listen("downloads-updated", () => {
      if (!pendingRef.current) return;
      const titleStarted = pendingRef.current.title;
      pendingRef.current = null;
      onClose();
      notify(`Started downloading “${titleStarted}”`);
      onStarted?.();
    });

    return () => {
      unlistenLink.then((fn) => fn()).catch(() => undefined);
      unlistenUpdated.then((fn) => fn()).catch(() => undefined);
    };
  }, [startWithUrl, onClose, onStarted, notify]);

  if (!visible) return null;

  async function pickFolder() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Select download folder",
      });
      if (typeof picked === "string") {
        setSaveDir(picked);
      }
    } catch (error) {
      notify(String(error));
    }
  }

  function start(opt: DownloadOption, uri: string) {
    void startWithUrl({
      appid,
      title,
      coverUrl,
      sourceName: opt.sourceName,
      url: uri,
      saveDir,
    });
  }

  return createPortal(
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal dl-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Download options</h2>
            <p className="subtle">{title}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="dl-folder-row">
          <span className="subtle tiny">Save to</span>
          <code className="dl-folder-path" title={saveDir}>
            {saveDir || "Default folder"}
          </code>
          <button type="button" className="btn ghost small" onClick={() => void pickFolder()}>
            Change…
          </button>
        </div>

        {loading ? (
          <p className="subtle" style={{ padding: "16px 0" }}>
            Checking your download sources…
          </p>
        ) : options.length === 0 ? (
          <div className="empty" style={{ padding: "24px 12px" }}>
            <h3>No matching sources</h3>
            <p className="subtle">
              Add a Hydra-compatible download source JSON URL in Settings → Download
              Sources to see download options here.
            </p>
          </div>
        ) : (
          <div className="dl-options-list">
            {options.map((opt, idx) => (
              <div key={`${opt.sourceId}-${idx}`} className="dl-opt-row">
                <div className="dl-opt-info">
                  <div className="dl-opt-head">
                    <span className="pill">{opt.sourceName}</span>
                    {opt.fileSize && <span className="subtle tiny">{opt.fileSize}</span>}
                    {opt.uploadDate && (
                      <span className="subtle tiny">
                        {new Date(opt.uploadDate).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                  <span className="dl-opt-title">{opt.title}</span>
                </div>
                <div className="dl-opt-actions">
                  {opt.uris.slice(0, 3).map((uri, uIdx) => {
                    const isMagnet = uri.startsWith("magnet:");
                    return (
                      <button
                        key={uri}
                        type="button"
                        className={`btn small ${uIdx === 0 ? "primary" : "ghost"}`}
                        disabled={startingUri !== null}
                        onClick={() => start(opt, uri)}
                      >
                        {startingUri === uri
                          ? "Starting…"
                          : isMagnet
                            ? "Magnet"
                            : opt.uris.length > 1
                              ? `Mirror ${uIdx + 1}`
                              : "Download"}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
