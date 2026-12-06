import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { CatalogueGame, HomeCatalogue } from "../types";
import { gradientFor } from "../format";
import { CatalogueImage } from "../components/CatalogueImage";

interface HomeProps {
  onOpenCatalogueGame: (appid: number) => void;
  onOpenDiscover: () => void;
  notify: (message: string) => void;
}

type CategoryKey = "hot" | "topRated" | "newReleases";

const CATEGORIES: { key: CategoryKey; label: string }[] = [
  { key: "hot", label: "Trending" },
  { key: "topRated", label: "Top Rated" },
  { key: "newReleases", label: "New Releases" },
];

export default function Home({
  onOpenCatalogueGame,
  onOpenDiscover,
  notify,
}: HomeProps) {
  const [data, setData] = useState<HomeCatalogue | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<CategoryKey>("hot");
  const [heroIndex, setHeroIndex] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getHomeCatalogue();
      setData(res);
    } catch (error) {
      notify(String(error));
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const featured = data?.featured ?? [];
  const hero = featured[heroIndex] ?? featured[0] ?? null;

  const currentList: CatalogueGame[] = data ? data[category] : [];

  function surpriseMe() {
    if (!data) return;
    const pool = [...data.hot, ...data.topRated, ...data.newReleases];
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    onOpenCatalogueGame(pick.appid);
  }

  return (
    <div className="page home-page">
      <section
        className="home-hero"
        style={{
          background: hero
            ? gradientFor(hero.title)
            : "linear-gradient(135deg, #1b1b24, #111114)",
        }}
      >
        {hero && (
          <CatalogueImage
            title={hero.title}
            appid={hero.appid}
            variant="hero"
            sources={[hero.heroImage, hero.headerImage, hero.fallbackImage]}
            className="home-hero-img"
          />
        )}
        <div className="home-hero-scrim" />
        <div className="home-hero-content">
          <span className="pill">
            <span className="pill-dot" />
            Featured
          </span>
          <h1>{hero ? hero.title : "Your games, one launcher"}</h1>
          <p className="subtle">
            Browse the catalogue, track achievements from any install, and launch in one click.
          </p>
          <div className="home-hero-actions">
            {hero && (
              <button
                type="button"
                className="btn primary"
                onClick={() => onOpenCatalogueGame(hero.appid)}
              >
                View game
              </button>
            )}
            <button type="button" className="btn ghost" onClick={onOpenDiscover}>
              Browse Discover
            </button>
          </div>
        </div>
        {featured.length > 1 && (
          <div className="home-hero-dots" aria-label="Featured games">
            {featured.map((item, idx) => (
              <button
                key={item.appid}
                type="button"
                className={`home-hero-dot ${idx === heroIndex ? "active" : ""}`}
                onClick={() => setHeroIndex(idx)}
                aria-label={`Feature ${item.title}`}
              />
            ))}
          </div>
        )}
      </section>

      <section className="home-toolbar">
        <div className="home-tabs">
          {CATEGORIES.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`btn ${category === tab.key ? "primary" : "ghost"}`}
              onClick={() => setCategory(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn ghost"
          onClick={surpriseMe}
          disabled={!data}
        >
          Surprise me
        </button>
      </section>

      <h2 className="home-section-title">
        {CATEGORIES.find((c) => c.key === category)?.label ?? "Trending"}
      </h2>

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
        <div className="catalogue-grid">
          {currentList.map((game, index) => (
            <button
              key={game.appid}
              type="button"
              className="cat-card anim-card"
              style={{ animationDelay: `${Math.min(index, 16) * 28}ms` }}
              onClick={() => onOpenCatalogueGame(game.appid)}
            >
              <div className="cat-card-media">
                <CatalogueImage
                  title={game.title}
                  appid={game.appid}
                  sources={[game.headerImage, game.fallbackImage]}
                />
              </div>
              <div className="cat-card-body">
                <span className="cat-card-title">{game.title}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
