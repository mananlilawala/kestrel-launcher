import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { gradientFor, initials } from "../format";

/** Steam's resolved 600x900 art per App ID, batched into one store request. */
const steamPosterCache = new Map<number, string | null>();
const pendingPosters = new Map<number, Array<(url: string | null) => void>>();
let posterFlush: number | null = null;

async function flushPosterRequests() {
  const batch = Array.from(pendingPosters.keys());
  const waiters = new Map(pendingPosters);
  pendingPosters.clear();
  let resolved: Record<string, string> = {};
  try {
    resolved = await api.cataloguePosters(batch);
  } catch {
    resolved = {};
  }
  for (const appid of batch) {
    const url = resolved[String(appid)] ?? null;
    steamPosterCache.set(appid, url);
    for (const resolve of waiters.get(appid) ?? []) resolve(url);
  }
}

function requestSteamPoster(appid: number): Promise<string | null> {
  const cached = steamPosterCache.get(appid);
  if (cached !== undefined) return Promise.resolve(cached);
  return new Promise((resolve) => {
    const list = pendingPosters.get(appid) ?? [];
    list.push(resolve);
    pendingPosters.set(appid, list);
    if (posterFlush === null) {
      posterFlush = window.setTimeout(() => {
        posterFlush = null;
        void flushPosterRequests();
      }, 60);
    }
  });
}

/** Catalogue title lookups for games without a known App ID or working flat URL. */
const titleArtCache = new Map<string, string | null>();
const pendingTitleArt = new Map<string, Promise<string | null>>();

function requestTitleArt(title: string): Promise<string | null> {
  const key = title.trim().toLowerCase();
  if (!key) return Promise.resolve(null);
  const cached = titleArtCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const inflight = pendingTitleArt.get(key);
  if (inflight) return inflight;

  const task = api
    .searchCatalogue(title.trim(), null, 0, 3)
    .then((page) => {
      const exact = page.items.find(
        (item) => item.title.trim().toLowerCase() === key
      );
      const match = exact ?? page.items[0] ?? null;
      const url = match?.headerImage || match?.fallbackImage || null;
      titleArtCache.set(key, url);
      return url;
    })
    .catch(() => {
      titleArtCache.set(key, null);
      return null;
    })
    .finally(() => {
      pendingTitleArt.delete(key);
    });

  pendingTitleArt.set(key, task);
  return task;
}

/** SteamGridDB lookups, shared by every card and spaced out politely. */
const portraitCache = new Map<string, string | null>();
let portraitQueue: Promise<unknown> = Promise.resolve();

function queuePortrait(task: () => Promise<string | null>): Promise<string | null> {
  const run = portraitQueue
    .then(() => new Promise((resolve) => setTimeout(resolve, 200)))
    .then(task);
  portraitQueue = run.catch(() => undefined);
  return run;
}

interface CatalogueImageProps {
  title: string;
  appid?: number | null;
  sources: Array<string | null | undefined>;
  variant?: "cover" | "poster" | "hero";
  className?: string;
}

export function CatalogueImage({
  title,
  appid,
  sources,
  variant = "cover",
  className = "",
}: CatalogueImageProps) {
  const candidates = useMemo(() => {
    const list: string[] = [];
    const lowResFallbacks: string[] = [];
    const push = (url?: string | null) => {
      if (!url) return;
      if (url.includes("capsule_sm_120")) {
        if (!lowResFallbacks.includes(url)) lowResFallbacks.push(url);
        return;
      }
      if (!list.includes(url)) list.push(url);
    };

    const pushSteam = (file: string, appidValue: number) => {
      push(
        `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appidValue}/${file}`
      );
      push(`https://cdn.cloudflare.steamstatic.com/steam/apps/${appidValue}/${file}`);
    };

    const provided = sources.filter(Boolean) as string[];
    // Steam's current asset URLs (hashed store_item_assets paths) are the only
    // ones that exist for modern titles, so try those before the legacy paths.
    const assetFirst = provided.some((url) => url.includes("store_item_assets"));

    if (appid) {
      if (variant === "poster") {
        // The hashed 600x900 capsule from Steam's store API is injected as the
        // first candidate by the component. These flat guesses only rescue very
        // old titles, so they sit after the caller's own art.
        for (const url of provided) push(url);
        pushSteam("library_600x900.jpg", appid);
        pushSteam("library_600x900_2x.jpg", appid);
        pushSteam("header.jpg", appid);
        pushSteam("capsule_616x353.jpg", appid);
        pushSteam("capsule_231x87.jpg", appid);
      } else if (variant === "hero") {
        if (assetFirst) for (const url of provided) push(url);
        pushSteam("library_hero.jpg", appid);
        if (!assetFirst) for (const url of provided) push(url);
      } else {
        for (const url of provided) push(url);
        pushSteam("header.jpg", appid);
      }
      pushSteam("capsule_616x353.jpg", appid);
    } else {
      for (const url of provided) push(url);
    }

    for (const url of lowResFallbacks) {
      if (!list.includes(url)) list.push(url);
    }

    return list;
  }, [appid, sources, variant]);

  const [sgdb, setSgdb] = useState<string | null>(null);
  const [steamPoster, setSteamPoster] = useState<string | null>(null);
  const [steamChecked, setSteamChecked] = useState(false);
  const [catalogueArt, setCatalogueArt] = useState<string | null>(null);
  const [catalogueChecked, setCatalogueChecked] = useState(false);

  // Ask Steam's store API for the real portrait capsule before falling back.
  useEffect(() => {
    setSteamPoster(null);
    setCatalogueArt(null);
    setCatalogueChecked(false);
    if (variant !== "poster" || !appid) {
      setSteamChecked(variant !== "poster");
      return;
    }
    setSteamChecked(false);
    let cancelled = false;
    void requestSteamPoster(appid).then((url) => {
      if (cancelled) return;
      if (url) setSteamPoster(url);
      setSteamChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [variant, appid, title]);

  const all = [
    ...(sgdb ? [sgdb] : []),
    ...(steamPoster ? [steamPoster] : []),
    ...(catalogueArt ? [catalogueArt] : []),
    ...candidates,
  ];
  const candidatesKey = all.join("|");
  const prevKeyRef = useRef(candidatesKey);
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [wide, setWide] = useState(false);

  useEffect(() => {
    if (prevKeyRef.current !== candidatesKey) {
      prevKeyRef.current = candidatesKey;
      setIndex(0);
      setLoaded(false);
      setWide(false);
    }
  }, [candidatesKey]);

  // Only once we know Steam had no portrait art do we ask SteamGridDB for one.
  useEffect(() => {
    if (!wide || sgdb || !steamChecked) return;
    const cacheKey = appid ? `steam:${appid}` : `title:${title.trim().toLowerCase()}`;
    if (portraitCache.has(cacheKey)) {
      const hit = portraitCache.get(cacheKey) ?? null;
      if (hit) setSgdb(hit);
      return;
    }
    let cancelled = false;
    void queuePortrait(() => api.sgdbPortrait(appid ?? null, title))
      .then((url) => {
        portraitCache.set(cacheKey, url);
        if (!cancelled && url) setSgdb(url);
      })
      .catch(() => {
        portraitCache.set(cacheKey, null);
      });
    return () => {
      cancelled = true;
    };
  }, [wide, sgdb, steamChecked, appid, title]);

  const currentSrc = all[index] ?? null;

  // If no candidate URL existed or every candidate 404'd, resolve artwork via
  // Steam's store poster API (for appids) or the catalogue search (by title).
  useEffect(() => {
    if (currentSrc !== null || catalogueChecked) return;
    let cancelled = false;

    async function resolveFallback() {
      if (appid && !steamPoster) {
        const poster = await requestSteamPoster(appid);
        if (cancelled) return;
        setSteamChecked(true);
        if (poster) {
          setSteamPoster(poster);
          return;
        }
      }

      const art = await requestTitleArt(title);
      if (cancelled) return;
      setCatalogueChecked(true);
      if (art) setCatalogueArt(art);
    }

    void resolveFallback();
    return () => {
      cancelled = true;
    };
  }, [currentSrc, catalogueChecked, appid, steamPoster, title]);

  // Game has no portrait art: a 16:9 header would be cropped into a hard slice,
  // so show the whole image over a dimmed, cover-scaled copy of itself.
  const fillStyle =
    wide && currentSrc
      ? {
          backgroundImage: `linear-gradient(180deg, rgba(8, 8, 10, 0.74), rgba(8, 8, 10, 0.88)), url("${currentSrc}")`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          backgroundRepeat: "no-repeat",
        }
      : null;

  return (
    <div
      className={`cat-img-wrap ${className}`}
      style={{ background: gradientFor(title), ...(fillStyle ?? {}) }}
    >
      <span className="cat-img-initials" aria-hidden="true">
        {initials(title)}
      </span>
      {currentSrc && (
        <img
          key={currentSrc}
          ref={(img) => {
            // Cached images can finish before React's onLoad listener attaches.
            if (img?.complete && img.naturalWidth > 0 && !loaded) {
              setWide(img.naturalWidth / img.naturalHeight > 1.15);
              setLoaded(true);
            }
          }}
          src={currentSrc}
          alt={title}
          loading="lazy"
          decoding="async"
          className={`cat-img${loaded ? " cat-img--loaded" : ""}${wide ? " cat-img--wide" : ""}`}
          onLoad={(event) => {
            const img = event.currentTarget;
            setWide(img.naturalWidth > 0 && img.naturalWidth / img.naturalHeight > 1.15);
            setLoaded(true);
          }}
          onError={() => {
            setLoaded(false);
            setWide(false);
            if (index + 1 < all.length) {
              setIndex((i) => i + 1);
            } else {
              setIndex(all.length);
            }
          }}
        />
      )}
      {currentSrc && !loaded && (
        <span className="cat-img-skeleton" aria-hidden="true" />
      )}
    </div>
  );
}
