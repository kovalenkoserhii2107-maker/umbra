import type { Deps } from "./env";
import { firestore } from "./firestore";

/*
 * What the titles are about, for the assistant to read the person's ratings
 * against: genres, themes (TMDB keywords), directors or creators, kept per
 * account in users/{uid}/assistant/taste. Each call adds a few more titles
 * (TMDB is asked at most `budget` times), rated ones first, so the picture
 * fills in over time and stays cheap per call.
 */

export type Sig = { g: string[]; k: string[]; d: string[] };
export type Sigs = Record<string, Sig>;

export type TasteEntry = {
  type: "movie" | "tv";
  id: number;
  title: string;
  year: string;
  status: string;
  rating: number | null;
};

type Fetch = <T>(
  path: string,
  params: Record<string, string>,
  ttl: number,
) => Promise<T>;

const key = (e: { type: string; id: number }) => `${e.type}-${e.id}`;
const DOC = (uid: string) => ["users", uid, "assistant", "taste"];

export async function readSigs(
  deps: Deps,
  uid: string,
): Promise<{ sigs: Sigs; updateTime?: string }> {
  const doc = await firestore(deps).get(DOC(uid));
  const titles = (doc?.fields.titles ?? {}) as Record<string, Partial<Sig>>;
  const sigs: Sigs = {};
  for (const [k, v] of Object.entries(titles))
    sigs[k] = {
      g: Array.isArray(v?.g) ? v.g.map(String) : [],
      k: Array.isArray(v?.k) ? v.k.map(String) : [],
      d: Array.isArray(v?.d) ? v.d.map(String) : [],
    };
  return { sigs, updateTime: doc?.updateTime };
}

/** Adds what is missing for `entries` (most telling first), up to `budget` lookups. */
export async function enrich(
  deps: Deps,
  uid: string,
  entries: TasteEntry[],
  fetchTmdb: Fetch,
  budget = 20,
): Promise<Sigs> {
  const { sigs } = await readSigs(deps, uid);
  const order = (e: TasteEntry) =>
    e.rating !== null
      ? 0
      : e.status === "dropped"
        ? 1
        : e.status === "watched"
          ? 2
          : e.status === "watching"
            ? 3
            : 4;
  const missing = entries
    .filter((e) => !sigs[key(e)])
    .sort((a, b) => order(a) - order(b))
    .slice(0, budget);
  if (!missing.length) return sigs;
  type Detail = {
    genres?: Array<{ name: string }>;
    keywords?: {
      keywords?: Array<{ name: string }>;
      results?: Array<{ name: string }>;
    };
    credits?: { crew?: Array<{ name: string; job?: string }> };
    created_by?: Array<{ name: string }>;
  };
  const found = await Promise.all(
    missing.map(async (e) => {
      try {
        const d = await fetchTmdb<Detail>(
          `/${e.type}/${e.id}`,
          { append_to_response: "keywords,credits" },
          30 * 86400,
        );
        const sig: Sig = {
          g: (d.genres ?? []).map((x) => x.name).slice(0, 6),
          k: (d.keywords?.keywords ?? d.keywords?.results ?? [])
            .map((x) => x.name)
            .slice(0, 10),
          d: (e.type === "movie"
            ? (d.credits?.crew ?? []).filter((p) => p.job === "Director")
            : (d.created_by ?? [])
          )
            .map((p) => p.name)
            .slice(0, 2),
        };
        return [key(e), sig] as const;
      } catch {
        return null;
      }
    }),
  );
  let added = 0;
  for (const row of found)
    if (row) {
      sigs[row[0]] = row[1];
      added++;
    }
  if (added)
    await firestore(deps).set(DOC(uid), {
      titles: sigs,
      updatedAt: new Date(deps.now()),
    });
  return sigs;
}

type Stat = {
  name: string;
  titles: number;
  rated: number;
  average: number | null;
  versus_your_average: number | null;
  dropped: number;
};

function tally(
  entries: TasteEntry[],
  sigs: Sigs,
  pick: (s: Sig) => string[],
  mean: number,
) {
  const rows = new Map<
    string,
    { titles: number; sum: number; rated: number; dropped: number }
  >();
  for (const e of entries) {
    const s = sigs[key(e)];
    if (!s || e.status === "watchlist") continue;
    for (const name of new Set(pick(s))) {
      const r = rows.get(name) ?? { titles: 0, sum: 0, rated: 0, dropped: 0 };
      r.titles++;
      if (e.rating !== null) {
        r.sum += e.rating;
        r.rated++;
      }
      if (e.status === "dropped") r.dropped++;
      rows.set(name, r);
    }
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  return [...rows].map(([name, r]): Stat => {
    const average = r.rated ? round(r.sum / r.rated) : null;
    return {
      name,
      titles: r.titles,
      rated: r.rated,
      average,
      versus_your_average: average === null ? null : round(average - mean),
      dropped: r.dropped,
    };
  });
}

/** Weight of evidence: a difference backed by more ratings counts more. */
const strength = (s: Stat) =>
  (s.versus_your_average ?? 0) * Math.min(1, s.rated / 3) - s.dropped * 0.5;

/** Genres, themes, directors and decades the person rates above or below their own average. */
export function analyzeTaste(entries: TasteEntry[], sigs: Sigs) {
  const engaged = entries.filter((e) => e.status !== "watchlist");
  const rated = engaged.filter((e) => e.rating !== null);
  const mean = rated.length
    ? rated.reduce((s, e) => s + (e.rating ?? 0), 0) / rated.length
    : 0;
  const genres = tally(entries, sigs, (s) => s.g, mean).filter(
    (s) => s.titles >= 2,
  );
  const themes = tally(entries, sigs, (s) => s.k, mean).filter(
    (s) => s.rated >= 2 || s.dropped >= 2,
  );
  const directors = tally(entries, sigs, (s) => s.d, mean).filter(
    (s) => s.titles >= 2,
  );
  const decades = new Map<string, { n: number; sum: number; rated: number }>();
  for (const e of engaged) {
    const y = Number(e.year.slice(0, 4));
    if (!y) continue;
    const d = `${Math.floor(y / 10) * 10}s`;
    const r = decades.get(d) ?? { n: 0, sum: 0, rated: 0 };
    r.n++;
    if (e.rating !== null) {
      r.sum += e.rating;
      r.rated++;
    }
    decades.set(d, r);
  }
  const byStrength = (list: Stat[]) =>
    [...list].sort((a, b) => strength(b) - strength(a));
  return {
    your_average: Math.round(mean * 10) / 10,
    analyzed_titles: engaged.filter((e) => sigs[key(e)]).length,
    engaged_titles: engaged.length,
    genres: byStrength(genres).slice(0, 20),
    themes_loved: byStrength(themes)
      .filter((s) => strength(s) > 0)
      .slice(0, 20),
    themes_disliked: byStrength(themes)
      .reverse()
      .filter((s) => strength(s) < 0)
      .slice(0, 12),
    directors: byStrength(directors).slice(0, 15),
    decades: [...decades]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([decade, r]) => ({
        decade,
        titles: r.n,
        average: r.rated ? Math.round((r.sum / r.rated) * 10) / 10 : null,
      })),
  };
}
