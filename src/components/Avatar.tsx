import { useEffect, useState } from "react";
import { initials } from "../format";

interface AvatarProps {
  name: string;
  src?: string | null;
  accent: string;
  size?: "sm" | "md" | "xl";
  className?: string;
}

/** Circular profile avatar: the uploaded picture when there is one, otherwise initials. */
export default function Avatar({
  name,
  src,
  accent,
  size = "md",
  className = "",
}: AvatarProps) {
  // A removed or expired picture should not leave a broken image behind.
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  return (
    <span className={`avatar ${size} ${className}`} style={{ background: accent }}>
      {src && !broken ? (
        <img src={src} alt="" onError={() => setBroken(true)} />
      ) : (
        initials(name)
      )}
    </span>
  );
}
