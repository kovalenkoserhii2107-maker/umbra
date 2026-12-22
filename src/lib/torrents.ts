import type { QualityGroup, Release } from "./api";
import { plural } from "./format";

/** Plain words for releases on the trackers (components/Releases). */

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
  q === 2160 ? "4K" : q ? `${q}p` : "Нижча";

export function sizeLabel(bytes: number) {
  if (!bytes) return "";
  const gb = bytes / 1024 ** 3;
  return gb >= 1
    ? `${gb.toFixed(gb >= 10 ? 0 : 1)} ГБ`
    : `${Math.round(bytes / 1024 ** 2)} МБ`;
}

/** "12–64 ГБ", or one size when they are the same. */
export function sizeRange(min: number, max: number) {
  const [a, b] = [sizeLabel(min), sizeLabel(max)];
  if (!a || a === b) return b;
  const unit = b.split(" ")[1];
  return a.endsWith(unit) ? `${a.split(" ")[0]}–${b}` : `${a} – ${b}`;
}

export type Speed = { label: string; level: 0 | 1 | 2 | 3 };

/** How it will load, by how many share it. */
export function speedOf(seeders: number): Speed {
  if (seeders >= 20) return { label: "швидко", level: 3 };
  if (seeders >= 5) return { label: "нормально", level: 2 };
  if (seeders > 0) return { label: "повільно", level: 1 };
  return { label: "ніхто не роздає", level: 0 };
}

/** "24 роздають". */
export const sharing = (seeders: number) =>
  `${seeders} ${plural(seeders, "роздає", "роздають", "роздають")}`;

/** The languages of a line, the most wanted first. */
export function groupVoices(
  g: Pick<QualityGroup, "ukrainian" | "dubbed" | "voiced">,
) {
  const list = [
    g.ukrainian ? "Українська" : null,
    g.dubbed ? "Дубляж" : null,
  ].filter((x): x is string => x !== null);
  // Other voice-overs matter only when there is nothing better.
  return list.length ? list : g.voiced ? ["Закадрова озвучка"] : [];
}

export function releaseVoices(r: Release) {
  return groupVoices({
    ukrainian: r.voices.includes("Українська"),
    dubbed: r.voices.includes("Дубляж"),
    voiced: r.voices.length > 0,
  });
}

/**
 * The one to take: well shared first, then the best picture, then a proper
 * voice-over, then the most shared. Camera copies are never advised.
 */
export function bestPick(releases: Release[]): Release | null {
  const good = releases.filter((r) => r.seeders > 0 && r.source !== "cam");
  if (!good.length) return null;
  const score = (r: Release) => [
    Math.min(speedOf(r.seeders).level, 2),
    r.quality ?? 0,
    releaseVoices(r).some((v) => v !== "Закадрова озвучка") ? 1 : 0,
    r.seeders,
  ];
  return good.reduce((a, b) => {
    const [x, y] = [score(a), score(b)];
    const i = x.findIndex((v, n) => v !== y[n]);
    return i >= 0 && y[i] > x[i] ? b : a;
  });
}

/** The releases of one line of the card, most seeded first. */
export const ofQuality = (releases: Release[], quality: number | null) =>
  releases
    .filter((r) => ((r.quality ?? 0) >= 720 ? r.quality : null) === quality)
    .sort((a, b) => b.seeders - a.seeders);
