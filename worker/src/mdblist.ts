import type { Deps } from "./env";
import { ApiError, bump, cacheKey, cached } from "./http";

/*
 * MDBList (mdblist.com): ratings from many sources in one answer, and
 * public lists. The key stays here; answers are trimmed for the app and
 * cached, and a daily cap keeps the shared quota (1,000 a day for a free
 * key) from running out.
 */

const BASE = "https://api.mdblist.com";
const DAY = 86400;
/** Calls to MDBList itself per day, below the free key's 1,000. */
const DEFAULT_DAILY = 900;

export type RatingKey =
  | "imdb"
  | "tmdb"
  | "trakt"
  | "letterboxd"
  | "tomatoes"
  | "popcorn"
  | "metacritic"
  | "metacriticuser"
  | "rogerebert"
  | "myanimelist";

export type Rating = { value: number; votes?: number; url?: string };

export type MdbScores = {
  /** MDBList's blend of every source, 0–100. */
  score: number | null;
  ratings: Partial<Record<RatingKey, Rating>>;
};

export type MdbListInfo = {
  id: number;
  name: string;
  mediatype: string;
  items: number;
  likes: number;
};

export type MdbListItem = {
  id: number;
  type: "movie" | "tv";
  title: string;
  year: number | null;
  poster: string | null;
};

/** Names the docs and the answers use for the same source. */
const ALIASES: Record<string, RatingKey> = {
  imdb: "imdb",
  tmdb: "tmdb",
  trakt: "trakt",
  letterboxd: "letterboxd",
  letterrating: "letterboxd",
  tomatoes: "tomatoes",
  rtomatoes: "tomatoes",
  rottentomatoes: "tomatoes",
  popcorn: "popcorn",
  audience: "popcorn",
  rtaudience: "popcorn",
  tomatoesaudience: "popcorn",
  metacritic: "metacritic",
  metacriticuser: "metacriticuser",
  rogerebert: "rogerebert",
  myanimelist: "myanimelist",
  mal: "myanimelist",
};

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** One title's ratings from MDBList's answer, whatever the field names. */
export function parseScores(raw: unknown): MdbScores {
  const data = (raw ?? {}) as {
    score?: unknown;
    score_average?: unknown;
    ratings?: unknown;
  };
  const ratings: MdbScores["ratings"] = {};
  const list = Array.isArray(data.ratings) ? data.ratings : [];
  for (const row of list as Array<Record<string, unknown>>) {
    const name = String(row?.source ?? row?.name ?? "")
      .toLowerCase()
      .replace(/[^a-z]/g, "");
    const key = ALIASES[name];
    const value = num(row?.value) ?? num(row?.rating);
    // Zero means "no data" in MDBList's answers.
    if (!key || value === null || value <= 0) continue;
    const votes = num(row?.votes);
    const url = typeof row?.url === "string" ? row.url : undefined;
    ratings[key] = {
      value,
      ...(votes ? { votes } : {}),
      ...(url ? { url } : {}),
    };
  }
  const score = num(data.score) ?? num(data.score_average);
  return { score: score && score > 0 ? Math.round(score) : null, ratings };
}

function apiKey(deps: Deps) {
  const key = deps.env.MDBLIST_API_KEY;
  if (!key)
    throw new ApiError(503, "mdblist_not_configured", "MDBList key is missing");
  return key;
}

const today = (deps: Deps) => new Date(deps.now()).toISOString().slice(0, 10);

async function call(
  deps: Deps,
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const key = apiKey(deps);
  const limit = Number(deps.env.MDBLIST_DAILY_LIMIT ?? DEFAULT_DAILY);
  if (!(await bump(deps, `mdblist/day/${today(deps)}`, limit)))
    throw new ApiError(429, "mdblist_limit", "MDBList daily limit reached");
  const url = new URL(BASE + path);
  url.searchParams.set("apikey", key);
  const r = await deps.fetch(url.toString(), init);
  if (r.status === 429)
    throw new ApiError(429, "mdblist_limit", "MDBList limit reached");
  if (r.status === 404) return null;
  if (!r.ok) throw new ApiError(502, "mdblist_error", `MDBList ${r.status}`);
  return r.json();
}

const kind = (type: "movie" | "tv") => (type === "tv" ? "show" : "movie");

/** Ratings of one title by TMDB id; kept a day. */
export async function titleScores(
  deps: Deps,
  type: "movie" | "tv",
  id: number,
): Promise<string> {
  const { body } = await cached(
    deps,
    `mdblist/title/${type}/${id}`,
    DAY,
    async () =>
      JSON.stringify(
        parseScores(await call(deps, `/tmdb/${kind(type)}/${id}`)),
      ),
  );
  return body;
}

/** The TMDB id of an item in a batch answer. */
function tmdbIdOf(item: Record<string, unknown>): number | null {
  const ids = item.ids as Record<string, unknown> | undefined;
  return (
    num(ids?.tmdb) ?? num(item.tmdb_id) ?? num(item.tmdbid) ?? num(item.id)
  );
}

/**
 * Ratings of many titles at once: cached ones from the cache, the rest in
 * one batch call (up to 200), each then kept a day on its own.
 */
export async function batchScores(
  deps: Deps,
  type: "movie" | "tv",
  ids: number[],
): Promise<Record<string, MdbScores>> {
  const wanted = [
    ...new Set(ids.filter((x) => Number.isInteger(x) && x > 0)),
  ].slice(0, 200);
  const out: Record<string, MdbScores> = {};
  const missing: number[] = [];
  // Up to 200 keys: only the cache at hand, not a trip for each of them (one
  // batch call costs the quota the same for one title or for all).
  const cache = deps.cache?.near ?? deps.cache ?? null;
  for (const id of wanted) {
    const hit = await cache?.match(cacheKey(`mdblist/title/${type}/${id}`));
    if (hit) out[id] = JSON.parse(await hit.text()) as MdbScores;
    else missing.push(id);
  }
  if (!missing.length) return out;
  const answer = await call(deps, `/tmdb/${kind(type)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids: missing }),
  });
  const items = Array.isArray(answer)
    ? (answer as Array<Record<string, unknown>>)
    : [];
  for (const item of items) {
    const id = tmdbIdOf(item);
    if (id === null || !missing.includes(id)) continue;
    const scores = parseScores(item);
    out[id] = scores;
    await cached(
      { ...deps, cache },
      `mdblist/title/${type}/${id}`,
      DAY,
      async () => JSON.stringify(scores),
    );
  }
  return out;
}

/** The most popular public lists; kept a day. */
export async function topLists(deps: Deps): Promise<string> {
  const { body } = await cached(deps, "mdblist/lists/top", DAY, async () => {
    const raw = await call(deps, "/lists/top?limit=40");
    const lists = (Array.isArray(raw) ? raw : []) as Array<
      Record<string, unknown>
    >;
    const out: MdbListInfo[] = lists
      .map((l) => ({
        id: num(l.id) ?? 0,
        name: String(l.name ?? "").trim(),
        mediatype: String(l.mediatype ?? ""),
        items: num(l.items) ?? 0,
        likes: num(l.likes) ?? 0,
      }))
      .filter((l) => l.id > 0 && l.name && l.items > 0);
    return JSON.stringify(out);
  });
  return body;
}

const POSTER = /image\.tmdb\.org\/t\/p\/[a-z0-9]+(\/[^?#]+)$/;

/** A page of a list's films and series, by TMDB id; kept six hours. */
export async function listItems(
  deps: Deps,
  listId: number,
  page: number,
): Promise<string> {
  const size = 20;
  const { body } = await cached(
    deps,
    `mdblist/list/${listId}/${page}`,
    6 * 3600,
    async () => {
      const raw = (await call(
        deps,
        `/lists/${listId}/items?limit=${size}&offset=${(page - 1) * size}&append_to_response=poster`,
      )) as Record<string, unknown> | null;
      const rows = [
        ...((raw?.movies as Array<Record<string, unknown>>) ?? []).map(
          (r) => [r, "movie"] as const,
        ),
        ...((raw?.shows as Array<Record<string, unknown>>) ?? []).map(
          (r) => [r, "tv"] as const,
        ),
      ].sort((a, b) => (num(a[0].rank) ?? 0) - (num(b[0].rank) ?? 0));
      const items: MdbListItem[] = [];
      for (const [r, type] of rows) {
        const ids = r.ids as Record<string, unknown> | undefined;
        const id = num(ids?.tmdb) ?? num(r.id);
        if (!id) continue;
        const poster = typeof r.poster === "string" ? r.poster : "";
        items.push({
          id,
          type,
          title: String(r.title ?? ""),
          year: num(r.release_year),
          // A TMDB path when it is one; otherwise the full address.
          poster:
            poster.match(POSTER)?.[1] ??
            (poster.startsWith("https://") ? poster : null),
        });
      }
      const pagination = raw?.pagination as Record<string, unknown> | undefined;
      return JSON.stringify({
        items,
        more: Boolean(pagination?.has_more ?? items.length === size),
      });
    },
  );
  return body;
}
