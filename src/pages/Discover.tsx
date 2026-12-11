import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { CatalogueGame } from "../types";
import { CatalogueImage } from "../components/CatalogueImage";

interface DiscoverProps {
  initialQuery?: string;
  initialTag?: string | null;
  onOpenCatalogueGame: (appid: number) => void;
  notify: (message: string) => void;
}

const GENRE_TAGS: { tag: string | null; label: string }[] = [
  { tag: null, label: "All Games" },
  { tag: "19", label: "Action" },
  { tag: "122", label: "RPG" },
  { tag: "492", label: "Indie" },
  { tag: "21", label: "Adventure" },
  { tag: "9", label: "Strategy" },
  { tag: "599", label: "Simulation" },
  { tag: "1695", label: "Open World" },
  { tag: "1667", label: "Horror" },
  { tag: "1685", label: "Co-op" },
];

const discoverCache: {
  loaded: boolean;
  query: string;
  activeTag: string | null;
  results: CatalogueGame[];
  hasMore: boolean;
  nextStart: number;
} = {
  loaded: false,
  query: "",
  activeTag: null,
  results: [],
  hasMore: false,
  nextStart: 0,
};

export default function Discover({
  initialQuery,
  initialTag,
  onOpenCatalogueGame,
  notify,
}: DiscoverProps) {
  const effectiveInitial = initialQuery ?? discoverCache.query;
  const [query, setQuery] = useState(effectiveInitial);
  const [activeTag, setActiveTag] = useState<string | null>(
    initialTag !== undefined ? initialTag : discoverCache.activeTag
  );
  const [results, setResults] = useState<CatalogueGame[]>(discoverCache.results);
  const [hasMore, setHasMore] = useState(discoverCache.hasMore);
  const [nextStart, setNextStart] = useState(discoverCache.nextStart);
  const [loading, setLoading] = useState(!discoverCache.loaded);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const loadPage = useCallback(
    async (term: string, tag: string | null, start: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);

      try {
        const page = await api.searchCatalogue(term, tag, start, 50);
        setResults((prev) => {
          const nextResults = !append
            ? page.items
            : (() => {
                const seen = new Set(prev.map((g) => g.appid));
                return [...prev, ...page.items.filter((g) => !seen.has(g.appid))];
              })();
          discoverCache.loaded = true;
          discoverCache.query = term;
          discoverCache.activeTag = tag;
          discoverCache.results = nextResults;
          discoverCache.hasMore = page.hasMore;
          discoverCache.nextStart = page.nextStart;
          return nextResults;
        });
        setHasMore(page.hasMore);
        setNextStart(page.nextStart);
      } catch (error) {
        notify(String(error));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    if (initialQuery !== undefined) {
      setQuery(initialQuery);
    }
  }, [initialQuery]);

  useEffect(() => {
    if (initialTag !== undefined) {
      setActiveTag(initialTag);
    }
  }, [initialTag]);

  useEffect(() => {
    if (
      discoverCache.loaded &&
      query === discoverCache.query &&
      activeTag === discoverCache.activeTag
    ) {
      setLoading(false);
      return;
    }

    const timer = window.setTimeout(() => {
      void loadPage(query, activeTag, 0, false);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [query, activeTag, loadPage]);

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || !hasMore || loading || loadingMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadPage(query, activeTag, nextStart, true);
        }
      },
      { rootMargin: "320px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, loadPage, query, activeTag, nextStart]);

  return (
    <div className="page">
      <header className="ak-lib-head">
        <div className="ak-lib-title-row">
          <h1>Browse</h1>
          {!loading && results.length > 0 && (
            <span className="ak-pill">{results.length} games</span>
          )}
        </div>
        <div className="ak-lib-search" style={{ minWidth: 280 }}>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by title…"
            aria-label="Search games"
          />
        </div>
      </header>

      <div className="ak-browse-layout">
        <aside className="ak-filter-rail" aria-label="Browse filters">
          <div className="ak-filter-group">
            <span className="ak-filter-title">Genre</span>
            {GENRE_TAGS.map((item) => {
              const isSelected = activeTag === item.tag;
              return (
                <button
                  key={item.label}
                  type="button"
                  className={`ak-filter-option ${isSelected ? "active" : ""}`}
                  onClick={() => setActiveTag(item.tag)}
                >
                  <span className="ak-filter-check" aria-hidden="true">
                    {isSelected && (
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2.5 6.5l2.5 2.5 4.5-5" />
                      </svg>
                    )}
                  </span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </aside>

        <div>
          {loading ? (
            <div className="ak-poster-grid">
              {Array.from({ length: 18 }).map((_, idx) => (
                <div key={idx} className="cat-card cat-card--skeleton" />
              ))}
            </div>
          ) : results.length === 0 ? (
            <div className="empty">
              <h2>No games found</h2>
              <p className="subtle">Try a different search term or clear the genre filter.</p>
            </div>
          ) : (
            <>
              <div className="ak-poster-grid">
                {results.map((game) => (
                  <button
                    key={game.appid}
                    type="button"
                    className="ak-poster-card"
                    title={game.title}
                    onClick={() => onOpenCatalogueGame(game.appid)}
                  >
                    <div className="ak-poster-art">
                      <CatalogueImage
                        title={game.title}
                        appid={game.appid}
                        variant="poster"
                        sources={[game.headerImage, game.fallbackImage]}
                      />
                      <div className="ak-poster-hover">
                        <span className="ak-poster-hover-title">{game.title}</span>
                      </div>
                    </div>
                    <div className="ak-poster-footer">
                      <span className="ak-poster-title">{game.title}</span>
                    </div>
                  </button>
                ))}
              </div>

              {hasMore && (
                <div ref={loadMoreRef} className="discover-more">
                  <span className="subtle tiny">
                    {loadingMore ? "Loading more games…" : "Scroll for more"}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
