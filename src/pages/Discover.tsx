import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { CatalogueGame } from "../types";
import { CatalogueImage } from "../components/CatalogueImage";

interface DiscoverProps {
  initialQuery?: string;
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
  onOpenCatalogueGame,
  notify,
}: DiscoverProps) {
  const effectiveInitial = initialQuery ?? discoverCache.query;
  const [query, setQuery] = useState(effectiveInitial);
  const [activeTag, setActiveTag] = useState<string | null>(discoverCache.activeTag);
  const [results, setResults] = useState<CatalogueGame[]>(discoverCache.results);
  const [hasMore, setHasMore] = useState(discoverCache.hasMore);
  const [nextStart, setNextStart] = useState(discoverCache.nextStart);
  const [loading, setLoading] = useState(!discoverCache.loaded);
  const [loadingMore, setLoadingMore] = useState(false);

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

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Discover</h1>
          <p className="subtle">
            Browse the full catalogue, inspect achievements, and link games downloaded from anywhere.
          </p>
        </div>
        {!loading && results.length > 0 && (
          <span className="pill">{results.length} games loaded</span>
        )}
      </header>

      <div className="discover-controls">
        <input
          type="search"
          className="discover-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search any game (e.g. Elden Ring, Hollow Knight, Cyberpunk)…"
          aria-label="Search games"
        />

        <div className="chips">
          {GENRE_TAGS.map((item) => (
            <button
              key={item.label}
              type="button"
              className={`chip ${activeTag === item.tag ? "active" : ""}`}
              onClick={() => setActiveTag(item.tag)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="catalogue-grid">
          {Array.from({ length: 20 }).map((_, idx) => (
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
          <div className="catalogue-grid">
            {results.map((game) => (
              <button
                key={game.appid}
                type="button"
                className="cat-card"
                title={game.title}
                onClick={() => onOpenCatalogueGame(game.appid)}
              >
                <div className="cat-card-media">
                  <CatalogueImage
                    title={game.title}
                    appid={game.appid}
                    variant="poster"
                    sources={[game.headerImage, game.fallbackImage]}
                  />
                </div>
                <span className="cat-card-title">{game.title}</span>
              </button>
            ))}
          </div>

          {hasMore && (
            <div className="discover-more">
              <button
                type="button"
                className="btn ghost"
                onClick={() => void loadPage(query, activeTag, nextStart, true)}
                disabled={loadingMore}
              >
                {loadingMore ? "Loading more…" : "Load more games"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
