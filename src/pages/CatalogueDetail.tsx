import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type {
  CatalogueGameDetails,
  FpsEstimate,
  Game,
  HltbTimes,
  HydraAchievementDef,
} from "../types";
import { AchievementIcon } from "../components/AchievementIcon";
import { CatalogueImage } from "../components/CatalogueImage";
import { DetailSkeleton } from "../components/DetailSkeleton";
import { DownloadOptionsModal } from "../components/DownloadOptionsModal";
import { TrailerVideo } from "../components/TrailerVideo";

const RESOLUTIONS = [
  { key: "720p", label: "720p", scale: 1.45 },
  { key: "1080p", label: "1080p", scale: 1 },
  { key: "1440p", label: "1440p", scale: 0.66 },
  { key: "4k", label: "4K", scale: 0.36 },
] as const;

type ResolutionKey = (typeof RESOLUTIONS)[number]["key"];

function formatHours(value: number | null): string {
  if (value === null) return "—";
  if (value < 1) return "Less than an hour";
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return rounded === 1 ? "1 hour" : `${rounded} hours`;
}

interface CatalogueDetailProps {
  appid: number;
  libraryGames: Game[];
  onBack: () => void;
  onOpenLibraryGame: (id: number) => void;
  onOpenDownloads?: () => void;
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
  onOpenDownloads,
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
  const [playtimes, setPlaytimes] = useState<HltbTimes | null>(null);
  const [fps, setFps] = useState<FpsEstimate | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [resolution, setResolution] = useState<ResolutionKey>("1080p");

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

  const detTitle = details?.title ?? "";
  useEffect(() => {
    if (!detTitle) return;
    let alive = true;
    setPlaytimes(null);
    api
      .howLongToBeat(detTitle)
      .then((res) => {
        if (alive) setPlaytimes(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [detTitle]);

  useEffect(() => {
    let alive = true;
    setFps(null);
    setDetecting(true);
    api
      .estimateFps(appid)
      .then((res) => {
        if (alive) setFps(res);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setDetecting(false);
      });
    return () => {
      alive = false;
    };
  }, [appid]);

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
    return <DetailSkeleton onBack={onBack} backLabel="Back" />;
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
      <section className="ak-detail-hero ak-detail-hero--bleed">
        <div className="ak-detail-hero-bg">
          <CatalogueImage
            title={details.title}
            appid={details.appid}
            variant="hero"
            sources={[details.heroImage, details.backgroundImage, details.headerImage]}
          />
        </div>
        <div className="ak-detail-hero-scrim" />

        <div className="ak-detail-top">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className="ak-btn sm" onClick={onBack}>
              ← Back
            </button>
            <span className={`ak-pill ${existingGame ? "ak-pill--ok" : "ak-pill--red"}`}>
              {existingGame ? "• In Library" : "• Catalogue"}
            </span>
          </div>

          <div className="ak-detail-stats">
            <div className="ak-detail-stat">
              <span className="ak-detail-stat-k">Release</span>
              <span className="ak-detail-stat-v">{details.releaseDate || "TBA"}</span>
            </div>
            <div className="ak-detail-stat">
              <span className="ak-detail-stat-k">Developer</span>
              <span className="ak-detail-stat-v">{details.developers[0] ?? "—"}</span>
            </div>
            <div className="ak-detail-stat">
              <span className="ak-detail-stat-k">Achievements</span>
              <span className="ak-detail-stat-v">{achievements.length}</span>
            </div>
            <div className="ak-detail-stat">
              <span className="ak-detail-stat-k">Steam App</span>
              <span className="ak-detail-stat-v">#{details.appid}</span>
            </div>
          </div>
        </div>

        <div className="ak-detail-bottom">
          <div>
            <h1 className="ak-hero-title" style={{ marginBottom: 6 }}>
              {details.title}
            </h1>
            {details.genres.length > 0 && (
              <span className="subtle" style={{ fontSize: 13 }}>
                {details.genres.slice(0, 4).join(" · ")}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {existingGame ? (
              <>
                {!existingGame.exePath.startsWith("catalogue://") && (
                  <button
                    type="button"
                    className="ak-btn primary lg"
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
                  className="ak-btn lg"
                  onClick={() => onOpenLibraryGame(existingGame.id)}
                >
                  Open in Library
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ak-btn primary lg"
                  onClick={addWithoutExe}
                >
                  + Add to Library
                </button>
                <button
                  type="button"
                  className="ak-btn lg"
                  onClick={() => setShowDownloads(true)}
                >
                  Download options
                </button>
                <button
                  type="button"
                  className="ak-btn"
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
        onStarted={onOpenDownloads}
        notify={notify}
      />

      <div className="detail-grid">
        <div className="detail-main">
          {mediaItems.length > 0 && (
            <section className="panel media-panel">
              <div className="media-stage">
                {activeMedia?.kind === "video" ? (
                  <TrailerVideo
                    key={activeMedia.url}
                    src={activeMedia.url}
                    poster={activeMedia.thumb}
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
          {details.pcRequirements && (details.pcRequirements.minimum || details.pcRequirements.recommended) && (
            <section className="panel">
              <h2 className="panel-title">System requirements</h2>
              <div className="req-grid">
                {details.pcRequirements.minimum && (
                  <div className="req-box">
                    <span className="req-label">Minimum</span>
                    <p>{details.pcRequirements.minimum}</p>
                  </div>
                )}
                {details.pcRequirements.recommended && (
                  <div className="req-box">
                    <span className="req-label">Recommended</span>
                    <p>{details.pcRequirements.recommended}</p>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        <aside className="detail-side">
          {details.controllerSupport && (
            <section className="panel side-card">
              <div className="side-card-head">
                <h3>Controller support</h3>
              </div>
              <div className="controller-badge">
                <span
                  className={`controller-dot ${
                    details.controllerSupport === "full" ? "is-full" : "is-partial"
                  }`}
                />
                <span>
                  {details.controllerSupport === "full" ? "Full support" : "Partial support"}
                </span>
              </div>
              <p className="subtle tiny" style={{ margin: "6px 0 0" }}>
                {details.controllerSupport === "full"
                  ? "Playable start-to-finish with an Xbox or PlayStation controller."
                  : "Menus or launchers may still need a mouse."}
              </p>
            </section>
          )}

          {playtimes &&
            (playtimes.main !== null ||
              playtimes.mainPlus !== null ||
              playtimes.completionist !== null) && (
              <section className="panel side-card">
                <div className="side-card-head">
                  <h3>How long to beat</h3>
                </div>
                <div className="hltb-grid">
                  <div className="hltb-cell">
                    <span>Main Story</span>
                    <strong>{formatHours(playtimes.main)}</strong>
                  </div>
                  <div className="hltb-cell">
                    <span>Main + Sides</span>
                    <strong>{formatHours(playtimes.mainPlus)}</strong>
                  </div>
                  <div className="hltb-cell">
                    <span>Completionist</span>
                    <strong>{formatHours(playtimes.completionist)}</strong>
                  </div>
                </div>
              </section>
            )}

          {fps && (
            <section className="panel side-card">
              <div className="side-card-head">
                <h3>Performance estimate</h3>
              </div>
              {(() => {
                const scale = RESOLUTIONS.find((r) => r.key === resolution)?.scale ?? 1;
                const estMin = Math.max(15, Math.round(fps.fpsMin * scale));
                const estMax = Math.max(estMin + 5, Math.round(fps.fpsMax * scale));
                const mid = (estMin + estMax) / 2;
                const resVerdict =
                  fps.device.gpuScore <= 22 && fps.demandScore > 40
                    ? "Integrated GPU · Low only"
                    : mid >= 90
                      ? "Runs great (High/Ultra)"
                      : mid >= 60
                        ? "Smooth 60+ FPS (High)"
                        : mid >= 45
                          ? "Playable (Medium)"
                          : mid >= 30
                            ? "30+ FPS (Low)"
                            : "Below target";
                return (
                  <>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
                      <div style={{ fontSize: 24, fontWeight: 700, color: "#fff", lineHeight: 1 }}>
                        {estMin}–{estMax} FPS
                      </div>
                      <span className={`ak-pill ${mid >= 60 ? "ak-pill--ok" : "ak-pill--red"}`}>
                        {resVerdict}
                      </span>
                    </div>
                    <div className="ak-chips" style={{ marginBottom: 8 }}>
                      {RESOLUTIONS.map((r) => (
                        <button
                          key={r.key}
                          type="button"
                          className={`ak-chip ${resolution === r.key ? "active" : ""}`}
                          style={{ height: 26, padding: "0 9px", fontSize: 11 }}
                          onClick={() => setResolution(r.key)}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                    <p className="subtle tiny" style={{ margin: "0 0 4px" }}>
                      {fps.device.gpu} ·{" "}
                      {fps.device.vramMb >= 1024
                        ? `${Math.round(fps.device.vramMb / 1024)} GB VRAM`
                        : `${fps.device.vramMb} MB VRAM`}{" "}
                      · {fps.device.ramGb} GB RAM
                    </p>
                    <p className="subtle tiny" style={{ margin: 0, opacity: 0.8 }}>
                      {fps.recommendedGpu
                        ? `Spec-based estimate vs game's recommended ${fps.recommendedGpu}.`
                        : fps.note}
                    </p>
                  </>
                );
              })()}
            </section>
          )}
          {!fps && detecting && (
            <section className="panel side-card">
              <p className="subtle tiny" style={{ margin: 0 }}>Estimating performance for your PC…</p>
            </section>
          )}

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
