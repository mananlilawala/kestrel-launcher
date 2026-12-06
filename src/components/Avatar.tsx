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
  return (
    <span className={`avatar ${size} ${className}`} style={{ background: accent }}>
      {src ? <img src={src} alt="" /> : initials(name)}
    </span>
  );
}
