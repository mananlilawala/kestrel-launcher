import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { useSocial } from "../SocialProvider";
import type { DownloadSource } from "../types";

interface SettingsProps {
  notify: (message: string) => void;
  theme?: "orchid" | "christmas";
  onChangeTheme?: (theme: "orchid" | "christmas") => void;
}

export default function Settings({ notify, theme = "christmas", onChangeTheme }: SettingsProps) {
  const social = useSocial();
  const [enableSteamCache, setEnableSteamCache] = useState(true);
  const [trackExternal, setTrackExternal] = useState(true);
  const [autostart, setAutostart] = useState(false);
  const [sgdbKey, setSgdbKey] = useState("");
  const [toastPosition, setToastPosition] = useState("top-right");
  const [sources, setSources] = useState<DownloadSource[]>([]);
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [addingSource, setAddingSource] = useState(false);
  const [syncingSources, setSyncingSources] = useState(false);
  const [downloadDir, setDownloadDir] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [settings, sourceList, dlDir] = await Promise.all([
        api.settings(),
        api.listDownloadSources(),
        api.defaultDownloadDir(),
      ]);
      const raw = settings.enable_steam_achievements;
      setEnableSteamCache(raw !== "false" && raw !== "0");
      const rawTrack = settings.track_external_playtime;
      setTrackExternal(rawTrack !== "false" && rawTrack !== "0");
      setAutostart(await api.autostartEnabled());
      setSgdbKey(settings.steamgriddb_key ?? "");
      setToastPosition(settings.toast_position ?? "top-right");
      setSources(sourceList);
      setDownloadDir(dlDir);
    } catch (error) {
      notify(String(error));
    } finally {
      setLoaded(true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
    const unlisten = listen("sources-updated", () => {
      void api.listDownloadSources().then((list) => {
        setSources(list);
        notify("Download source verified and imported!");
      }).catch(() => undefined);
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, [load, notify]);

  async function toggleAutostart(next: boolean) {
    setAutostart(next);
    try {
      const applied = await api.setAutostart(next);
      setAutostart(applied);
      notify(
        applied
          ? "Kestrel will start with Windows, minimized to the tray"
          : "Kestrel will no longer start with Windows"
      );
    } catch (error) {
      setAutostart(!next);
      notify(String(error));
    }
  }

  async function toggleSteamCache(next: boolean) {
    setEnableSteamCache(next);
    try {
      await api.setSetting("enable_steam_achievements", next ? "true" : "false");
      notify("Achievement watcher settings saved");
    } catch (error) {
      notify(String(error));
    }
  }

  async function toggleExternalTracking(next: boolean) {
    setTrackExternal(next);
    try {
      await api.setSetting("track_external_playtime", next ? "true" : "false");
      notify(
        next
          ? "Playtime is now tracked for games started outside Kestrel"
          : "Playtime tracking is limited to launches from Kestrel"
      );
    } catch (error) {
      notify(String(error));
    }
  }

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

  async function pickDownloadFolder() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Choose default download folder",
      });
      if (typeof picked !== "string") return;
      await api.setSetting("download_dir", picked);
      setDownloadDir(picked);
      notify("Default download folder saved");
    } catch (error) {
      notify(String(error));
    }
  }

  async function saveToastPosition(value: string) {
    setToastPosition(value);
    try {
      await api.setSetting("toast_position", value);
      notify("Trophy popup position saved");
    } catch (error) {
      notify(String(error));
    }
  }

  async function saveSgdbKey() {
    const value = sgdbKey.trim();
    try {
      await api.setSetting("steamgriddb_key", value);
      setSgdbKey(value);
      notify(
        value
          ? "SteamGridDB key saved — portrait covers fill in as you browse"
          : "SteamGridDB key cleared"
      );
    } catch (error) {
      notify(String(error));
    }
  }

  async function exportLibrary() {
    try {
      const path = await save({
        title: "Export Kestrel library",
        defaultPath: "kestrel-library.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof path !== "string") return;
      const count = await api.exportLibrary(path);
      notify(`Exported ${count} game${count === 1 ? "" : "s"} to ${path.split(/[\\/]/).pop()}`);
    } catch (error) {
      notify(String(error));
    }
  }

  async function importLibrary() {
    try {
      const path = await open({
        title: "Import a Kestrel library export",
        multiple: false,
        directory: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof path !== "string") return;
      const added = await api.importLibrary(path);
      notify(
        added > 0
          ? `Imported ${added} game${added === 1 ? "" : "s"}`
          : "Every game in that file is already in your library"
      );
    } catch (error) {
      notify(String(error));
    }
  }

  async function backupDatabase() {
    try {
      const path = await save({
        title: "Save a Kestrel database backup",
        defaultPath: "kestrel-backup.db",
        filters: [{ name: "SQLite database", extensions: ["db"] }],
      });
      if (typeof path !== "string") return;
      await api.backupDatabase(path);
      notify("Backup saved — it contains your library, playtime and achievements");
    } catch (error) {
      notify(String(error));
    }
  }

  async function testAchievement() {
    try {
      await api.testAchievementNotification();
      notify("Sent test achievement notification");
    } catch (error) {
      notify(String(error));
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="subtle">Everything lives on this machine unless you say otherwise.</p>
        </div>
      </header>

      {onChangeTheme && (
        <section className="panel theme-panel">
          <div className="panel-head">
            <div>
              <h2>Appearance & Theme</h2>
              <p className="subtle">
                Switch between the signature Obsidian Orchid look and the seasonal Christmas Eve edition.
              </p>
            </div>
          </div>
          <div className="theme-picker-grid">
            <button
              type="button"
              className={`theme-choice ${theme === "christmas" ? "active" : ""}`}
              onClick={() => {
                onChangeTheme("christmas");
                notify("Switched to Christmas Eve theme");
              }}
            >
              <div className="theme-swatch theme-swatch--christmas" aria-hidden="true">
                <span className="swatch-dot swatch-dot--red" />
                <span className="swatch-dot swatch-dot--green" />
                <span className="swatch-dot swatch-dot--gold" />
              </div>
              <div className="theme-choice-copy">
                <strong>Christmas Eve</strong>
                <span className="subtle tiny">Evergreen midnight, crimson &amp; gold accents, gentle snowfall</span>
              </div>
              {theme === "christmas" && <span className="pill">Active</span>}
            </button>

            <button
              type="button"
              className={`theme-choice ${theme === "orchid" ? "active" : ""}`}
              onClick={() => {
                onChangeTheme("orchid");
                notify("Switched to Obsidian Orchid theme");
              }}
            >
              <div className="theme-swatch theme-swatch--orchid" aria-hidden="true">
                <span className="swatch-dot swatch-dot--orchid" />
                <span className="swatch-dot swatch-dot--violet" />
                <span className="swatch-dot swatch-dot--ink" />
              </div>
              <div className="theme-choice-copy">
                <strong>Obsidian Orchid</strong>
                <span className="subtle tiny">Deep obsidian glass with crisp orchid-violet highlights</span>
              </div>
              {theme === "orchid" && <span className="pill">Active</span>}
            </button>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Download sources</h2>
            <p className="subtle">
              Kestrel ships zero built-in sources. Add your own Hydra-compatible JSON source
              URLs to unlock download options on game pages.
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
          <label htmlFor="dl-source-url">Source JSON URL</label>
          <input
            id="dl-source-url"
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

        <div className="dl-folder-row" style={{ marginTop: 14 }}>
          <span className="subtle tiny">Download folder</span>
          <code className="dl-folder-path">{downloadDir || "Default"}</code>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void pickDownloadFolder()}
          >
            Browse…
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Account</h2>
            <p className="subtle">
              Signing in lets friends you add see which game you are playing and
              what you just unlocked. Game files, folders and playtime totals are
              never shared.
            </p>
          </div>
          {social.session && social.profile && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                void social.signOut().then(() => notify("Signed out"));
              }}
            >
              Sign out
            </button>
          )}
        </div>

        {!social.configured && (
          <p className="subtle">
            No Supabase project is configured in this build, so social features are
            off.
          </p>
        )}

        {social.configured && social.session && social.profile && (
          <>
            <div className="settings-row">
              <span className="settings-label">Signed in as</span>
              <span className="settings-value">{social.session.user.email}</span>
            </div>

            <div className="settings-row">
              <span className="settings-label">Friend code</span>
              <span className="settings-value">{social.profile.friend_code}</span>
            </div>

            <label className="toggle-row">
              <input
                type="checkbox"
                checked={social.profile.share_activity}
                onChange={(event) => {
                  void social
                    .setSharing(event.target.checked)
                    .then(() =>
                      notify(
                        event.target.checked
                          ? "Friends can see your activity again"
                          : "Your activity is hidden from friends"
                      )
                    )
                    .catch((error: unknown) => notify(String(error)));
                }}
              />
              <span>Share my activity with friends</span>
            </label>

            <div className="settings-row">
              <span className="settings-label">Display name</span>
              <span className="settings-value">{social.profile.display_name}</span>
            </div>
            <span className="subtle tiny">
              Friends see the name from your Kestrel profile — change it on the
              Profile page.
            </span>
          </>
        )}

        {social.configured && social.session && !social.profile && (
          <p className="subtle">Setting up your account…</p>
        )}

        {social.configured && !social.session && (
          <div className="settings-inline">
            <span className="subtle">
              You are using Kestrel without an account right now.
            </span>
            <button
              type="button"
              className="btn primary"
              onClick={() => social.clearSkip()}
            >
              Sign in
            </button>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Startup</h2>
            <p className="subtle">
              Adds Kestrel to your Windows login items. It opens straight into the system tray,
              so playtime tracking and achievement popups keep working without a window.
            </p>
          </div>
        </div>

        <label className="toggle-row">
          <input
            type="checkbox"
            checked={autostart}
            onChange={(event) => void toggleAutostart(event.target.checked)}
          />
          <span>Start Kestrel with Windows (minimized to tray)</span>
        </label>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Playtime tracking</h2>
            <p className="subtle">
              Games started from Kestrel are always timed. Kestrel also notices games you start
              yourself and records those sessions, so hours played outside the launcher still
              count.
            </p>
          </div>
        </div>

        <label className="toggle-row">
          <input
            type="checkbox"
            checked={loaded ? trackExternal : true}
            onChange={(event) => void toggleExternalTracking(event.target.checked)}
          />
          <span>Record playtime for games launched outside Kestrel</span>
        </label>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Hydra Achievement Watcher</h2>
            <p className="subtle">
              Fetches public achievement schemas and icons directly from Steam Community
              (no API key required) and watches local emulator &amp; game save folders for unlocks.
              Closing Kestrel keeps the watcher running in the system tray at minimal RAM.
            </p>
          </div>
          <button type="button" className="btn ghost small" onClick={testAchievement}>
            Test achievement
          </button>
        </div>

        <label className="toggle-row">
          <input
            type="checkbox"
            checked={loaded ? enableSteamCache : true}
            onChange={(event) => void toggleSteamCache(event.target.checked)}
          />
          <span>
            Also read local Steam client achievement cache (<code>userdata\*\config\librarycache</code>)
          </span>
        </label>

        <div className="settings-inline">
          <span className="settings-label">Trophy popup position</span>
          <select
            className="ach-sort"
            value={toastPosition}
            onChange={(event) => void saveToastPosition(event.target.value)}
            aria-label="Trophy popup position"
          >
            <option value="top-right">Top right</option>
            <option value="top-center">Top center</option>
            <option value="top-left">Top left</option>
            <option value="bottom-right">Bottom right</option>
            <option value="bottom-center">Bottom center</option>
            <option value="bottom-left">Bottom left</option>
          </select>
        </div>

        <ul className="path-list">
          <li>Goldberg / GSE Saves → AppData\Goldberg SteamEmu Saves &amp; GSE Saves</li>
          <li>CODEX / RUNE / OnlineFix → Public Documents\Steam &amp; OnlineFix</li>
          <li>EMPRESS / RLD! / SKIDROW / CreamAPI / SmartSteamEmu / Razor1911</li>
          <li>Game folder → SteamData\user_stats.ini, 3DMGAME, ALI213, steam_settings</li>
        </ul>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Library scanning</h2>
            <p className="subtle">
              Scans these folders on every drive, two levels deep, and picks the largest
              executable in each game folder. Nothing is written until you confirm.
            </p>
          </div>
        </div>
        <ul className="path-list">
          <li>Steam → steamapps\common</li>
          <li>Epic Games, GOG Games, EA Games, Origin Games, Riot Games, XboxGames</li>
          <li>Any folder named “Games” at the root of a drive</li>
        </ul>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Portrait box art</h2>
            <p className="subtle">
              Steam serves 600×900 library art for most games. For the ones it skips,
              Kestrel asks SteamGridDB for a portrait cover instead of stretching a wide
              header. Create a free key at steamgriddb.com under Profile → Preferences →
              API, then paste it here. It stays on this machine.
            </p>
          </div>
        </div>
        <div className="settings-inline">
          <input
            className="settings-input"
            type="password"
            value={sgdbKey}
            placeholder="SteamGridDB API key"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setSgdbKey(event.target.value)}
          />
          <button type="button" className="btn primary" onClick={() => void saveSgdbKey()}>
            Save key
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Library data</h2>
            <p className="subtle">
              Export your library as JSON to move it to another machine, import one back,
              or snapshot the whole SQLite database (library, playtime, sessions and
              achievements) in one file.
            </p>
          </div>
          <div className="head-actions">
            <button type="button" className="btn ghost" onClick={() => void exportLibrary()}>
              Export library
            </button>
            <button type="button" className="btn ghost" onClick={() => void importLibrary()}>
              Import library
            </button>
            <button type="button" className="btn ghost" onClick={() => void backupDatabase()}>
              Back up database
            </button>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>About Kestrel</h2>
            <p className="subtle">
              Version 0.2.0 · Rust core, Tauri shell. Idle cost is a single SQLite
              connection; nothing polls while you are not playing.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
