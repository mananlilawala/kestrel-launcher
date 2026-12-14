import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { CatalogueGame, Game, HomeCatalogue } from "../types";
import { CatalogueImage } from "../components/CatalogueImage";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PlayIcon,
} from "../components/Icons";

interface HomeProps {
  libraryGames: Game[];
  onOpenCatalogueGame: (appid: number) => void;
  onOpenLibraryGame: (id: number) => void;
  onOpenDiscover: (tag?: string | null) => void;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

const SLIDE_MS = 7000;

const QUICK_TAGS: { tag: string | null; label: string }[] = [
  { tag: null, label: "All Games" },
  { tag: "19", label: "Action" },
  { tag: "122", label: "RPG" },
  { tag: "492", label: "Indie" },
  { tag: "21", label: "Adventure" },
  { tag: "9", label: "Strategy" },
  { tag: "1695", label: "Open World" },
  { tag: "1667", label: "Horror" },
  { tag: "1685", label: "Co-op" },
];

let homeCache: HomeCatalogue | null = null;
let homeHeroIndexCache = 0;

function localDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;
}

function dailyHash(dateStr: string): number {
  let h = 2166136261;
  for (let i = 0; i < dateStr.length; i++) {
    h ^= dateStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickDailyItems<T extends { appid: number }>(
  items: T[],
  count: number,
  seedKey: string
): T[] {
  if (items.length <= count) return items;
  return [...items]
    .sort((a, b) => {
      const ha = dailyHash(`${seedKey}:${a.appid}`);
      const hb = dailyHash(`${seedKey}:${b.appid}`);
      return ha - hb;
    })
    .slice(0, count);
}

function PosterShelf({
  title,
  subtitle,
  items,
  onOpen,
  onBrowseAll,
}: {
  title: string;
  subtitle: string;
  items: CatalogueGame[];
  onOpen: (appid: number) => void;
  onBrowseAll: () => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);

  if (items.length === 0) return null;

  const scroll = (dir: -1 | 1) => {
    trackRef.current?.scrollBy({ left: dir * 560, behavior: "smooth" });
  };

  return (
    <section>
      <div className="ak-section-head">
        <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
          <h2>{title}</h2>
          <p style={{ margin: 0 }}>{subtitle}</p>
        </div>
        <div className="ak-shelf-controls">
          <button type="button" className="ak-link-btn" onClick={onBrowseAll}>
            <span>See all</span>
            <ChevronRightIcon size={14} />
          </button>
          <button
            type="button"
            className="ak-shelf-arrow"
            onClick={() => scroll(-1)}
            aria-label={`Scroll ${title} left`}
          >
            <ChevronLeftIcon size={14} />
          </button>
          <button
            type="button"
            className="ak-shelf-arrow"
            onClick={() => scroll(1)}
            aria-label={`Scroll ${title} right`}
          >
            <ChevronRightIcon size={14} />
          </button>
        </div>
      </div>

      <div ref={trackRef} className="ak-shelf-track">
        {items.map((game) => (
          <button
            key={game.appid}
            type="button"
            className="ak-poster-card"
            onClick={() => onOpen(game.appid)}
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
    </section>
  );
}

export default function Home({
  libraryGames,
  onOpenCatalogueGame,
  onOpenLibraryGame,
  onOpenDiscover,
  notify,
}: HomeProps) {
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

  const todayKey = localDateKey();

  const featured = useMemo(() => {
    const pool = new Map<number, CatalogueGame>();
    for (const g of [
      ...(data?.featured ?? []),
      ...(data?.hot ?? []),
      ...(data?.topRated ?? []),
    ]) {
      if (!pool.has(g.appid)) pool.set(g.appid, g);
    }
    return pickDailyItems(Array.from(pool.values()), 6, `featured:${todayKey}`);
  }, [data, todayKey]);
  const hero = featured[heroIndex] ?? featured[0] ?? null;

  const libraryByAppid = useMemo(() => {
    const map = new Map<number, Game>();
    for (const g of libraryGames) {
      if (g.appid) map.set(g.appid, g);
    }
    return map;
  }, [libraryGames]);

  const heroOwned = hero ? libraryByAppid.get(hero.appid) ?? null : null;

  useEffect(() => {
    if (featured.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        setHeroIndex((heroIndex + 1) % featured.length);
      }
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [featured.length, heroIndex, paused, setHeroIndex]);

  const trending = useMemo(() => (data?.hot ?? []).slice(0, 14), [data]);
  const newReleases = useMemo(() => (data?.newReleases ?? []).slice(0, 14), [data]);
  const topRated = useMemo(() => (data?.topRated ?? []).slice(0, 14), [data]);
  const gameOfTheDay = useMemo(() => {
    const byId = new Map<number, CatalogueGame>();
    for (const g of [...topRated, ...trending, ...newReleases]) {
      if (!byId.has(g.appid)) byId.set(g.appid, g);
    }
    const pool = Array.from(byId.values()).sort((a, b) => a.appid - b.appid);
    if (pool.length === 0) return null;
    return pool[dailyHash(`gotd:${todayKey}`) % pool.length];
  }, [topRated, trending, newReleases, todayKey]);

  return (
    <div className="page ak-home">
      <section
        className={`ak-hero-showcase ${paused ? "is-paused" : ""}`}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <div className="ak-hero-stage">
          <div className="ak-hero-media">
            {featured.map((item, idx) => (
              <div
                key={item.appid}
                className={`ak-hero-slide ${idx === heroIndex ? "is-active" : ""}`}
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
          <div className="ak-hero-scrim" />

          <div className="ak-hero-content">
            <div className="ak-hero-badges">
              <span className="ak-pill ak-pill--red">
                <span className="ak-tb-speed-dot" aria-hidden="true" />
                FEATURED
              </span>
              {heroOwned && (
                <span className="ak-pill ak-pill--ok">• In Library</span>
              )}
            </div>

            <h1 className="ak-hero-title">
              {hero ? hero.title : "Your games, one launcher"}
            </h1>

            <p className="ak-hero-subtitle">
              Discover trending titles, track achievements automatically, and launch in one click.
            </p>

            <div className="ak-hero-actions">
              {hero && (
                <button
                  type="button"
                  className="ak-btn ak-hero-cta-btn lg"
                  onClick={() =>
                    heroOwned
                      ? onOpenLibraryGame(heroOwned.id)
                      : onOpenCatalogueGame(hero.appid)
                  }
                >
                  <PlayIcon size={14} />
                  <span>{heroOwned ? "Play / Open" : "View Game"}</span>
                </button>
              )}
              <button
                type="button"
                className="ak-btn ak-hero-sec-btn lg"
                onClick={() => onOpenDiscover(null)}
              >
                Browse Catalogue
              </button>
            </div>
          </div>
        </div>

        {featured.length > 1 && (
          <div className="ak-hero-rail" role="tablist" aria-label="Featured games">
            {featured.map((item, idx) => (
              <button
                key={`${item.appid}-${idx === heroIndex ? "on" : "off"}`}
                type="button"
                className={`ak-hero-rail-item ${idx === heroIndex ? "is-active" : ""}`}
                onClick={() => setHeroIndex(idx)}
                aria-label={item.title}
                aria-selected={idx === heroIndex}
                role="tab"
                title={item.title}
              >
                <span className="ak-hero-rail-thumb">
                  <CatalogueImage
                    title={item.title}
                    appid={item.appid}
                    variant="cover"
                    sources={[item.headerImage, item.heroImage, item.fallbackImage]}
                  />
                </span>
                <span className="ak-hero-rail-title">{item.title}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <div className="ak-chips" aria-label="Quick genre filters">
        {QUICK_TAGS.map((item) => (
          <button
            key={item.label}
            type="button"
            className="ak-chip"
            onClick={() => onOpenDiscover(item.tag)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="ak-poster-grid">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="cat-card cat-card--skeleton" />
          ))}
        </div>
      ) : !data ||
        (trending.length === 0 && newReleases.length === 0 && topRated.length === 0) ? (
        <div className="empty">
          <h2>Could not load catalogue</h2>
          <p className="subtle">Check your connection and try again.</p>
          <button type="button" className="ak-btn primary" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : (
        <>
          <PosterShelf
            title="Trending right now"
            subtitle="Live most-played titles on Steam"
            items={trending}
            onOpen={onOpenCatalogueGame}
            onBrowseAll={() => onOpenDiscover(null)}
          />

          {gameOfTheDay && (
            <section className="ak-gotd">
              <div className="ak-gotd-media">
                <CatalogueImage
                  title={gameOfTheDay.title}
                  appid={gameOfTheDay.appid}
                  variant="hero"
                  sources={[
                    gameOfTheDay.heroImage,
                    gameOfTheDay.headerImage,
                    gameOfTheDay.fallbackImage,
                  ]}
                />
              </div>
              <div className="ak-gotd-body">
                <span className="ak-gotd-eyebrow">Game of the day</span>
                <h2 className="ak-gotd-title">{gameOfTheDay.title}</h2>
                <p className="subtle" style={{ margin: "0 0 8px", fontSize: 13 }}>
                  Top-rated pick from the catalogue. Check trailers, system requirements, and achievements.
                </p>
                <button
                  type="button"
                  className="ak-btn"
                  onClick={() => onOpenCatalogueGame(gameOfTheDay.appid)}
                >
                  View game
                </button>
              </div>
            </section>
          )}

          <PosterShelf
            title="New releases"
            subtitle="Freshly released on Steam"
            items={newReleases}
            onOpen={onOpenCatalogueGame}
            onBrowseAll={() => onOpenDiscover(null)}
          />
          <PosterShelf
            title="Top rated"
            subtitle="Highest rated by players"
            items={topRated}
            onOpen={onOpenCatalogueGame}
            onBrowseAll={() => onOpenDiscover(null)}
          />
        </>
      )}
    </div>
  );
}
