import {
  ApiError,
  apiUrl,
  mdbList,
  mdbScores,
  mdbTitle,
  mdbTopLists,
  type MdbListInfo,
  type MdbScores,
} from "./api";
import { readStorage, writeStorage } from "./storage";
import type { MediaType, TmdbItem, TmdbPage } from "./tmdb";

/*
 * MDBList ratings on the device: Letterboxd, Trakt, Rotten Tomatoes'
 * audience, Metacritic, IMDb and their blend, through the worker (which
 * holds the key). Answers are kept a day; when the worker has no key, the
 * app stops asking until the next visit.
 */

const KEY = "umbra.mdblist.v1";
const TTL = 24 * 3600_000;
const MAX_KEPT = 600;

type Kept = Record<string, { at: number; value: MdbScores }>;

let off = false;

const keyOf = (type: MediaType, id: number) => `${type}:${id}`;

function read(): Kept {
  try {
    return JSON.parse(readStorage(KEY) || "{}") as Kept;
  } catch {
    return {};
  }
}

function write(map: Kept) {
  const rows = Object.entries(map)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_KEPT);
  writeStorage(KEY, JSON.stringify(Object.fromEntries(rows)));
}

function fresh(map: Kept, key: string) {
  const hit = map[key];
  return hit && Date.now() - hit.at < TTL ? hit.value : undefined;
}

/** No worker, no key, or the quota is spent: stop asking for this visit. */
function giveUp(error: unknown) {
  if (
    error instanceof ApiError &&
    (error.code === "mdblist_not_configured" ||
      error.code === "mdblist_limit" ||
      error.code === "api_not_configured")
  )
    off = true;
}

export const mdblistReady = () => Boolean(apiUrl()) && !off;

/** Only what looks like ratings: an odd answer never breaks a screen. */
export function cleanScores(raw: unknown): MdbScores | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as { score?: unknown; ratings?: unknown };
  const ratings: MdbScores["ratings"] = {};
  if (o.ratings && typeof o.ratings === "object" && !Array.isArray(o.ratings))
    for (const [k, v] of Object.entries(o.ratings as Record<string, unknown>)) {
      const value = (v as { value?: unknown } | null)?.value;
      if (typeof value === "number" && Number.isFinite(value) && value > 0)
        ratings[k as keyof MdbScores["ratings"]] = v as {
          value: number;
          votes?: number;
          url?: string;
        };
    }
  const score =
    typeof o.score === "number" && Number.isFinite(o.score) && o.score > 0
      ? o.score
      : null;
  return score || Object.keys(ratings).length ? { score, ratings } : null;
}

/** One title's ratings; null when MDBList is not available. */
export async function fetchMdbScores(
  type: MediaType,
  id: number,
): Promise<MdbScores | null> {
  const map = read();
  const hit = fresh(map, keyOf(type, id));
  if (hit) return hit;
  if (!mdblistReady()) return null;
  try {
    const value = cleanScores(await mdbTitle(type, id));
    if (!value) return null;
    map[keyOf(type, id)] = { at: Date.now(), value };
    write(map);
    return value;
  } catch (error) {
    giveUp(error);
    return null;
  }
}

/** Many titles at once (one call per type, up to 200 each). */
export async function fetchMdbBatch(
  titles: Array<{ type: MediaType; id: number }>,
): Promise<Map<string, MdbScores>> {
  const map = read();
  const out = new Map<string, MdbScores>();
  const missing: Record<MediaType, number[]> = { movie: [], tv: [] };
  for (const t of titles) {
    const hit = fresh(map, keyOf(t.type, t.id));
    if (hit) out.set(keyOf(t.type, t.id), hit);
    else if (!missing[t.type].includes(t.id)) missing[t.type].push(t.id);
  }
  if (!mdblistReady()) return out;
  for (const type of ["movie", "tv"] as const) {
    const ids = missing[type].slice(0, 200);
    if (!ids.length) continue;
    try {
      const answer = await mdbScores(type, ids);
      if (!answer || typeof answer !== "object" || Array.isArray(answer))
        continue;
      for (const [id, raw] of Object.entries(answer)) {
        const value = cleanScores(raw);
        if (!value || !ids.includes(Number(id))) continue;
        map[keyOf(type, Number(id))] = { at: Date.now(), value };
        out.set(keyOf(type, Number(id)), value);
      }
    } catch (error) {
      giveUp(error);
    }
  }
  write(map);
  return out;
}

/**
 * Critics and audiences together, 0–100: MDBList's own blend, or the mean
 * of what is there, each source brought to 100.
 */
export function consensus(scores: MdbScores | null | undefined) {
  if (!scores) return null;
  if (scores.score) return scores.score;
  const r = scores.ratings;
  const parts = [
    r.imdb && r.imdb.value * 10,
    r.letterboxd && r.letterboxd.value * 20,
    r.tomatoes?.value,
    r.popcorn?.value,
    r.metacritic?.value,
    r.trakt?.value,
  ].filter((x): x is number => typeof x === "number" && x > 0);
  return parts.length
    ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length)
    : null;
}

export type ExtraTile = {
  label: string;
  title: string;
  value: string | null | undefined;
  sub?: string | null;
  color: string;
  href?: string;
};

/** Trakt answers in percent or out of ten, depending on the endpoint. */
const percent = (v: number) => Math.round(v <= 10 ? v * 10 : v);

/**
 * The sources the other tiles do not show: Letterboxd, the audience of
 * Rotten Tomatoes, Trakt, MyAnimeList and the blend. `undefined` while
 * loading; null leaves a tile out.
 */
export function mdbTiles(
  scores: MdbScores | null | undefined,
  loading: boolean,
): ExtraTile[] {
  const r = scores?.ratings ?? {};
  const wait = loading ? undefined : null;
  const tiles: ExtraTile[] = [
    {
      label: "Letterboxd",
      title: "Letterboxd — оцінка кіноманів (з 5)",
      value: r.letterboxd
        ? (r.letterboxd.value > 5
            ? r.letterboxd.value / 20
            : r.letterboxd.value
          ).toFixed(1)
        : wait,
      sub: "з 5",
      color: "#40bcf4",
      href: r.letterboxd?.url,
    },
    {
      label: "Попкорн",
      title: "Rotten Tomatoes — оцінка глядачів",
      value: r.popcorn ? `${Math.round(r.popcorn.value)}%` : wait,
      sub: "глядачі RT",
      color: r.popcorn && r.popcorn.value >= 60 ? "#fa320a" : "#9a9a9a",
      href: r.popcorn?.url,
    },
    {
      label: "Trakt",
      title: "Trakt — оцінка глядачів",
      value: r.trakt ? `${percent(r.trakt.value)}%` : wait,
      sub: "глядачі",
      color: "#ed2224",
      href: r.trakt?.url,
    },
    {
      label: "MyAnimeList",
      title: "MyAnimeList — оцінка аніме-спільноти",
      value: r.myanimelist ? r.myanimelist.value.toFixed(2) : null,
      sub: "з 10",
      color: "#2e51a2",
      href: r.myanimelist?.url,
    },
    {
      label: "MDBList",
      title: "MDBList — зведена оцінка критиків і глядачів",
      value: scores?.score ? String(scores.score) : wait,
      sub: "зведена",
      color: "#ff9e64",
    },
  ];
  return tiles;
}

/* ---- Public lists as shelves ---- */

const NAMES = "umbra.mdblist.lists";

/** List names by id, so «Усі» opens a list with its name. */
export function mdbListName(id: number): string | undefined {
  try {
    return (JSON.parse(readStorage(NAMES) || "{}") as Record<string, string>)[
      id
    ];
  } catch {
    return undefined;
  }
}

/**
 * A few of MDBList's most popular lists of films and series for the home
 * screen; another few each day.
 */
export async function mdbShelfLists(
  count = 4,
  day = Math.floor(Date.now() / 86400_000),
): Promise<MdbListInfo[]> {
  if (!mdblistReady()) return [];
  let lists: MdbListInfo[];
  try {
    lists = await mdbTopLists();
  } catch (error) {
    giveUp(error);
    return [];
  }
  if (!Array.isArray(lists)) return [];
  const fit = lists
    .filter((l) => l && typeof l.id === "number" && typeof l.name === "string")
    .filter(
      (l) => l.items >= 10 && /movie|show|mixed|all|^$/i.test(l.mediatype),
    )
    .sort((a, b) => b.likes - a.likes)
    .slice(0, 16);
  if (!fit.length) return [];
  const start = day % fit.length;
  const chosen = [...fit.slice(start), ...fit.slice(0, start)].slice(0, count);
  try {
    const names = JSON.parse(readStorage(NAMES) || "{}") as Record<
      string,
      string
    >;
    for (const l of chosen) names[l.id] = l.name;
    writeStorage(NAMES, JSON.stringify(names));
  } catch {
    /* storage blocked */
  }
  return chosen;
}

/** A page of a list as catalog items. */
export async function loadMdbList(
  id: number,
  page = 1,
): Promise<TmdbPage<TmdbItem>> {
  const data = await mdbList(id, page);
  const items = Array.isArray(data?.items) ? data.items : [];
  const results: TmdbItem[] = items
    .filter((x) => x && typeof x.id === "number")
    .map((x) => ({
      id: x.id,
      title: x.type === "movie" ? x.title : undefined,
      name: x.type === "tv" ? x.title : undefined,
      poster_path: x.poster,
      release_date:
        x.type === "movie" && x.year ? `${x.year}-01-01` : undefined,
      first_air_date: x.type === "tv" && x.year ? `${x.year}-01-01` : undefined,
      media_type: x.type,
    }));
  return {
    page,
    results,
    total_pages: data?.more ? page + 1 : page,
    total_results: results.length,
  };
}
