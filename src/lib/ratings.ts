import { readStorage, writeStorage } from "./storage";
import { requestJson } from "./http";
import { tmdb, type MediaType } from "./tmdb";
import { fetchOmdbScores } from "./omdb";

type Entry = {
  imdb?: string;
  tmdb?: number;
  imdbId?: string;
  at?: number;
  /** When IMDb was asked and had no score: not asked again for a while. */
  none?: number;
};
type Cache = Record<string, Entry>;

const CACHE_KEY = "umbra.ratings";
const MAX_ENTRIES = 2_500;
const FRESH = 24 * 3600_000;
const NONE_FOR = 12 * 3600_000;
const WRITE_AFTER = 800;
const listeners = new Set<() => void>();
const keyedListeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, Promise<string | null>>();

/**
 * Every poster reads its rating on each render, so the cache lives in memory
 * and goes to storage a moment after the last change: with thousands of
 * titles, reading or writing the whole of it per poster stalls a TV.
 */
let memory: Cache | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function parseCache(raw: string | null): Cache {
  try {
    const value = JSON.parse(raw || "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Cache)
      : {};
  } catch {
    return {};
  }
}

function readCache(): Cache {
  memory ??= parseCache(readStorage(CACHE_KEY));
  return memory;
}

function saveNow() {
  if (writeTimer === null) return;
  clearTimeout(writeTimer);
  writeTimer = null;
  // Another tab may have saved its own titles since: keep the newer of each.
  const all = readCache();
  for (const [key, entry] of Object.entries(parseCache(readStorage(CACHE_KEY))))
    if ((entry?.at ?? 0) > (all[key]?.at ?? -1)) all[key] = entry;
  const keys = Object.keys(all);
  if (keys.length > MAX_ENTRIES)
    keys
      .sort((a, b) => (all[a]?.at || 0) - (all[b]?.at || 0))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete all[k]);
  writeStorage(CACHE_KEY, JSON.stringify(all));
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveNow();
  });
  window.addEventListener("pagehide", saveNow);
}

function keyOf(type: MediaType, id: number) {
  return `${type}:${id}`;
}

export function subscribeRatings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeRating(
  type: MediaType,
  id: number,
  listener: () => void,
) {
  const key = keyOf(type, id);
  let set = keyedListeners.get(key);
  if (!set) {
    set = new Set();
    keyedListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) keyedListeners.delete(key);
  };
}

function notify(key: string) {
  keyedListeners.get(key)?.forEach((fn) => fn());
  listeners.forEach((fn) => fn());
}

export function cachedRating(type: MediaType, id: number): Entry {
  return readCache()[keyOf(type, id)] || {};
}

export function rememberRating(type: MediaType, id: number, patch: Entry) {
  const key = keyOf(type, id);
  const all = readCache();
  all[key] = { ...all[key], ...patch, at: Date.now() };
  writeTimer ??= setTimeout(saveNow, WRITE_AFTER);
  notify(key);
}

function formatScore(value: number | string) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toFixed(1);
}

export async function fetchImdbRating(
  imdbId?: string | null,
): Promise<string | null> {
  if (!imdbId) return null;
  const map = await fetchImdbRatings([imdbId]);
  return map[imdbId] || null;
}

export async function fetchImdbRatings(
  ids: string[],
): Promise<Record<string, string>> {
  return (await askRatings(ids)).scores;
}

/** Scores by IMDb id, and which ids got an answer at all. */
async function askRatings(ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  const scores: Record<string, string> = {};
  const answered = new Set<string>();
  for (let i = 0; i < unique.length; i += 80) {
    const chunk = unique.slice(i, i + 80);
    const qs = chunk.map((id) => `id=${encodeURIComponent(id)}`).join("&");
    try {
      const data = await requestJson<
        Array<{ imdbId?: string; rating?: number | null }>
      >(`https://api.agregarr.org/api/ratings?${qs}`, 3600_000, {
        priority: "low",
      });
      const rows = Array.isArray(data) ? data : [data];
      chunk.forEach((id) => answered.add(id));
      rows.forEach((row) => {
        const score = formatScore(row?.rating ?? "");
        if (row?.imdbId && score) scores[row.imdbId] = score;
      });
    } catch {
      /* ignore chunk */
    }
  }
  return { scores, answered };
}

type Asked = { score: string | null; answered: boolean };
let waiting: Map<string, Array<(r: Asked) => void>> | null = null;

/** Posters come on screen together: their ratings go in one request. */
function askTogether(imdbId: string): Promise<Asked> {
  return new Promise((resolve) => {
    if (!waiting) {
      const batch = new Map<string, Array<(r: Asked) => void>>();
      waiting = batch;
      setTimeout(() => {
        waiting = null;
        void askRatings([...batch.keys()]).then(({ scores, answered }) => {
          for (const [id, done] of batch)
            for (const fn of done)
              fn({ score: scores[id] ?? null, answered: answered.has(id) });
        });
      }, 60);
    }
    waiting.set(imdbId, [...(waiting.get(imdbId) ?? []), resolve]);
  });
}

export async function ensureImdbRating(
  type: MediaType,
  id: number,
): Promise<string | null> {
  const existing = cachedRating(type, id);
  if (existing.imdb && Date.now() - (existing.at || 0) < FRESH)
    return existing.imdb;
  if (!existing.imdb && Date.now() - (existing.none ?? 0) < NONE_FOR)
    return null;
  const key = keyOf(type, id);
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async () => {
    let imdbId = existing.imdbId;
    if (!imdbId) {
      try {
        const ids = await tmdb.externalIds(type, id);
        imdbId = ids.imdb_id || undefined;
      } catch {
        return null;
      }
      if (!imdbId) {
        rememberRating(type, id, { none: Date.now() });
        return null;
      }
    }
    const { score, answered } = await askTogether(imdbId);
    if (score) rememberRating(type, id, { imdb: score, imdbId });
    else if (answered && !existing.imdb)
      rememberRating(type, id, { imdbId, none: Date.now() });
    return score;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

// Rotten Tomatoes and Metacritic have no public browser APIs; Wikidata keeps
// their published scores keyed by IMDb ID and answers cross-origin requests.
const WIKIDATA = "http://www.wikidata.org/entity/";
const ROTTEN_TOMATOES = "Q105584";
const TOMATOMETER = "Q108403393";
const METACRITIC = "Q150248";

export type CriticScores = {
  /** Tomatometer, percent of positive critic reviews. */
  tomatometer: number | null;
  /** Rotten Tomatoes path such as "m/the_shawshank_redemption". */
  rottenTomatoesId: string | null;
  /** Metascore 0–100, the critic score IMDb shows on its critic reviews. */
  metascore: number | null;
};

type SparqlValue = { value: string };
type SparqlRow = Partial<
  Record<"rt" | "by" | "score" | "method" | "date", SparqlValue>
>;

function latest<T>(rows: Array<{ value: T; date: string }>): T | null {
  if (!rows.length) return null;
  return [...rows].sort((a, b) => b.date.localeCompare(a.date))[0].value;
}

export function parseCriticScores(json: unknown): CriticScores {
  const rows =
    (json as { results?: { bindings?: SparqlRow[] } })?.results?.bindings ?? [];
  const tomatometer: Array<{ value: number; date: string }> = [];
  const metascore: Array<{ value: number; date: string }> = [];
  let rottenTomatoesId: string | null = null;
  for (const row of rows) {
    const rt = row.rt?.value;
    if (rt && /^(m|tv)\/[\w-]+(\/[\w-]+)*$/.test(rt)) rottenTomatoesId = rt;
    const by = row.by?.value.replace(WIKIDATA, "");
    const raw = row.score?.value.trim() ?? "";
    const method = row.method?.value.replace(WIKIDATA, "");
    const date = row.date?.value ?? "";
    if (by === ROTTEN_TOMATOES) {
      // Other determination methods are audience scores or average ratings.
      const match = raw.match(/^(\d{1,3})\s*%$/);
      if (match && (!method || method === TOMATOMETER)) {
        const value = Number(match[1]);
        if (value <= 100) tomatometer.push({ value, date });
      }
    } else if (by === METACRITIC) {
      // Metascores are published out of 100; "/10" values are user scores.
      const match = raw.match(/^(\d{1,3})(?:\s*\/\s*100)?$/);
      if (match) {
        const value = Number(match[1]);
        if (value <= 100) metascore.push({ value, date });
      }
    }
  }
  return {
    tomatometer: latest(tomatometer),
    rottenTomatoesId,
    metascore: latest(metascore),
  };
}

/** OMDb first (fresh, needs a key), Wikidata for whatever OMDb lacks. */
export async function fetchCriticScores(
  imdbId?: string | null,
): Promise<CriticScores> {
  if (!imdbId || !/^tt\d+$/.test(imdbId))
    return { tomatometer: null, rottenTomatoesId: null, metascore: null };
  const [omdb, wiki] = await Promise.all([
    fetchOmdbScores(imdbId),
    fetchWikidataScores(imdbId),
  ]);
  const fromUrl = omdb?.rottenTomatoesUrl?.replace(
    /^https:\/\/www\.rottentomatoes\.com\//,
    "",
  );
  return {
    tomatometer: omdb?.tomatometer ?? wiki.tomatometer,
    metascore: omdb?.metascore ?? wiki.metascore,
    rottenTomatoesId: wiki.rottenTomatoesId || fromUrl || null,
  };
}

async function fetchWikidataScores(
  imdbId?: string | null,
): Promise<CriticScores> {
  const empty = { tomatometer: null, rottenTomatoesId: null, metascore: null };
  if (!imdbId || !/^tt\d+$/.test(imdbId)) return empty;
  const query = `SELECT ?rt ?by ?score ?method ?date WHERE {
  ?item wdt:P345 "${imdbId}" .
  OPTIONAL { ?item wdt:P1258 ?rt }
  OPTIONAL {
    ?item p:P444 ?st .
    ?st ps:P444 ?score ; pq:P447 ?by .
    FILTER(?by IN (wd:${ROTTEN_TOMATOES}, wd:${METACRITIC}))
    FILTER NOT EXISTS { ?st wikibase:rank wikibase:DeprecatedRank }
    OPTIONAL { ?st pq:P459 ?method }
    OPTIONAL { ?st pq:P585 ?date }
  }
}`;
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
  try {
    return parseCriticScores(await requestJson<unknown>(url, 6 * 3600_000));
  } catch {
    return empty;
  }
}
