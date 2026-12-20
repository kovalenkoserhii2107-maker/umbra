import type { Release } from "./api";

/** Labels and grouping for releases on the trackers (components/Releases). */

export const SOURCE_LABEL: Record<NonNullable<Release["source"]>, string> = {
  remux: "Remux",
  bluray: "Blu-ray",
  bdrip: "BDRip",
  "web-dl": "WEB-DL",
  webrip: "WEBRip",
  hdtv: "HDTV",
  dvd: "DVD",
  cam: "Екранка",
};

export const qualityLabel = (q: number | null) =>
  q === 2160 ? "4K" : q ? `${q}p` : "Інше";

export function sizeLabel(bytes: number) {
  if (!bytes) return "";
  const gb = bytes / 1024 ** 3;
  return gb >= 1
    ? `${gb.toFixed(gb >= 10 ? 0 : 1)} ГБ`
    : `${Math.round(bytes / 1024 ** 2)} МБ`;
}

/** Releases by quality, best first; within a group, most seeded first. */
export function groupReleases(releases: Release[]) {
  const groups = new Map<number, Release[]>();
  for (const r of releases) {
    const k = r.quality ?? 0;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups]
    .sort((a, b) => b[0] - a[0])
    .map(([q, list]) => ({
      quality: q || null,
      releases: [...list].sort((a, b) => b.seeders - a.seeders),
    }));
}
