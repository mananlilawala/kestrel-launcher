/** Rarity of an achievement, from Steam's global unlock percentage. */
export type RarityKey =
  | "mythic"
  | "legendary"
  | "epic"
  | "rare"
  | "uncommon"
  | "common"
  | "unknown";

export interface Rarity {
  key: RarityKey;
  label: string;
  points: number;
  /** Solid colour for the rarity chip. */
  color: string;
}

const TIERS: { key: RarityKey; label: string; max: number; points: number; color: string }[] = [
  { key: "mythic", label: "Mythic", max: 1, points: 100, color: "#f2b8ee" },
  { key: "legendary", label: "Legendary", max: 5, points: 75, color: "#f0a53a" },
  { key: "epic", label: "Epic", max: 15, points: 50, color: "#a074ff" },
  { key: "rare", label: "Rare", max: 30, points: 30, color: "#4d8df0" },
  { key: "uncommon", label: "Uncommon", max: 50, points: 15, color: "#3fbf95" },
  { key: "common", label: "Common", max: 100, points: 5, color: "#8b8b96" },
];

const UNKNOWN: Rarity = { key: "unknown", label: "Unknown", points: 5, color: "#8b8b96" };

export function rarityOf(percent: number | null | undefined): Rarity {
  if (percent == null || !Number.isFinite(percent) || percent <= 0) return UNKNOWN;
  const tier = TIERS.find((item) => percent <= item.max) ?? TIERS[TIERS.length - 1];
  return { key: tier.key, label: tier.label, points: tier.points, color: tier.color };
}

export function pointsOf(percent: number | null | undefined): number {
  return rarityOf(percent).points;
}

export function formatPoints(value: number): string {
  return value.toLocaleString();
}
