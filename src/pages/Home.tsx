import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { CatalogueGame, Game, HomeCatalogue } from "../types";
import { formatPlaytime, gradientFor } from "../format";
import { CatalogueImage } from "../components/CatalogueImage";

interface HomeProps {
  libraryGames: Game[];
  onOpenCatalogueGame: (appid: number) => void;
  onOpenLibraryGame: (id: number) => void;
  onOpenDiscover: () => void;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

type CategoryKey = "hot" | "topRated" | "newReleases";

const CATEGORIES: { key: CategoryKey; label: string }[] = [
  { key: "hot", label: "Trending" },
  { key: "topRated", label: "Top Rated" },
  { key: "newReleases", label: "New Releases" },
];

let homeCache: HomeCatalogue | null = null;
let homeCategoryCache: CategoryKey = "hot";
let homeHeroIndexCache = 0;

export default function Home({
  libraryGames,
  onOpenCatalogueGame,
  onOpenLibraryGame,
  onOpenDiscover,
  onChanged,
  notify,
}: HomeProps) {
  const [data, setData] = useState<HomeCatalogue | null>(homeCache);
  const [loading, setLoading] = useState(!homeCache);
  const [category, setCategoryState] = useState<CategoryKey>(homeCategoryCache);
  const [heroIndex, setHeroIndexState] = useState(homeHeroIndexCache);
  const [heroPaused, setHeroPaused] = useState(false);

  const setCategory = (next: CategoryKey) => {
    homeCategoryCache = next;
    setCategoryState(next);
  };

  const setHeroIndex = useCallback((next: number) => {
    homeHeroIndexCache = next;
    setHeroIndexState(next);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getHomeCatalogue();
      homeCache = res;
      setData(res);
    } catch (error) {
      notify(String(error));
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (!homeCache) {
      void load();
    }
  }, [load]);

  const featured = useMemo(() => data?.featured ?? [], [data]);
  const hero = featured[heroIndex] ?? featured[0] ?? null;

  useEffect(() => {
    if (featured.length <= 1 || heroPaused) return;
    const timer = window.setInterval(() => {
      // Rotating a hidden hero would only decode images nobody is looking at.
      if (document.visibilityState === "visible") {
        setHeroIndex((heroIndex + 1) % featured.length);
      }
    }, 7000);
    return () => window.clearInterval(timer);
  }, [featured.length, heroIndex, heroPaused, setHeroIndex]);

  const currentList: CatalogueGame[] = data ? data[category] : [];
  const rowItems = currentList.slice(0, 12);
  const gridItems = currentList.slice(12);
  const activeLabel = CATEGORIES.find((entry) => entry.key === category)?.label ?? "Trending";
  const rowRef = useRef<HTMLDivElement | null>(null);

  const jumpBackIn = useMemo(() => {
    return [...libraryGames]
      .filter((g) => !g.exePath.startsWith("catalogue://") || g.coverUrl)
      .slice(0, 6);
  }, [libraryGames]);

  function surpriseMe() {
    if (!data) return;
    const pool = [...data.hot, ...data.topRated, ...data.newReleases];
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    onOpenCatalogueGame(pick.appid);
  }

  async function quickPlay(game: Game) {
    try {
      await api.launchGame(game.id);
      notify(`Launching ${game.title}…`);
      await onChanged();
    } catch (error) {
      notify(String(error));
    }
  }

  return (
    <div className="page home-page">
      {/* Cinematic Auto-Rotating Featured Showcase */}
      <section
        className="home-hero-v2"
        style={{
          background: hero
            ? gradientFor(hero.title)
            : "linear-gradient(135deg, #1b1b26, #111116)",
        }}
        onMouseEnter={() => setHeroPaused(true)}
        onMouseLeave={() => setHeroPaused(false)}
      >
        {hero && (
          <CatalogueImage
            title={hero.title}
            appid={hero.appid}
            variant="hero"
            sources={[hero.heroImage, hero.headerImage, hero.fallbackImage]}
            className="home-hero-v2-bg"
          />
        )}
        <div className="home-hero-v2-scrim" />

        <div className="home-hero-v2-inner">
          <div className="home-hero-v2-copy">
            <span className="pill">
              <span className="pill-dot" />
              Spotlight #{heroIndex + 1}
            </span>
            <h1>{hero ? hero.title : "Your games, one launcher"}</h1>
            <p className="subtle">
              Explore trending PC titles, track achievements from any install, and launch instantly.
            </p>
            <div className="home-hero-actions">
              {hero && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => onOpenCatalogueGame(hero.appid)}
                >
                  Open game page
                </button>
              )}
              <button type="button" className="btn ghost" onClick={onOpenDiscover}>
                Explore Discover
              </button>
            </div>
          </div>

          {featured.length > 1 && (
            <div className="home-hero-strip" aria-label="Featured games">
              {featured.map((item, idx) => (
                <button
                  key={item.appid}
                  type="button"
                  className={`home-hero-thumb ${idx === heroIndex ? "active" : ""}`}
                  onClick={() => setHeroIndex(idx)}
                  title={item.title}
                >
                  <CatalogueImage
                    title={item.title}
                    appid={item.appid}
                    sources={[item.headerImage, item.fallbackImage]}
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Jump Back In (User's Library Shelf) */}
      {jumpBackIn.length > 0 && (
        <section className="home-section">
          <div className="home-section-head">
            <div>
              <h2>Jump back in</h2>
              <p className="subtle tiny">Your recent library games</p>
            </div>
          </div>
          <div className="jump-grid">
            {jumpBackIn.map((game) => {
              const isLinked = !game.exePath.startsWith("catalogue://");
              return (
                <div
                  key={game.id}
                  className="jump-card"
                  onClick={() => onOpenLibraryGame(game.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenLibraryGame(game.id);
                    }
                  }}
                >
                  <div className="jump-card-thumb">
                    <CatalogueImage
                      title={game.title}
                      appid={game.appid}
                      sources={[game.coverUrl]}
                    />
                  </div>
                  <div className="jump-card-info">
                    <span className="jump-card-title">{game.title}</span>
                    <span className="subtle tiny">
                      {game.totalSeconds > 0
                        ? `${formatPlaytime(game.totalSeconds)} played`
                        : isLinked
                          ? "Ready to play"
                          : "Unlinked"}
                    </span>
                  </div>
                  {isLinked && (
                    <button
                      type="button"
                      className="jump-play-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void quickPlay(game);
                      }}
                      title={`Play ${game.title}`}
                      aria-label={`Play ${game.title}`}
                    >
                      ▶
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Segmented Catalogue Controls */}
      <section className="home-toolbar-v2">
        <div className="segmented">
          {CATEGORIES.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`segmented-btn ${category === tab.key ? "active" : ""}`}
              onClick={() => setCategory(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="home-toolbar-right">
          <button
            type="button"
            className="btn ghost small"
            onClick={surpriseMe}
            disabled={!data}
          >
            ✦ Surprise me
          </button>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </section>

      {loading ? (
        <div className="catalogue-grid">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={idx} className="cat-card cat-card--skeleton" />
          ))}
        </div>
      ) : currentList.length === 0 ? (
        <div className="empty">
          <h2>Could not load catalogue</h2>
          <p className="subtle">Check your connection and try refreshing.</p>
          <button type="button" className="btn primary" onClick={load}>
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Launcher-style row: scrolls sideways, arrows jump a screen at a time */}
          <section className="row-section">
            <div className="row-head">
              <div>
                <h2>{activeLabel} now</h2>
                <p className="subtle tiny">{currentList.length} games on this shelf</p>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="row-arrow"
                  aria-label="Scroll left"
                  onClick={() => rowRef.current?.scrollBy({ left: -520, behavior: "smooth" })}
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="row-arrow"
                  aria-label="Scroll right"
                  onClick={() => rowRef.current?.scrollBy({ left: 520, behavior: "smooth" })}
                >
                  ›
                </button>
                <button type="button" className="btn ghost small" onClick={onOpenDiscover}>
                  See all
                </button>
              </div>
            </div>
            <div className="row-track" ref={rowRef}>
              {rowItems.map((game) => (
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
          </section>

          {gridItems.length > 0 && (
            <section className="row-section">
              <div className="row-head">
                <div>
                  <h2>More {activeLabel.toLowerCase()}</h2>
                  <p className="subtle tiny">The rest of this shelf</p>
                </div>
              </div>
              <div className="catalogue-grid">
                {gridItems.map((game) => (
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
            </section>
          )}
        </>
      )}
    </div>
  );
}
