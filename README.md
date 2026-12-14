<div align="center">

<img src="landing_page/assets/favicon.svg" alt="Kestrel logo" width="84" height="84" />

# Kestrel

### *Every game. One dive.*

**Stop opening 7 different launchers just to remember where you installed a game.**  
Kestrel sweeps your drives, tracks your hours and achievements, flexes on Discord, and stays out of your way at ~12 MB in the tray.

[![Website](https://img.shields.io/badge/Website-kestrel--launcher.vercel.app-e11d2e?style=for-the-badge)](https://kestrel-launcher.vercel.app)
[![Release](https://img.shields.io/badge/Release-v0.3.0-18181b?style=for-the-badge&logo=github)](https://github.com/mananlilawala/kestrel-launcher/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4?style=for-the-badge&logo=windows)](https://github.com/mananlilawala/kestrel-launcher/releases/latest)
[![Built With](https://img.shields.io/badge/Rust%20%2B%20Tauri-v2-f97316?style=for-the-badge&logo=rust)](https://tauri.app)

</div>

---

## Why Kestrel?

Because your PC shouldn't need 4 GB of background launcher bloat just to play a single-player game.

- **🔍 Sweeps Every Disk (`C:\` – `Z:\`)**  
  Steam, Epic, GOG, EA, Ubisoft, Riot, Xbox Games, and your own custom folders — found in one pass.  
  *(And yes, it smartly ignores non-game apps like Wallpaper Engine, SteamVR, Proton, and random redistributables so your shelf stays clean.)*

- **🏆 Achievement Watcher + Kestrel Points**  
  Pulls public Steam schemas and watches local save/emulator folders (Goldberg/GSE, CODEX, RUNE, OnlineFix, EMPRESS, RLD!, SKIDROW, CreamAPI, SmartSteamEmu, Razor1911, GOG UniverseLAN, Rockstar Social Club, Ubisoft, and Steam cache). Unlock something? A crisp native trophy toast pops right where you want it, and rarer unlocks earn more **Kestrel Points**.

- **🎮 Discord Rich Presence (Built-In)**  
  Zero setup, zero extra apps. Friends see **`Playing <Game>`** in the member list, and clicking your profile shows **`<Game> with Kestrel`**, your cover art, and your live session timer.

- **⚡ In-Game Overlay (`Alt + K`) & Instant Screenshots**  
  Hit `Alt + K` mid-game for a sleek transparent HUD with your live session timer, achievement progress bar, and one-click PNG screenshots saved straight to `Pictures\Kestrel\Screenshots`.

- **👥 Friends, Heatmaps & Bragging Rights**  
  Optional Supabase-powered friends list with live *"Playing..."* status, DMs, a 6-month GitHub-style **Play activity** heatmap, weekly top-game bars, and full friend profiles.

- **🪶 Tray-First Footprint**  
  Close the window and Kestrel drops WebView2 (~200 MB) and chills in your system tray at **~12 MB RAM** while still timing games and watching for achievements.

---

## Quick Shortcuts

| Shortcut | What it does |
| :--- | :--- |
| `Alt + K` | Toggle the **In-Game Overlay** (timer, achievements, screenshots) |
| `Ctrl + K` | Jump straight to **Search** |
| `F11` | Toggle **Big Picture** mode |

---

## Under the Hood

- **Backend:** Rust + Tauri v2 + bundled SQLite (`rusqlite`) + Win32 APIs (`windows-sys`)
- **Frontend:** React 18 + TypeScript + Vite
- **Social (Optional):** Supabase (`VITE_SUPABASE_URL` & `VITE_SUPABASE_ANON_KEY`)

---

## Build It Yourself

You'll need **Node.js 18+**, **Rust 1.77+**, and **Windows 10/11**.

```bash
# 1. Install dependencies
npm install

# 2. Run in dev mode
npm run tauri dev

# 3. Build the Windows installer (.exe / .msi)
npm run tauri build
```

*(Optional)* Want friends, profiles, and chat? Copy `.env.example` to `.env` and drop in your Supabase project URL and anon key.

---

<div align="center">

**[Visit the Website](https://kestrel-launcher.vercel.app) · [Download v0.3.0](https://github.com/mananlilawala/kestrel-launcher/releases/latest)**

*Built for people with too many launchers.*

</div>
