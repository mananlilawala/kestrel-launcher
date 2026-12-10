import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type {
  CatalogueGameDetails,
  Game,
  HydraAchievementDef,
} from "../types";
import { AchievementIcon } from "../components/AchievementIcon";
import { CatalogueImage } from "../components/CatalogueImage";
import { DownloadOptionsModal } from "../components/DownloadOptionsModal";

interface CatalogueDetailProps {
  appid: number;
  libraryGames: Game[];
  onBack: () => void;
  onOpenLibraryGame: (id: number) => void;
  onChanged: () => void | Promise<void>;
  notify: (message: string) => void;
}

type MediaItem =
  | { kind: "video"; title: string; thumb: string; url: string }
  | { kind: "image"; thumb: string; url: string };

function sanitizeAboutHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\s(?:on\w+|width|height|style)="[^"]*"/gi, "")
    .replace(/\s(?:on\w+|width|height|style)='[^']*'/gi, "");
}

export default function CatalogueDetail({
  appid,
  libraryGames,
  onBack,
  onOpenLibraryGame,
  onChanged,
  notify,
}: CatalogueDetailProps) {
  const [details, setDetails] = useState<CatalogueGameDetails | null>(null);
  const [achievements, setAchievements] = useState<HydraAchievementDef[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingAch, setLoadingAch] = useState(true);
  const [mediaIndex, setMediaIndex] = useState(0);
  const [showAllAch, setShowAllAch] = useState(false);
  const [showDownloads, setShowDownloads] = useState(false);

  const existingGame = libraryGames.find((g) => g.appid === appid) ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadingAch(true);
    setMediaIndex(0);
    setShowAllAch(false);
    try {
      const det = await api.getCatalogueGameDetails(appid);
      setDetails(det);
    } catch (error) {
      notify(String(error));
    } finally {
      setLoading(false);
    }

    try {
      const ach = await api.previewSteamAchievements(appid);
      setAchievements(ach);
    } catch {
      setAchievements([]);
    } finally {
      setLoadingAch(false);
    }
  }, [appid, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const mediaItems = useMemo<MediaItem[]>(() => {
    if (!details) return [];
    const items: MediaItem[] = [];
    for (const t of details.trailers) {
      items.push({
        kind: "video",
        title: t.name,
        thumb: t.thumbnail || details.headerImage,
        url: t.videoUrl,
      });
    }
    for (const s of details.screenshots) {
      items.push({
        kind: "image",
        thumb: s,
        url: s,
      });
    }
    return items;
  }, [details]);

  const activeMedia = mediaItems[mediaIndex] ?? null;

  async function addWithoutExe() {
    if (!details) return;
    try {
      const added = await api.addCatalogueGame(appid, details.title, "");
      await api.syncAchievements(added.id).catch(() => undefined);
      await onChanged();
      notify(`Added “${details.title}” to your library`);
    } catch (error) {
      notify(String(error));
    }
  }

  async function linkAndAdd() {
    if (!details) return;
    try {
      const picked = await open({
        multiple: false,
        title: `Select executable for ${details.title}`,
        filters: [{ name: "Executables", extensions: ["exe"] }],
      });
      if (!picked || typeof picked !== "string") return;

      const added = await api.addCatalogueGame(appid, details.title, picked);
      await api.syncAchievements(added.id).catch(() => undefined);
      await onChanged();
      notify(`Added “${details.title}” to your library`);
      onOpenLibraryGame(added.id);
    } catch (error) {
      notify(String(error));
    }
  }

  if (loading) {
    return (
      <div className="page">
        <button type="button" className="back" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
        <p className="subtle">Loading game details…</p>
      </div>
    );
  }

  if (!details) {
    return (
      <div className="page">
        <button type="button" className="back" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
        <div className="empty">
          <h2>Could not load game</h2>
          <p className="subtle">Could not load metadata for App ID {appid}.</p>
        </div>
      </div>
    );
  }

  const displayedAch = showAllAch ? achievements : achievements.slice(0, 5);

  return (
    <div className="page detail">
      <section className="detail-hero">
        <CatalogueImage
          title={details.title}
          appid={details.appid}
          variant="hero"
          sources={[details.heroImage, details.backgroundImage, details.headerImage]}
          className="detail-hero-bg"
        />
        <div className="detail-hero-scrim" />

        <div className="detail-hero-top">
          <button type="button" className="back-pill" onClick={onBack}>
            ← Back
          </button>
          <h1>{details.title}</h1>
        </div>

        <div className="detail-hero-bar">
          <div className="detail-hero-meta">
            <span>
              {details.releaseDate ? `Released ${details.releaseDate}` : "Release date TBA"}
            </span>
            {details.developers.length > 0 && (
              <span className="subtle">By {details.developers.join(", ")}</span>
            )}
          </div>

          <div className="detail-hero-actions">
            {existingGame ? (
              <>
                {!existingGame.exePath.startsWith("catalogue://") && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      try {
                        await api.launchGame(existingGame.id);
                        notify(`Launching ${existingGame.title}…`);
                        await onChanged();
                      } catch (error) {
                        notify(String(error));
                      }
                    }}
                  >
                    ▶ Play
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => onOpenLibraryGame(existingGame.id)}
                >
                  Open in Library
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn primary"
                  onClick={addWithoutExe}
                >
                  + Add to Library
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setShowDownloads(true)}
                >
                  Download options
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={linkAndAdd}
                >
                  Link .exe
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      <DownloadOptionsModal
        visible={showDownloads}
        appid={details.appid}
        title={details.title}
        coverUrl={details.headerImage}
        onClose={() => setShowDownloads(false)}
        notify={notify}
      />

      <div className="detail-grid">
        <div className="detail-main">
          {mediaItems.length > 0 && (
            <section className="panel media-panel">
              <div className="media-stage">
                {activeMedia?.kind === "video" ? (
                  <video
                    key={activeMedia.url}
                    src={activeMedia.url}
                    poster={activeMedia.thumb}
                    controls
                    playsInline
                    className="media-player"
                  />
                ) : activeMedia ? (
                  <img
                    src={activeMedia.url}
                    alt=""
                    className="media-player"
                  />
                ) : null}

                {mediaItems.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="media-arrow media-arrow--prev"
                      onClick={() =>
                        setMediaIndex((i) => (i - 1 + mediaItems.length) % mediaItems.length)
                      }
                      aria-label="Previous media"
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      className="media-arrow media-arrow--next"
                      onClick={() =>
                        setMediaIndex((i) => (i + 1) % mediaItems.length)
                      }
                      aria-label="Next media"
                    >
                      ›
                    </button>
                  </>
                )}
              </div>

              {mediaItems.length > 1 && (
                <div className="media-thumbs">
                  {mediaItems.map((item, idx) => (
                    <button
                      key={`${item.url}-${idx}`}
                      type="button"
                      className={`media-thumb ${idx === mediaIndex ? "active" : ""}`}
                      onClick={() => setMediaIndex(idx)}
                    >
                      <img src={item.thumb} alt="" loading="lazy" />
                      {item.kind === "video" && (
                        <span className="media-thumb-play" aria-hidden="true">
                          ▶
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="panel">
            <h2 className="panel-title">About this game</h2>
            {details.aboutHtml ? (
              <div
                className="about-html"
                dangerouslySetInnerHTML={{
                  __html: sanitizeAboutHtml(details.aboutHtml),
                }}
              />
            ) : (
              <p className="store-desc">{details.shortDescription}</p>
            )}
          </section>
        </div>

        <aside className="detail-side">
          <section className="panel side-card">
            <div className="side-card-head">
              <h3>
                Achievements
                {!loadingAch && achievements.length > 0 && (
                  <span className="side-count"> {achievements.length}</span>
                )}
              </h3>
            </div>

            {loadingAch ? (
              <p className="subtle">Loading achievements…</p>
            ) : achievements.length === 0 ? (
              <p className="subtle">No public achievements listed.</p>
            ) : (
              <>
                <div className="side-ach-list">
                  {displayedAch.map((ach) => (
                    <div key={ach.name} className="side-ach-row">
                      <div className="side-ach-icon">
                        <AchievementIcon
                          src={ach.iconUrl ?? ach.iconGrayUrl}
                          alt={ach.title}
                          locked={false}
                        />
                      </div>
                      <div className="side-ach-body">
                        <span className="side-ach-title">{ach.title}</span>
                        {ach.description && (
                          <span className="side-ach-desc">{ach.description}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {achievements.length > 5 && (
                  <button
                    type="button"
                    className="btn ghost small side-see-all"
                    onClick={() => setShowAllAch((v) => !v)}
                  >
                    {showAllAch
                      ? "Show fewer"
                      : `See all ${achievements.length} achievements`}
                  </button>
                )}
              </>
            )}
          </section>

          <section className="panel side-card">
            <h3 style={{ marginBottom: 12 }}>Details</h3>
            <dl className="info-dl">
              {details.developers.length > 0 && (
                <div>
                  <dt>Developer</dt>
                  <dd>{details.developers.join(", ")}</dd>
                </div>
              )}
              {details.publishers.length > 0 && (
                <div>
                  <dt>Publisher</dt>
                  <dd>{details.publishers.join(", ")}</dd>
                </div>
              )}
              {details.releaseDate && (
                <div>
                  <dt>Released</dt>
                  <dd>{details.releaseDate}</dd>
                </div>
              )}
            </dl>
            {details.genres.length > 0 && (
              <div className="chips" style={{ marginTop: 14, marginBottom: 0 }}>
                {details.genres.map((genre) => (
                  <span key={genre} className="chip">
                    {genre}
                  </span>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
