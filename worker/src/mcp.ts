import type { Deps } from "./env";
import { ApiError, bump, cached, json } from "./http";
import { firestore, type Fields } from "./firestore";
import { checkAccess, resourceMetadataUrl } from "./mcpAuth";
import { openOnTv, openRouteOnTv } from "./tvRemote";
import { analyzeTaste, enrich, readSigs } from "./mcpTaste";

/*
 * Umbra's MCP server (Streamable HTTP, POST /mcp, answers in JSON): what an
 * AI assistant such as Claude can do with the person's account once they
 * connect it (mcpAuth.ts). It searches the catalog, reads and changes the
 * collection (statuses, ratings, notes, episodes) and opens a title on the
 * person's TV or gives a link that opens it on the phone.
 */

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DAILY_CALLS = 3000;

const STATUSES = ["watchlist", "watching", "watched", "dropped"] as const;
type Status = (typeof STATUSES)[number];
type Media = "movie" | "tv";

const INSTRUCTIONS = `Umbra is the person's film and series tracker. Their collection has four statuses: watchlist (want to watch), watching (in progress, series), watched, dropped (gave up). Ratings are whole numbers 1-10, their own. Titles are identified by TMDB type ("movie" or "tv") and TMDB id: find them with search_catalog. To recommend, read get_taste_summary and get_library first, and do not suggest what they have watched or dropped unless asked. Change the collection only when the person asks. To show a title, use open_title: on the TV it opens by itself; for the phone it returns a link to give the person. Selections are a category of their own («Від Claude»), never the person's statuses: when you have chosen a few titles together, send them with send_picks (where=tv shows them on the TV), keep them up to date with list_picks and update_picks, and show one again with open_picks (on the TV at once, or a link for the phone). Before recommending, read get_taste_summary: content_profile says which genres, themes and directors the person rates above or below their own average; weigh what titles are about, not only their genre, and prefer what matches the themes they love. In check-ins and morning briefs (Claude Duet), get_updates tells about new episodes and watchlist releases; mention only what was not watched yet.`;

// ---- tools ----

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
};

const mediaArg = {
  type: "string",
  enum: ["movie", "tv"],
  description: "TMDB type: movie or tv (series)",
};
const idArg = { type: "integer", minimum: 1, description: "TMDB id" };
const statusArg = {
  type: "string",
  enum: [...STATUSES],
  description:
    "watchlist = want to watch, watching = in progress, watched, dropped = gave up",
};
const read = { readOnlyHint: true, openWorldHint: false };
const write = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const TOOLS: Tool[] = [
  {
    name: "get_library",
    title: "Колекція",
    description:
      "The person's collection of films and series: status, their rating, note and series progress. Filter by status, type, rating or title; newest changes first by default.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["all", ...STATUSES], default: "all" },
        type: { type: "string", enum: ["all", "movie", "tv"], default: "all" },
        min_rating: { type: "integer", minimum: 1, maximum: 10 },
        query: { type: "string", description: "Part of the title" },
        sort: {
          type: "string",
          enum: ["recent", "rating", "title"],
          default: "recent",
        },
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 200 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
    annotations: read,
  },
  {
    name: "get_taste_summary",
    title: "Смак",
    description:
      "The person's taste: counts per status, average rating, best and lowest rated titles, recent ratings, what they dropped; and what the titles are about — genres, themes and directors they rate above or below their own average (content_profile). Each call analyzes more titles, so call it again while coverage is low. Read it before recommending.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: read,
  },
  {
    name: "search_catalog",
    title: "Пошук у каталозі",
    description:
      "Find films and series in the TMDB catalog by name (any language). Each result says whether it is already in the person's collection.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        type: { type: "string", enum: ["all", "movie", "tv"], default: "all" },
        year: { type: "integer", minimum: 1874, maximum: 2100 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { ...read, openWorldHint: true },
  },
  {
    name: "browse_catalog",
    title: "Добірки каталогу",
    description:
      "Lists from the catalog: trending this week, now in cinemas, upcoming, top rated, or similar to a title (type+id). Each result says whether it is in the collection.",
    inputSchema: {
      type: "object",
      properties: {
        list: {
          type: "string",
          enum: ["trending", "now_playing", "upcoming", "top_rated", "similar"],
        },
        type: { type: "string", enum: ["movie", "tv"], default: "movie" },
        id: {
          type: "integer",
          minimum: 1,
          description: "For similar: the TMDB id of the title",
        },
        page: { type: "integer", minimum: 1, maximum: 20, default: 1 },
      },
      required: ["list"],
      additionalProperties: false,
    },
    annotations: { ...read, openWorldHint: true },
  },
  {
    name: "get_title",
    title: "Картка фільму",
    description:
      "Everything about one film or series: genres, length, overview, director and cast, TMDB rating, where to stream in a country, and the person's own entry.",
    inputSchema: {
      type: "object",
      properties: {
        type: mediaArg,
        id: idArg,
        region: { type: "string", pattern: "^[A-Z]{2}$", default: "UA" },
      },
      required: ["type", "id"],
      additionalProperties: false,
    },
    annotations: { ...read, openWorldHint: true },
  },
  {
    name: "add_to_library",
    title: "Додати в колекцію",
    description:
      "Add a film or series to the collection (or change it if it is there): status (watchlist by default), and optionally a rating 1-10 and a note.",
    inputSchema: {
      type: "object",
      properties: {
        type: mediaArg,
        id: idArg,
        status: statusArg,
        rating: { type: "integer", minimum: 1, maximum: 10 },
        note: { type: "string", maxLength: 5000 },
      },
      required: ["type", "id"],
      additionalProperties: false,
    },
    annotations: write,
  },
  {
    name: "update_entry",
    title: "Змінити запис",
    description:
      "Change a title already in the collection: status, rating (1-10, or null to clear), note, or the last watched season and episode of a series.",
    inputSchema: {
      type: "object",
      properties: {
        type: mediaArg,
        id: idArg,
        status: statusArg,
        rating: { type: ["integer", "null"], minimum: 1, maximum: 10 },
        note: { type: "string", maxLength: 5000 },
        season: { type: "integer", minimum: 0, maximum: 1000 },
        episode: { type: "integer", minimum: 0, maximum: 10000 },
      },
      required: ["type", "id"],
      additionalProperties: false,
    },
    annotations: write,
  },
  {
    name: "remove_from_library",
    title: "Прибрати з колекції",
    description:
      "Remove a title from the collection, with its rating and note. Ask the person first.",
    inputSchema: {
      type: "object",
      properties: { type: mediaArg, id: idArg },
      required: ["type", "id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "send_picks",
    title: "Надіслати добірку",
    description:
      "Send the person a selection of several films and series you chose together (2-20, best first, each with a short reason in their language). It appears in Umbra as «Від Claude»; where=tv opens it on their TV at once, where=phone returns a link to give them.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "Name of the selection, e.g. «Затишний вечір удвох»",
        },
        note: {
          type: "string",
          maxLength: 500,
          description: "One or two lines for the person",
        },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              type: mediaArg,
              id: idArg,
              reason: { type: "string", maxLength: 300 },
            },
            required: ["type", "id"],
            additionalProperties: false,
          },
        },
        where: { type: "string", enum: ["tv", "phone"], default: "phone" },
      },
      required: ["title", "items"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "list_picks",
    title: "Добірки від Claude",
    description:
      "The selections sent to Umbra before («Від Claude»), newest first, with their titles. They are a category of their own, apart from the person's statuses.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: read,
  },
  {
    name: "update_picks",
    title: "Змінити добірку",
    description:
      "Change a selection: rename it, change its note, add titles (with reasons) or take titles out. The person's statuses are not touched.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[A-Za-z0-9_-]{6,40}$" },
        title: { type: "string", minLength: 1, maxLength: 80 },
        note: { type: "string", maxLength: 500 },
        add: {
          type: "array",
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              type: mediaArg,
              id: idArg,
              reason: { type: "string", maxLength: 300 },
            },
            required: ["type", "id"],
            additionalProperties: false,
          },
        },
        remove: {
          type: "array",
          maxItems: 30,
          items: {
            type: "object",
            properties: { type: mediaArg, id: idArg },
            required: ["type", "id"],
            additionalProperties: false,
          },
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: write,
  },
  {
    name: "open_picks",
    title: "Показати добірку",
    description:
      "Show a selection: where=tv opens it on the person's TV at once; where=phone returns a link to give them.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[A-Za-z0-9_-]{6,40}$" },
        where: { type: "string", enum: ["tv", "phone"], default: "tv" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "delete_picks",
    title: "Видалити добірку",
    description: "Delete a selection. Ask the person first.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", pattern: "^[A-Za-z0-9_-]{6,40}$" } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_updates",
    title: "Що нового",
    description:
      "News in the person's collection: new episodes of series they watch or watched (aired in the last days or coming soon) and releases of titles from their watchlist. Good for check-ins and a morning brief.",
    inputSchema: {
      type: "object",
      properties: {
        days: {
          type: "integer",
          minimum: 1,
          maximum: 30,
          default: 7,
          description: "How far back and ahead to look",
        },
      },
      additionalProperties: false,
    },
    annotations: { ...read, openWorldHint: true },
  },
  {
    name: "open_title",
    title: "Відкрити картку",
    description:
      "Show a title to the person. where=tv opens its card in Umbra on their TV at once (or in Lampa with app=lampa, to watch); where=phone returns a link that opens the card in Umbra on the phone — give it to the person.",
    inputSchema: {
      type: "object",
      properties: {
        type: mediaArg,
        id: idArg,
        where: { type: "string", enum: ["tv", "phone"], default: "phone" },
        app: { type: "string", enum: ["umbra", "lampa"], default: "umbra" },
      },
      required: ["type", "id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
];

// ---- the collection ----

type Entry = {
  type: Media;
  id: number;
  title: string;
  year: string;
  status: Status;
  rating: number | null;
  note: string;
  season?: number;
  episode?: number;
  updated: string;
};

function entryOf(f: Fields): Entry | null {
  const type = f.type === "movie" || f.type === "tv" ? f.type : null;
  const id = typeof f.id === "number" ? f.id : 0;
  if (!type || !id) return null;
  return {
    type,
    id,
    title: String(f.title ?? ""),
    year: String(f.year ?? ""),
    status: (STATUSES as readonly string[]).includes(String(f.status))
      ? (f.status as Status)
      : "watchlist",
    rating: typeof f.rating === "number" ? f.rating : null,
    note: String(f.note ?? ""),
    ...(typeof f.season === "number" ? { season: f.season } : {}),
    ...(typeof f.episode === "number" ? { episode: f.episode } : {}),
    updated:
      typeof f.updatedAt === "number"
        ? new Date(f.updatedAt).toISOString().slice(0, 10)
        : "",
  };
}

export async function library(deps: Deps, uid: string) {
  const docs = await firestore(deps).list(["users", uid, "library"]);
  return docs
    .map((d) => ({
      e: entryOf(d.fields),
      at: typeof d.fields.updatedAt === "number" ? d.fields.updatedAt : 0,
    }))
    .filter((x): x is { e: Entry; at: number } => x.e !== null)
    .sort((a, b) => b.at - a.at)
    .map((x) => x.e);
}

export const site = (deps: Deps) =>
  (
    deps.env.SITE_URL || "https://kovalenkoserhii2107-maker.github.io/umbra/"
  ).replace(/\/?$/, "/");
const link = (deps: Deps, type: Media, id: number) =>
  `${site(deps)}#/title/${type}/${id}`;

// ---- TMDB ----

type TmdbItem = {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  vote_average?: number;
  vote_count?: number;
  media_type?: string;
  poster_path?: string | null;
  genre_ids?: number[];
};

/**
 * TMDB without the edge cache, for loops over many titles: a Worker may make
 * only so many outside calls per request (50 on the free plan), and each
 * cached lookup costs up to three of them.
 */
export async function tmdbDirect<T>(
  deps: Deps,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const key = deps.env.TMDB_KEY;
  if (!key) throw new ApiError(503, "tmdb_not_configured", "No TMDB key");
  const q = new URLSearchParams({
    language: "ru-RU",
    include_adult: "false",
    ...params,
    api_key: key,
  });
  const r = await deps.fetch(`https://api.themoviedb.org/3${path}?${q}`);
  if (r.status === 404)
    throw new ApiError(404, "not_found", "No such title in TMDB");
  if (!r.ok) throw new ApiError(502, "tmdb_error", `TMDB ${r.status}`);
  return (await r.json()) as T;
}

/** Titles looked up in TMDB per tool call, within the Worker's limits. */
const PROFILE_BUDGET = 8;
const UPDATES_SHOWS = 12;
const UPDATES_WATCHLIST = 10;

async function tmdb<T>(
  deps: Deps,
  path: string,
  params: Record<string, string> = {},
  ttl = 3600,
): Promise<T> {
  const key = deps.env.TMDB_KEY;
  if (!key) throw new ApiError(503, "tmdb_not_configured", "No TMDB key");
  const q = new URLSearchParams({
    language: "ru-RU",
    include_adult: "false",
    ...params,
  });
  const { body } = await cached(deps, `mcp/tmdb${path}?${q}`, ttl, async () => {
    q.set("api_key", key);
    const r = await deps.fetch(`https://api.themoviedb.org/3${path}?${q}`);
    if (r.status === 404)
      throw new ApiError(404, "not_found", "No such title in TMDB");
    if (!r.ok) throw new ApiError(502, "tmdb_error", `TMDB ${r.status}`);
    return r.text();
  });
  return JSON.parse(body) as T;
}

const yearOf = (x: TmdbItem) =>
  (x.release_date || x.first_air_date || "").slice(0, 4);

function brief(x: TmdbItem, type: Media, mine: Map<string, Entry>) {
  const own = mine.get(`${type}-${x.id}`);
  return {
    type,
    id: x.id,
    title: x.title || x.name || "",
    original_title: x.original_title || x.original_name || "",
    year: yearOf(x),
    tmdb_rating: x.vote_count && x.vote_count >= 20 ? x.vote_average : null,
    overview: (x.overview || "").slice(0, 300),
    in_collection: own ? { status: own.status, rating: own.rating } : null,
  };
}

const byKey = (items: Entry[]) =>
  new Map(items.map((e) => [`${e.type}-${e.id}`, e]));

// ---- tool calls ----

type Args = Record<string, unknown>;

const int = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
    ? v
    : undefined;
const media = (v: unknown): Media => {
  if (v === "movie" || v === "tv") return v;
  throw new ApiError(400, "bad_args", "type must be movie or tv");
};
const tmdbId = (v: unknown) => {
  const id = int(v, 1, 9_999_999_999);
  if (!id) throw new ApiError(400, "bad_args", "id must be a TMDB id");
  return id;
};

const pickId = (v: unknown) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{6,40}$/.test(v))
    throw new ApiError(400, "bad_args", "Unknown selection id");
  return v;
};

/** Titles of a selection as stored: looked up in TMDB, duplicates out. */
async function pickItems(deps: Deps, list: Args[]) {
  const seen = new Set<string>();
  const items = await Promise.all(
    list.map(async (x) => {
      const type = media(x.type);
      const id = tmdbId(x.id);
      if (seen.has(`${type}-${id}`)) return null;
      seen.add(`${type}-${id}`);
      const d = await tmdbDirect<TmdbItem & { backdrop_path?: string | null }>(
        deps,
        `/${type}/${id}`,
      ).catch(() => null);
      if (!d) return null;
      return {
        type,
        id,
        title: (d.title || d.name || "").slice(0, 500),
        poster: d.poster_path
          ? `https://image.tmdb.org/t/p/w342${d.poster_path}`
          : "",
        backdrop: d.backdrop_path ?? "",
        year: yearOf(d),
        rating:
          d.vote_count && d.vote_count >= 20 ? (d.vote_average ?? null) : null,
        reason:
          typeof x.reason === "string" ? x.reason.trim().slice(0, 300) : "",
      };
    }),
  );
  return items.filter((x): x is NonNullable<typeof x> => x !== null);
}

async function call(
  deps: Deps,
  uid: string,
  name: string,
  a: Args,
): Promise<unknown> {
  const store = firestore(deps);
  switch (name) {
    case "get_library": {
      let items = await library(deps, uid);
      if (a.status && a.status !== "all")
        items = items.filter((e) => e.status === a.status);
      if (a.type && a.type !== "all")
        items = items.filter((e) => e.type === a.type);
      const min = int(a.min_rating, 1, 10);
      if (min) items = items.filter((e) => (e.rating ?? 0) >= min);
      if (typeof a.query === "string" && a.query.trim()) {
        const q = a.query.trim().toLowerCase();
        items = items.filter((e) => e.title.toLowerCase().includes(q));
      }
      if (a.sort === "rating")
        items = [...items].sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0));
      if (a.sort === "title")
        items = [...items].sort((x, y) => x.title.localeCompare(y.title));
      const offset = int(a.offset, 0, 100000) ?? 0;
      const limit = int(a.limit, 1, 1000) ?? 200;
      const { sigs } = await readSigs(deps, uid);
      return {
        total: items.length,
        offset,
        items: items.slice(offset, offset + limit).map((e) => {
          const sig = sigs[`${e.type}-${e.id}`];
          return sig
            ? { ...e, genres: sig.g, themes: sig.k, directors: sig.d }
            : e;
        }),
      };
    }
    case "get_taste_summary": {
      const items = await library(deps, uid);
      const rated = items.filter((e) => e.rating !== null);
      const counts = Object.fromEntries(
        STATUSES.map((s) => [s, items.filter((e) => e.status === s).length]),
      );
      const short = (e: Entry) => ({
        type: e.type,
        id: e.id,
        title: e.title,
        year: e.year,
        rating: e.rating,
      });
      return {
        total: items.length,
        counts,
        movies: items.filter((e) => e.type === "movie").length,
        series: items.filter((e) => e.type === "tv").length,
        rated: rated.length,
        average_rating: rated.length
          ? Math.round(
              (rated.reduce((s, e) => s + (e.rating ?? 0), 0) / rated.length) *
                10,
            ) / 10
          : null,
        ratings: Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [
            i + 1,
            rated.filter((e) => e.rating === i + 1).length,
          ]),
        ),
        best: [...rated]
          .sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0))
          .slice(0, 30)
          .map(short),
        recent_ratings: rated.slice(0, 20).map(short),
        lowest: [...rated]
          .sort((x, y) => (x.rating ?? 0) - (y.rating ?? 0))
          .slice(0, 10)
          .map(short),
        dropped: items
          .filter((e) => e.status === "dropped")
          .slice(0, 15)
          .map(short),
        watching: items
          .filter((e) => e.status === "watching")
          .slice(0, 15)
          .map((e) => ({
            ...short(e),
            season: e.season,
            episode: e.episode,
          })),
        watchlist: items
          .filter((e) => e.status === "watchlist")
          .slice(0, 30)
          .map(short),
        content_profile: await (async () => {
          // A failed lookup never costs the whole summary: what is known stays.
          const sigs = await enrich(
            deps,
            uid,
            items,
            (path, params) => tmdbDirect(deps, path, params),
            PROFILE_BUDGET,
          ).catch(
            async () =>
              (await readSigs(deps, uid).catch(() => ({ sigs: {} }))).sigs,
          );
          const profile = analyzeTaste(items, sigs);
          return {
            ...profile,
            note:
              profile.analyzed_titles < profile.engaged_titles
                ? `Analyzed ${profile.analyzed_titles} of ${profile.engaged_titles} titles so far; call again to analyze more.`
                : "All watched titles are analyzed.",
          };
        })(),
      };
    }
    case "search_catalog": {
      const query =
        typeof a.query === "string" ? a.query.trim().slice(0, 200) : "";
      if (!query) throw new ApiError(400, "bad_args", "query is required");
      const type = a.type === "movie" || a.type === "tv" ? a.type : null;
      const year = int(a.year, 1874, 2100);
      const params: Record<string, string> = { query };
      if (year && type)
        params[type === "movie" ? "year" : "first_air_date_year"] =
          String(year);
      const page = await tmdb<{ results: TmdbItem[] }>(
        deps,
        type ? `/search/${type}` : "/search/multi",
        params,
      );
      const mine = byKey(await library(deps, uid));
      return {
        results: page.results
          .filter(
            (x) => type || x.media_type === "movie" || x.media_type === "tv",
          )
          .filter((x) => !year || type || yearOf(x) === String(year))
          .slice(0, 12)
          .map((x) => brief(x, (type || x.media_type) as Media, mine)),
      };
    }
    case "browse_catalog": {
      const type: Media = a.type === "tv" ? "tv" : "movie";
      const page = String(int(a.page, 1, 20) ?? 1);
      const path =
        a.list === "trending"
          ? `/trending/${type}/week`
          : a.list === "now_playing"
            ? type === "movie"
              ? "/movie/now_playing"
              : "/tv/on_the_air"
            : a.list === "upcoming"
              ? "/movie/upcoming"
              : a.list === "top_rated"
                ? `/${type}/top_rated`
                : a.list === "similar"
                  ? `/${type}/${tmdbId(a.id)}/recommendations`
                  : null;
      if (!path) throw new ApiError(400, "bad_args", "Unknown list");
      const shown: Media = a.list === "upcoming" ? "movie" : type;
      const data = await tmdb<{ results: TmdbItem[] }>(deps, path, {
        page,
        region: "UA",
      });
      const mine = byKey(await library(deps, uid));
      return {
        results: data.results.slice(0, 20).map((x) => brief(x, shown, mine)),
      };
    }
    case "get_title": {
      const type = media(a.type);
      const id = tmdbId(a.id);
      const region =
        typeof a.region === "string" && /^[A-Z]{2}$/.test(a.region)
          ? a.region
          : "UA";
      const d = await tmdb<
        TmdbItem & {
          genres?: Array<{ name: string }>;
          runtime?: number;
          episode_run_time?: number[];
          number_of_seasons?: number;
          number_of_episodes?: number;
          status?: string;
          tagline?: string;
          created_by?: Array<{ name: string }>;
          credits?: {
            cast?: Array<{ name: string; character?: string }>;
            crew?: Array<{ name: string; job?: string }>;
          };
          external_ids?: { imdb_id?: string | null };
          "watch/providers"?: {
            results?: Record<
              string,
              Record<string, Array<{ provider_name: string }>>
            >;
          };
        }
      >(
        deps,
        `/${type}/${id}`,
        { append_to_response: "credits,watch/providers,external_ids" },
        6 * 3600,
      );
      const own = (await store.get(["users", uid, "library", `${type}-${id}`]))
        ?.fields;
      const providers = d["watch/providers"]?.results?.[region] ?? {};
      const names = (k: string) =>
        (providers[k] ?? []).map((p) => p.provider_name);
      return {
        type,
        id,
        title: d.title || d.name || "",
        original_title: d.original_title || d.original_name || "",
        year: yearOf(d),
        tagline: d.tagline || "",
        genres: (d.genres ?? []).map((g) => g.name),
        runtime_minutes:
          type === "movie"
            ? d.runtime || null
            : d.episode_run_time?.[0] || null,
        seasons: d.number_of_seasons,
        episodes: d.number_of_episodes,
        status: d.status,
        overview: d.overview || "",
        directors:
          type === "movie"
            ? (d.credits?.crew ?? [])
                .filter((p) => p.job === "Director")
                .map((p) => p.name)
            : (d.created_by ?? []).map((p) => p.name),
        cast: (d.credits?.cast ?? []).slice(0, 10).map((p) => p.name),
        tmdb_rating: d.vote_count ? d.vote_average : null,
        tmdb_votes: d.vote_count ?? 0,
        imdb_id: d.external_ids?.imdb_id || null,
        streaming: {
          region,
          subscription: names("flatrate"),
          free: [...names("free"), ...names("ads")],
          rent: names("rent"),
          buy: names("buy"),
        },
        in_collection: own ? entryOf(own) : null,
        umbra_link: link(deps, type, id),
      };
    }
    case "add_to_library":
    case "update_entry": {
      const type = media(a.type);
      const id = tmdbId(a.id);
      const path = ["users", uid, "library", `${type}-${id}`];
      const current = await store.get(path);
      if (name === "update_entry" && !current)
        throw new ApiError(
          404,
          "not_in_collection",
          "This title is not in the collection: add it first",
        );
      const status =
        a.status === undefined
          ? undefined
          : (STATUSES as readonly unknown[]).includes(a.status)
            ? (a.status as Status)
            : null;
      if (status === null)
        throw new ApiError(400, "bad_args", "Unknown status");
      const rating =
        a.rating === null
          ? null
          : a.rating === undefined
            ? undefined
            : int(a.rating, 1, 10);
      if (rating === undefined && a.rating !== undefined)
        throw new ApiError(400, "bad_args", "rating is a whole number 1-10");
      const note =
        typeof a.note === "string" ? a.note.slice(0, 5000) : undefined;
      let fields: Fields;
      if (current) fields = { ...current.fields };
      else {
        const d = await tmdb<TmdbItem>(deps, `/${type}/${id}`, {}, 6 * 3600);
        fields = {
          id,
          type,
          title: (d.title || d.name || "").slice(0, 500),
          poster: d.poster_path
            ? `https://image.tmdb.org/t/p/w185${d.poster_path}`
            : "",
          year: yearOf(d),
          status: "watchlist",
          rating: null,
          note: "",
        };
      }
      if (status) fields.status = status;
      if (rating !== undefined) fields.rating = rating;
      if (note !== undefined) fields.note = note;
      const season = int(a.season, 0, 1000);
      const episode = int(a.episode, 0, 10000);
      if (season !== undefined) fields.season = season;
      if (episode !== undefined) fields.episode = episode;
      // A rating means it was seen; a series with progress is being watched.
      if (!status && rating && fields.status === "watchlist")
        fields.status = "watched";
      if (
        !status &&
        (season !== undefined || episode !== undefined) &&
        fields.status === "watchlist"
      )
        fields.status = "watching";
      fields.updatedAt = new Date(deps.now());
      await store.set(path, fields);
      const saved = entryOf({ ...fields, updatedAt: deps.now() })!;
      // What it is about joins the taste picture at once.
      if (saved.status !== "watchlist")
        await enrich(
          deps,
          uid,
          [saved],
          (p, q, ttl) => tmdb(deps, p, q, ttl),
          1,
        ).catch(() => null);
      return { saved, umbra_link: link(deps, type, id) };
    }
    case "remove_from_library": {
      const type = media(a.type);
      const id = tmdbId(a.id);
      const path = ["users", uid, "library", `${type}-${id}`];
      const current = await store.get(path);
      if (!current)
        return { removed: false, reason: "It was not in the collection" };
      await store.remove(path);
      return { removed: true, was: entryOf(current.fields) };
    }
    case "send_picks": {
      const title =
        typeof a.title === "string" ? a.title.trim().slice(0, 80) : "";
      const list = Array.isArray(a.items)
        ? (a.items as Args[]).slice(0, 20)
        : [];
      if (!title || !list.length)
        throw new ApiError(400, "bad_args", "title and items are required");
      const items = await pickItems(deps, list);
      if (!items.length)
        throw new ApiError(
          400,
          "bad_args",
          "None of these titles were found in TMDB",
        );
      const pid = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
      await store.set(["users", uid, "picks", pid], {
        title,
        note: typeof a.note === "string" ? a.note.trim().slice(0, 500) : "",
        from: "Claude",
        items,
        createdAt: new Date(deps.now()),
      });
      const pickLink = `${site(deps)}#/picks/${pid}`;
      let tv: { opened: boolean; reason?: string } | null = null;
      if (a.where === "tv") {
        try {
          await openRouteOnTv(deps, uid, `/picks/${pid}`);
          tv = { opened: true };
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== "no_tv")
            throw error;
          tv = {
            opened: false,
            reason:
              "No TV with Umbra is connected or it is offline: give the link instead.",
          };
        }
      }
      return {
        sent: true,
        id: pid,
        titles: items.length,
        link: pickLink,
        tv,
        say: "It is also on the Umbra home screen as «Від Claude».",
      };
    }
    case "list_picks": {
      const docs = await store.list(["users", uid, "picks"]);
      return {
        picks: docs
          .map((d) => ({
            id: d.id,
            title: String(d.fields.title ?? ""),
            note: String(d.fields.note ?? ""),
            created:
              typeof d.fields.createdAt === "number"
                ? new Date(d.fields.createdAt).toISOString().slice(0, 10)
                : "",
            at: typeof d.fields.createdAt === "number" ? d.fields.createdAt : 0,
            titles: (Array.isArray(d.fields.items) ? d.fields.items : []).map(
              (x) => {
                const i = x as Fields;
                return {
                  type: i.type,
                  id: i.id,
                  title: i.title,
                  reason: i.reason,
                };
              },
            ),
            link: `${site(deps)}#/picks/${d.id}`,
          }))
          .sort((x, y) => y.at - x.at)
          .map(({ at, ...rest }) => (void at, rest)),
      };
    }
    case "update_picks": {
      const pid = pickId(a.id);
      const path = ["users", uid, "picks", pid];
      const doc = await store.get(path);
      if (!doc) throw new ApiError(404, "not_found", "No such selection");
      const fields = { ...doc.fields };
      if (typeof a.title === "string" && a.title.trim())
        fields.title = a.title.trim().slice(0, 80);
      if (typeof a.note === "string") fields.note = a.note.trim().slice(0, 500);
      let items = (Array.isArray(fields.items) ? fields.items : []) as Fields[];
      if (Array.isArray(a.remove)) {
        const out = new Set(
          (a.remove as Args[]).map((x) => `${x.type}-${x.id}`),
        );
        items = items.filter((i) => !out.has(`${i.type}-${i.id}`));
      }
      if (Array.isArray(a.add)) {
        const have = new Set(items.map((i) => `${i.type}-${i.id}`));
        const fresh = (
          await pickItems(deps, (a.add as Args[]).slice(0, 20))
        ).filter((i) => !have.has(`${i.type}-${i.id}`));
        items = [...items, ...fresh];
      }
      fields.items = items.slice(0, 30);
      fields.updatedAt = new Date(deps.now());
      if (!(await store.set(path, fields, { updateTime: doc.updateTime })))
        throw new ApiError(
          409,
          "changed",
          "The selection changed meanwhile; try again",
        );
      return {
        saved: true,
        id: pid,
        titles: (fields.items as unknown[]).length,
        link: `${site(deps)}#/picks/${pid}`,
      };
    }
    case "open_picks": {
      const pid = pickId(a.id);
      if (!(await store.get(["users", uid, "picks", pid])))
        throw new ApiError(404, "not_found", "No such selection");
      const pickLink = `${site(deps)}#/picks/${pid}`;
      if (a.where === "phone")
        return {
          where: "phone",
          link: pickLink,
          say: "Give this link to the person.",
        };
      try {
        const r = await openRouteOnTv(deps, uid, `/picks/${pid}`);
        return { where: "tv", opened: true, tvs: r.sent };
      } catch (error) {
        if (error instanceof ApiError && error.code === "no_tv")
          return {
            where: "tv",
            opened: false,
            reason:
              "No TV with Umbra is connected or it is offline: give the link instead.",
            link: pickLink,
          };
        throw error;
      }
    }
    case "delete_picks": {
      const pid = pickId(a.id);
      const path = ["users", uid, "picks", pid];
      if (!(await store.get(path)))
        return { deleted: false, reason: "No such selection" };
      await store.remove(path);
      return { deleted: true };
    }
    case "get_updates": {
      const days = int(a.days, 1, 30) ?? 7;
      const today = deps.now();
      const within = (
        date: string | undefined,
        back: number,
        ahead: number,
      ) => {
        if (!date) return null;
        const diff = Math.round((Date.parse(date) - today) / 86400_000);
        return diff >= -back && diff <= ahead ? diff : null;
      };
      const items = await library(deps, uid);
      // Series being watched first, then the most recently finished ones.
      const shows = items
        .filter(
          (e) =>
            e.type === "tv" &&
            (e.status === "watching" || e.status === "watched"),
        )
        .sort(
          (x, y) =>
            Number(y.status === "watching") - Number(x.status === "watching"),
        )
        .slice(0, UPDATES_SHOWS);
      const waiting = items
        .filter((e) => e.status === "watchlist")
        .slice(0, UPDATES_WATCHLIST);
      type Ep = {
        air_date?: string;
        season_number: number;
        episode_number: number;
        name?: string;
      };
      const episodes = (
        await Promise.all(
          shows.map(async (e) => {
            try {
              const d = await tmdbDirect<{
                last_episode_to_air?: Ep | null;
                next_episode_to_air?: Ep | null;
              }>(deps, `/tv/${e.id}`);
              const ep = [d.last_episode_to_air, d.next_episode_to_air].find(
                (x) =>
                  x && within(x.air_date, days, Math.min(days, 7)) !== null,
              );
              if (!ep) return null;
              const inDays = within(ep.air_date, days, days)!;
              const seen =
                (e.season ?? 0) > ep.season_number ||
                ((e.season ?? 0) === ep.season_number &&
                  (e.episode ?? 0) >= ep.episode_number);
              return {
                type: "tv",
                id: e.id,
                title: e.title,
                episode: `S${ep.season_number}E${ep.episode_number}`,
                episode_title: ep.name || "",
                air_date: ep.air_date,
                aired: inDays <= 0,
                already_watched: seen,
                your_progress: e.season
                  ? `S${e.season}E${e.episode ?? 0}`
                  : null,
              };
            } catch {
              return null;
            }
          }),
        )
      ).filter(Boolean);
      const releases = (
        await Promise.all(
          waiting.map(async (e) => {
            try {
              const d = await tmdbDirect<
                TmdbItem & { next_episode_to_air?: Ep | null }
              >(deps, `/${e.type}/${e.id}`);
              const date =
                e.type === "movie"
                  ? d.release_date
                  : d.first_air_date || d.next_episode_to_air?.air_date;
              const inDays = within(date, days, 30);
              if (inDays === null) return null;
              return {
                type: e.type,
                id: e.id,
                title: e.title,
                date,
                released: inDays <= 0,
              };
            } catch {
              return null;
            }
          }),
        )
      ).filter(Boolean);
      return { days, new_episodes: episodes, watchlist_releases: releases };
    }
    case "open_title": {
      const type = media(a.type);
      const id = tmdbId(a.id);
      if (a.where !== "tv")
        return {
          where: "phone",
          link: link(deps, type, id),
          say: "Give this link to the person: it opens the card in Umbra.",
        };
      try {
        const r = await openOnTv(deps, uid, {
          type,
          id,
          app: a.app === "lampa" ? "lampa" : "umbra",
        });
        return { where: "tv", opened: true, tvs: r.sent };
      } catch (error) {
        if (error instanceof ApiError && error.code === "no_tv")
          return {
            where: "tv",
            opened: false,
            reason:
              "No TV with Umbra is connected to this account (or it is offline). Offer the phone link instead.",
            link: link(deps, type, id),
          };
        throw error;
      }
    }
  }
  throw new ApiError(400, "unknown_tool", `No tool ${name}`);
}

// ---- JSON-RPC over Streamable HTTP ----

type RpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const rpcResult = (id: RpcRequest["id"], result: unknown) => ({
  jsonrpc: "2.0",
  id,
  result,
});
const rpcError = (id: RpcRequest["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function answer(deps: Deps, uid: string, m: RpcRequest) {
  const id = m.id;
  switch (m.method) {
    case "initialize": {
      const asked = String(m.params?.protocolVersion ?? "");
      return rpcResult(id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "umbra", title: "Umbra", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const name = String(m.params?.name ?? "");
      if (!TOOLS.some((t) => t.name === name))
        return rpcError(id, -32602, `Unknown tool: ${name}`);
      const day = new Date(deps.now()).toISOString().slice(0, 10);
      if (!(await bump(deps, `mcp/${day}/${uid}`, DAILY_CALLS)))
        return rpcResult(id, {
          isError: true,
          content: [
            {
              type: "text",
              text: "Daily limit of Umbra calls reached; try tomorrow.",
            },
          ],
        });
      try {
        const data = await call(
          deps,
          uid,
          name,
          (m.params?.arguments ?? {}) as Args,
        );
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(data) }],
        });
      } catch (error) {
        // Say what went wrong: the assistant can tell the person or try again.
        const text =
          error instanceof ApiError
            ? `${error.code}: ${error.message}`
            : `Unexpected error: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
        if (!(error instanceof ApiError))
          console.error("mcp tool", name, error);
        return rpcResult(id, {
          isError: true,
          content: [{ type: "text", text }],
        });
      }
    }
    case "resources/list":
      return rpcResult(id, { resources: [] });
    case "prompts/list":
      return rpcResult(id, { prompts: [] });
  }
  return rpcError(id, -32601, `Method not found: ${m.method}`);
}

/** POST /mcp (and the 401 that starts sign-in). */
export async function mcp(
  deps: Deps,
  request: Request,
  origin: string,
): Promise<Response> {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const access = await checkAccess(deps, request.headers.get("Authorization"));
  if (!access) {
    const invalid = request.headers.has("Authorization")
      ? ', error="invalid_token"'
      : "";
    return json(
      { error: "unauthorized", message: "Connect your Umbra account" },
      401,
      {
        "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(origin)}"${invalid}`,
      },
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  const batch = Array.isArray(body);
  const messages = (batch ? body : [body]) as RpcRequest[];
  if (!messages.length || messages.length > 20)
    return json(rpcError(null, -32600, "Invalid request"), 400);
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== "object" || typeof m.method !== "string") {
      out.push(rpcError(null, -32600, "Invalid request"));
      continue;
    }
    // Notifications (no id) need no answer.
    if (m.id === undefined) continue;
    out.push(await answer(deps, access.u, m));
  }
  if (!out.length) return new Response(null, { status: 202 });
  return json(batch ? out : out[0], 200, { "Cache-Control": "no-store" });
}
