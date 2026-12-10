export function formatPlaytime(seconds: number): string {
  if (!seconds || seconds <= 0) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours >= 100) return `${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${Math.max(1, Math.floor(seconds))}s`;
}

export function formatHours(seconds: number): string {
  if (!seconds) return "0";
  const hours = seconds / 3600;
  if (hours >= 10) return Math.round(hours).toString();
  if (hours >= 1) return hours.toFixed(1);
  return (seconds / 60).toFixed(0) + "m";
}

export function formatDate(timestamp: number | null | undefined): string {
  if (!timestamp) return "Never";
  const date = new Date(timestamp * 1000);
  const now = Date.now();
  const diff = now - date.getTime();
  const day = 86_400_000;
  if (diff < 60_000) return "Just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < day) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < day * 2) return "Yesterday";
  if (diff < day * 7) return `${Math.floor(diff / day)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function initials(title: string): string {
  const words = title.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function hueFor(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) % 360;
  }
  return hash;
}

/** A flat placeholder colour for art that has not loaded yet. */
export function gradientFor(text: string): string {
  const hue = hueFor(text);
  return `hsl(${hue} 26% 13%)`;
}
