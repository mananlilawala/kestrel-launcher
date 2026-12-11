import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "./Icons";

interface TitleBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onSearch: (query: string) => void;
  activeDownloadSpeedBps?: number;
  activeDownloadCount?: number;
  onOpenDownloads?: () => void;
}

function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return "0 MB/s";
  const mb = bps / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}

export function TitleBar({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onSearch,
  activeDownloadSpeedBps = 0,
  activeDownloadCount = 0,
  onOpenDownloads,
}: TitleBarProps) {
  const [searchValue, setSearchValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = searchValue.trim();
    if (trimmed) {
      onSearch(trimmed);
    }
  }

  return (
    <header className="ak-titlebar">
      <div className="ak-tb-left">
        <div className="ak-tb-history" onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="ak-tb-iconbtn"
            onClick={onBack}
            disabled={!canGoBack}
            aria-label="Back"
            title="Back"
          >
            <ChevronLeftIcon size={15} />
          </button>
          <button
            type="button"
            className="ak-tb-iconbtn"
            onClick={onForward}
            disabled={!canGoForward}
            aria-label="Forward"
            title="Forward"
          >
            <ChevronRightIcon size={15} />
          </button>
        </div>
        <div className="ak-tb-drag" data-tauri-drag-region />
      </div>

      <form
        className="ak-tb-search"
        onSubmit={handleSubmit}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <SearchIcon size={14} />
        <input
          ref={inputRef}
          value={searchValue}
          onChange={(e) => setSearchValue(e.target.value)}
          placeholder="Search games, genres, or tags…"
          aria-label="Search games"
        />
        <span className="ak-kbd">Ctrl K</span>
      </form>

      <div className="ak-tb-right">
        <div className="ak-tb-drag" data-tauri-drag-region />

        {activeDownloadCount > 0 && onOpenDownloads && (
          <button
            type="button"
            className="ak-tb-speed"
            onClick={onOpenDownloads}
            onMouseDown={(e) => e.stopPropagation()}
            title="Open Downloads"
          >
            <span className="ak-tb-speed-dot" aria-hidden="true" />
            <span>↓ {formatSpeed(activeDownloadSpeedBps)}</span>
          </button>
        )}

        <div className="ak-win-controls" onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="ak-win-btn"
            onClick={() => void invoke("window_minimize")}
            aria-label="Minimize"
            title="Minimize"
          >
            <svg width="11" height="11" viewBox="0 0 12 12">
              <rect x="2" y="5.5" width="8" height="1" fill="currentColor" />
            </svg>
          </button>
          <button
            type="button"
            className="ak-win-btn"
            onClick={() => void invoke("window_toggle_maximize")}
            aria-label="Maximize"
            title="Maximize"
          >
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
              <rect x="2.2" y="2.2" width="7.6" height="7.6" stroke="currentColor" strokeWidth="1.15" />
            </svg>
          </button>
          <button
            type="button"
            className="ak-win-btn ak-win-btn--close"
            onClick={() => void invoke("window_close")}
            aria-label="Close"
            title="Close"
          >
            <svg width="11" height="11" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
              <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
