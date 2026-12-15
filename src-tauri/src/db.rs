use std::path::Path;

use rusqlite::{params, Connection};

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS profiles (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT    NOT NULL,
            accent      TEXT    NOT NULL DEFAULT '#e8873a',
            created_at  INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS games (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id     INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
            title          TEXT    NOT NULL,
            exe_path       TEXT    NOT NULL,
            install_dir    TEXT    NOT NULL DEFAULT '',
            appid          INTEGER,
            cover_url      TEXT,
            added_at       INTEGER NOT NULL,
            last_played_at INTEGER,
            total_seconds  INTEGER NOT NULL DEFAULT 0,
            play_count     INTEGER NOT NULL DEFAULT 0,
            UNIQUE(profile_id, exe_path)
        );
        CREATE INDEX IF NOT EXISTS idx_games_profile ON games(profile_id);

        CREATE TABLE IF NOT EXISTS achievements (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id        INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
            api_name       TEXT    NOT NULL,
            title          TEXT    NOT NULL,
            description    TEXT    NOT NULL DEFAULT '',
            icon_url       TEXT,
            icon_gray_url  TEXT,
            hidden         INTEGER NOT NULL DEFAULT 0,
            global_percent REAL,
            unlocked       INTEGER NOT NULL DEFAULT 0,
            unlock_time    INTEGER,
            UNIQUE(game_id, api_name)
        );
        CREATE INDEX IF NOT EXISTS idx_achievements_game ON achievements(game_id);

        CREATE TABLE IF NOT EXISTS sessions (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
            started_at INTEGER NOT NULL,
            ended_at   INTEGER NOT NULL,
            seconds    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_game ON sessions(game_id);

        CREATE TABLE IF NOT EXISTS collections (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
            name       TEXT    NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(profile_id, name)
        );

        CREATE TABLE IF NOT EXISTS collection_games (
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            game_id       INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
            PRIMARY KEY (collection_id, game_id)
        );

        CREATE TABLE IF NOT EXISTS settings (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS download_sources (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            name           TEXT    NOT NULL,
            url            TEXT    NOT NULL UNIQUE,
            download_count INTEGER NOT NULL DEFAULT 0,
            synced_at      INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS download_source_items (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id   INTEGER NOT NULL REFERENCES download_sources(id) ON DELETE CASCADE,
            title       TEXT    NOT NULL,
            norm_title  TEXT    NOT NULL,
            uris_json   TEXT    NOT NULL,
            file_size   TEXT,
            upload_date TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_dsi_norm ON download_source_items(norm_title);
        CREATE INDEX IF NOT EXISTS idx_dsi_source ON download_source_items(source_id);

        CREATE TABLE IF NOT EXISTS downloads (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            appid            INTEGER,
            title            TEXT    NOT NULL,
            cover_url        TEXT,
            source_name      TEXT    NOT NULL,
            url              TEXT    NOT NULL,
            save_dir         TEXT    NOT NULL,
            file_path        TEXT    NOT NULL,
            status           TEXT    NOT NULL DEFAULT 'active',
            downloaded_bytes INTEGER NOT NULL DEFAULT 0,
            total_bytes      INTEGER NOT NULL DEFAULT 0,
            error_msg        TEXT,
            created_at       INTEGER NOT NULL
        );
        "#,
    )?;

    // Profile fields added after the first release; harmless to run every launch.
    ensure_column(conn, "profiles", "avatar", "TEXT")?;
    ensure_column(conn, "games", "favorite", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "profiles", "bio", "TEXT NOT NULL DEFAULT ''")?;
    // Real file link found by the host resolver, kept next to the source page link.
    ensure_column(conn, "downloads", "direct_url", "TEXT")?;
    // 1 when the file came down through the browser window, not our own transfer.
    ensure_column(conn, "downloads", "via_browser", "INTEGER NOT NULL DEFAULT 0")?;

    Ok(())
}

fn ensure_column(conn: &Connection, table: &str, column: &str, decl: &str) -> rusqlite::Result<()> {
    let exists: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = '{column}'"),
        [],
        |row| row.get(0),
    )?;
    if exists == 0 {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"),
            [],
        )?;
    }
    Ok(())
}

pub fn ensure_defaults(conn: &Connection) -> rusqlite::Result<()> {
    let now = chrono::Utc::now().timestamp();
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM profiles", [], |row| row.get(0))?;
    if count == 0 {
        conn.execute(
            "INSERT INTO profiles (name, accent, created_at) VALUES (?1, ?2, ?3)",
            params!["Player", "#e8873a", now],
        )?;
    }

    let active: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'active_profile'",
            [],
            |row| row.get(0),
        )
        .ok();
    if active.is_none() {
        let first: i64 = conn.query_row(
            "SELECT id FROM profiles ORDER BY id LIMIT 1",
            [],
            |row| row.get(0),
        )?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('active_profile', ?1)",
            params![first.to_string()],
        )?;
    }

    // Remove previously-imported non-game utilities/software (e.g. Wallpaper Engine).
    let mut non_game_ids: Vec<i64> = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT id, appid, title FROM games") {
        if let Ok(rows) = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, String>(2)?,
            ))
        }) {
            for (id, appid, title) in rows.flatten() {
                if crate::scanner::is_non_game_app(appid, &title) {
                    non_game_ids.push(id);
                }
            }
        }
    }
    for id in non_game_ids {
        let _ = conn.execute("DELETE FROM games WHERE id = ?1", params![id]);
    }

    Ok(())
}
