# Kestrel

**A lightweight Windows game launcher built with Rust, Tauri, React, and TypeScript.**

🌐 **Website:** [kestrel-launcher.vercel.app](https://kestrel-launcher.vercel.app)  
📦 **Latest Release:** [GitHub Releases (v0.3.0)](https://github.com/mananlilawala/kestrel-launcher/releases/latest)

---

## Features

- **Unified Library & All-Disk Scanner** — Sweeps Steam, Epic Games, GOG, EA, Ubisoft, Riot, Xbox Games, and custom game folders across every drive (`C:\`–`Z:\`), while filtering out non-game utilities and runtimes (Wallpaper Engine, SteamVR, Proton, redistributables, etc.).
- **Achievement Watcher & Kestrel Points** — Pulls public Steam Community achievement schemas and watches local save/emulator folders (Goldberg/GSE, CODEX, RUNE, OnlineFix, EMPRESS, RLD!, SKIDROW, CreamAPI, SmartSteamEmu, Razor1911, GOG UniverseLAN, Rockstar Social Club, Ubisoft, and local Steam cache) with native desktop trophy popups.
- **Discord Rich Presence** — Zero-dependency Discord IPC integration that displays `Playing <Game>` in Discord's member list and `<Game> with Kestrel` with elapsed playtime and cover art on your profile.
- **In-Game Overlay (`Alt + K`) & Screenshots** — Lightweight transparent HUD showing live session playtime, achievement progress, and one-click PNG screenshots saved to `Pictures\Kestrel\Screenshots`.
- **Friends & Profiles** — Optional Supabase-backed friends list, live playing status, direct messages, 6-month play activity heatmap, weekly breakdown, and Kestrel Points.
- **Discovery & Library Tools** — Daily rotating Featured games & Game of the Day, Big Picture mode, HowLongToBeat estimates, hardware FPS estimates, SteamGridDB portrait covers, and local SQLite storage with JSON export/import.
- **Minimal Background Footprint** — Closing the window keeps Kestrel in the Windows system tray (~12 MB RAM) so playtime and achievements continue tracking without keeping WebView2 open.

---

## Tech Stack

- **Core:** Rust, Tauri v2, `rusqlite` (bundled SQLite), `windows-sys`
- **Frontend:** React 18, TypeScript, Vite
- **Optional Social Backend:** Supabase (configured via `.env`)

---

## Building from Source

### Prerequisites
- [Node.js](https://nodejs.org/) (18+)
- [Rust](https://rustup.rs/) (1.77+)
- Windows 10 / 11 (WebView2)

### Setup & Run
```bash
npm install
npm run tauri dev
```

### Production Installer
```bash
npm run tauri build
```

*(Optional)* Copy `.env.example` to `.env` and fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to enable friends, profiles, and messaging.
