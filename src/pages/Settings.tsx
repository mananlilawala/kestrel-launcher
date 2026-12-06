import { useCallback, useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";

interface SettingsProps {
  notify: (message: string) => void;
}

export default function Settings({ notify }: SettingsProps) {
  const [enableSteamCache, setEnableSteamCache] = useState(true);
  const [trackExternal, setTrackExternal] = useState(true);
  const [autostart, setAutostart] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const settings = await api.settings();
      const raw = settings.enable_steam_achievements;
      setEnableSteamCache(raw !== "false" && raw !== "0");
      const rawTrack = settings.track_external_playtime;
      setTrackExternal(rawTrack !== "false" && rawTrack !== "0");
      setAutostart(await api.autostartEnabled());
    } catch (error) {
      notify(String(error));
    } finally {
      setLoaded(true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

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
              Version 0.1.0 · Rust core, Tauri shell. Idle cost is a single SQLite
              connection; nothing polls while you are not playing.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
