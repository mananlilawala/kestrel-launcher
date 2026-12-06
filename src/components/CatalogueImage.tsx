import { useEffect, useMemo, useRef, useState } from "react";
import { gradientFor, initials } from "../format";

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
        // Steam's portrait library art fits the tall card far better than a header.
        // Older titles predate library art, so fall back through header + capsule.
        if (assetFirst) for (const url of provided) push(url);
        pushSteam("library_600x900.jpg", appid);
        pushSteam("library_600x900_2x.jpg", appid);
        if (!assetFirst) for (const url of provided) push(url);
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

  const candidatesKey = candidates.join("|");
  const prevKeyRef = useRef(candidatesKey);
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (prevKeyRef.current !== candidatesKey) {
      prevKeyRef.current = candidatesKey;
      setIndex(0);
      setLoaded(false);
    }
  }, [candidatesKey]);

  const currentSrc = candidates[index] ?? null;

  return (
    <div
      className={`cat-img-wrap ${className}`}
      style={{ background: gradientFor(title) }}
    >
      <span className="cat-img-initials" aria-hidden="true">
        {initials(title)}
      </span>
      {currentSrc && (
        <img
          key={currentSrc}
          ref={(img) => {
            if (img?.complete && img.naturalWidth > 0 && !loaded) {
              setLoaded(true);
            }
          }}
          src={currentSrc}
          alt={title}
          loading="lazy"
          decoding="async"
          className={`cat-img${loaded ? " cat-img--loaded" : ""}`}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            if (index + 1 < candidates.length) {
              setIndex((i) => i + 1);
            } else {
              setIndex(candidates.length);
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
