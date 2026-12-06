import { useEffect, useState } from "react";

const MAX_PRELOADED_ICONS = 64;
const preloadedIcons = new Map<string, HTMLImageElement>();

const preloadAchievementIcon = (src: string) => {
  if (!src || preloadedIcons.has(src)) return;

  const image = new Image();
  image.decoding = "async";
  image.src = src;
  preloadedIcons.set(src, image);

  if (preloadedIcons.size > MAX_PRELOADED_ICONS) {
    const oldest = preloadedIcons.keys().next().value;
    if (oldest !== undefined) preloadedIcons.delete(oldest);
  }
};

const isIconPreloaded = (src: string) => {
  const image = preloadedIcons.get(src);
  return Boolean(image?.complete && image.naturalWidth > 0);
};

export function AchievementIconPreload({ src }: Readonly<{ src: string | null }>) {
  useEffect(() => {
    if (src) preloadAchievementIcon(src);
  }, [src]);

  return null;
}

interface AchievementIconProps {
  src: string | null;
  alt: string;
  locked: boolean;
}

export function AchievementIcon({
  src,
  alt,
  locked,
}: Readonly<AchievementIconProps>) {
  const [settledSrc, setSettledSrc] = useState<string | null>(() =>
    src && isIconPreloaded(src) ? src : null
  );
  const [failed, setFailed] = useState(false);

  const isSettled = Boolean(src && settledSrc === src);

  const settle = () => {
    if (src) setSettledSrc(src);
  };

  if (!src || failed) {
    return <div className="ach-icon-fallback" aria-hidden="true">★</div>;
  }

  return (
    <>
      <img
        ref={(image) => {
          if (image?.complete && image.naturalWidth > 0) settle();
        }}
        className={`ach-icon-image${locked ? " ach-icon-image--locked" : ""}${isSettled ? " ach-icon-image--loaded" : ""}`}
        src={src}
        alt={alt}
        loading={isSettled ? "eager" : "lazy"}
        decoding="async"
        onLoad={settle}
        onError={() => {
          setFailed(true);
          settle();
        }}
      />
      {!isSettled && <span className="ach-icon-skeleton" aria-hidden="true" />}
    </>
  );
}
