import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface TitleBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onSearch: (query: string) => void;
  theme?: "orchid" | "christmas";
  onToggleTheme?: () => void;
}

export function TitleBar({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onSearch,
  theme = "orchid",
  onToggleTheme,
}: TitleBarProps) {
  const [searchValue, setSearchValue] = useState("");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = searchValue.trim();
    if (trimmed) {
      onSearch(trimmed);
    }
  }

  return (
    <header className="titlebar">
      <div className="titlebar-left">
        <div className="titlebar-nav" onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="titlebar-nav-btn"
            onClick={onBack}
            disabled={!canGoBack}
            aria-label="Back"
            title="Back"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 12.5L5.5 8 10 3.5" />
            </svg>
          </button>
          <button
            type="button"
            className="titlebar-nav-btn"
            onClick={onForward}
            disabled={!canGoForward}
            aria-label="Forward"
            title="Forward"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 12.5L10.5 8 6 3.5" />
            </svg>
          </button>
        </div>
        <div className="titlebar-drag" data-tauri-drag-region />
      </div>

      <form
        className="titlebar-search"
        onSubmit={handleSubmit}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          value={searchValue}
          onChange={(e) => setSearchValue(e.target.value)}
          placeholder="Search games…"
          aria-label="Search games"
        />
      </form>

      <div className="titlebar-right">
        <div className="titlebar-drag" data-tauri-drag-region />
        {onToggleTheme && (
          <button
            type="button"
            className={`titlebar-theme-btn ${theme === "christmas" ? "is-christmas" : ""}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={onToggleTheme}
            title={theme === "christmas" ? "Switch to Obsidian Orchid theme" : "Switch to Christmas theme"}
            aria-label="Toggle theme"
          >
            <span className="theme-dot" aria-hidden="true" />
            <span>{theme === "christmas" ? "Christmas" : "Orchid"}</span>
          </button>
        )}
        <div className="titlebar-controls" onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="titlebar-btn"
            onClick={() => void invoke("window_minimize")}
            aria-label="Minimize"
            title="Minimize"
          >
            <svg width="12" height="12" viewBox="0 0 12 12">
              <rect x="2" y="5.5" width="8" height="1" fill="currentColor" />
            </svg>
          </button>
          <button
            type="button"
            className="titlebar-btn"
            onClick={() => void invoke("window_toggle_maximize")}
            aria-label="Maximize"
            title="Maximize"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <rect x="2.2" y="2.2" width="7.6" height="7.6" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
          <button
            type="button"
            className="titlebar-btn titlebar-btn--close"
            onClick={() => void invoke("window_close")}
            aria-label="Close"
            title="Close"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
              <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
