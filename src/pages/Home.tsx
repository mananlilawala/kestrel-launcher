import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { HomeCatalogue } from "../types";
import { CatalogueImage } from "../components/CatalogueImage";

interface HomeProps {
  libraryGames: unknown[];
  onOpenCatalogueGame: (appid: number) => void;
  onOpenLibraryGame: (id: number) => void;
  onOpenDiscover: () => void;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

const SHELF_SIZE = 8;
const SLIDE_MS = 7000;

let homeCache: HomeCatalogue | null = null;
let homeHeroIndexCache = 0;

export default function Home({ onOpenCatalogueGame, onOpenDiscover, notify }: HomeProps) {
  const [data, setData] = useState<HomeCatalogue | null>(homeCache);
  const [loading, setLoading] = useState(!homeCache);
  const [heroIndex, setHeroIndexState] = useState(homeHeroIndexCache);
  const [paused, setPaused] = useState(false);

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
    if (featured.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        setHeroIndex((heroIndex + 1) % featured.length);
      }
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [featured.length, heroIndex, paused, setHeroIndex]);

  const shelf = useMemo(() => {
    if (!data) return [];
    const pool = data.hot.length ? data.hot : data.topRated;
    const seen = new Set<number>();
    const items = [...pool, ...data.topRated, ...data.newReleases].filter((game) => {
      if (seen.has(game.appid)) return false;
      seen.add(game.appid);
      return true;
    });
    return items.slice(0, SHELF_SIZE);
  }, [data]);

  return (
    <div className="page home-page home-simple">
      <section
        className="showcase"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <div className="showcase-media">
          {featured.map((item, idx) => (
            <div
              key={item.appid}
              className={`showcase-slide ${idx === heroIndex ? "is-active" : ""}`}
              aria-hidden={idx === heroIndex ? undefined : true}
            >
              <CatalogueImage
                title={item.title}
                appid={item.appid}
                variant="hero"
                sources={[item.heroImage, item.headerImage, item.fallbackImage]}
              />
            </div>
          ))}
        </div>
        <div className="showcase-scrim" />

        <div className="showcase-copy">
          <span className="showcase-kicker">Spotlight</span>
          <h1>{hero ? hero.title : "Your games, one launcher"}</h1>
          {hero && (
            <button
              type="button"
              className="btn primary"
              onClick={() => onOpenCatalogueGame(hero.appid)}
            >
              Open game page
            </button>
          )}
        </div>

        {featured.length > 1 && (
          <div className="showcase-dots" role="tablist" aria-label="Featured games">
            {featured.map((item, idx) => (
              <button
                key={item.appid}
                type="button"
                className={`showcase-dot ${idx === heroIndex ? "is-active" : ""}`}
                onClick={() => setHeroIndex(idx)}
                aria-label={item.title}
                aria-selected={idx === heroIndex}
                role="tab"
              />
            ))}
          </div>
        )}
      </section>

      {loading ? (
        <div className="row-track">
          {Array.from({ length: SHELF_SIZE }).map((_, idx) => (
            <div key={idx} className="cat-card cat-card--skeleton" />
          ))}
        </div>
      ) : shelf.length === 0 ? (
        <div className="empty">
          <h2>Could not load catalogue</h2>
          <p className="subtle">Check your connection and try again.</p>
          <button type="button" className="btn primary" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : (
        <section className="row-section">
          <div className="row-head">
            <div>
              <h2>Popular right now</h2>
              <p className="subtle tiny">A short shelf. The full catalogue is in Discover.</p>
            </div>
            <button type="button" className="btn ghost small" onClick={onOpenDiscover}>
              Browse all
            </button>
          </div>
          <div className="row-track">
            {shelf.map((game) => (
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
    </div>
  );
}
