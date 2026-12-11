import { useEffect, useRef } from "react";
import Hls from "hls.js";

interface TrailerVideoProps {
  src: string;
  poster?: string;
  className?: string;
}

export function TrailerVideo({ src, poster, className }: TrailerVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    video.muted = true;
    const tryPlay = () => {
      void video.play().catch(() => undefined);
    };

    const isHls = src.includes(".m3u8");
    if (!isHls) {
      video.src = src;
      tryPlay();
      return;
    }

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      tryPlay();
      return;
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        autoStartLoad: false,
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: 100_000_000,
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        if (data.levels.length > 0) {
          let best = 0;
          let bestScore = -1;
          data.levels.forEach((lvl, idx) => {
            const score = (lvl.height || 0) * 100_000_000 + (lvl.bitrate || 0);
            if (score > bestScore) {
              bestScore = score;
              best = idx;
            }
          });
          hls.startLevel = best;
          hls.currentLevel = best;
          hls.loadLevel = best;
          hls.nextLevel = best;
        }
        hls.startLoad(0);
        tryPlay();
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      return () => {
        hls.destroy();
      };
    }

    video.src = src;
    tryPlay();
  }, [src]);

  const isHls = src.includes(".m3u8");

  return (
    <video
      ref={videoRef}
      poster={isHls ? undefined : poster}
      controls
      autoPlay
      muted
      playsInline
      className={className}
    />
  );
}
