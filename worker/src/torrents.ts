import type { Deps, Env } from "./env";
import { ApiError, bump, cached } from "./http";

/*
 * What releases of a title exist on the trackers, through a Jackett-
 * compatible parser (Jackett itself or a public Jacred). Only facts for the
 * title card: quality, source, HDR, voice-overs, size, seeders. No links
 * or magnets leave the worker. Answers are kept six hours; a daily cap
 * keeps a public parser from being hammered.
 */

const DEFAULT_DAILY = 300;
const TTL = 6 * 3600;

export type Release = {
  title: string;
  tracker: string;
  size: number;
  seeders: number;
  peers: number;
  date: string | null;
  /** 2160, 1080, 720, 480 or null when the name does not say. */
  quality: number | null;
  hdr: "dv" | "hdr" | null;
  source:
    | "remux"
    | "bluray"
    | "bdrip"
    | "web-dl"
    | "webrip"
    | "hdtv"
    | "dvd"
    | "cam"
    | null;
  voices: string[];
  subtitles: boolean;
  audio: string[];
};

export type TorrentSummary = {
  count: number;
  best: number | null;
  hdr: boolean;
  dv: boolean;
  /** Only camera copies so far (a film still in cinemas). */
  camOnly: boolean;
  maxSeeders: number;
  voices: string[];
  releases: Release[];
};

type Raw = Record<string, unknown>;

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

/** Voice-over kinds and well-known studios, as release names write them. */
const VOICES: Array<[RegExp, string]> = [
  [/\bdub\b|дубл/i, "Дубляж"],
  [/\bmvo\b|многоголос|багатоголос/i, "Багатоголосий"],
  [/\bdvo\b|двухголос|двоголос/i, "Двоголосий"],
  [/\bavo\b|авторск|одноголос/i, "Авторський"],
  [/\bukr\b|украин|україн|\bua\b/i, "Українська"],
  [/lostfilm/i, "LostFilm"],
  [/hdrezka|rezka/i, "HDRezka"],
  [/newstudio/i, "NewStudio"],
  [/кубик в кубе|kubik/i, "Кубик в Кубе"],
  [/jaskier/i, "Jaskier"],
  [/alexfilm/i, "AlexFilm"],
  [/red head sound|rhs\b/i, "Red Head Sound"],
  [/tvshows/i, "TVShows"],
  [/novamedia|nova media/i, "NovaMedia"],
  [/coldfilm/i, "ColdFilm"],
  [/baibako/i, "BaibaKo"],
  [/пифагор|pifagor/i, "Пифагор"],
  [/кравец|kravec/i, "Кравец"],
  [/сыендук|syenduk/i, "Сыендук"],
  [/гоблин|goblin|пучков/i, "Гоблин"],
  [/\bsdi\b|sdi media/i, "SDI Media"],
];

const AUDIO: Array<[RegExp, string]> = [
  [/atmos/i, "Atmos"],
  [/truehd/i, "TrueHD"],
  [/dts[- ]?(hd|x)?/i, "DTS"],
  [/\b(5\.1|7\.1)\b/, "5.1+"],
];

/** Everything the name of a release tells, plus Jacred's own fields. */
export function parseRelease(raw: Raw): Release {
  const title = String(raw.Title ?? raw.title ?? "").trim();
  const info = (raw.info ?? {}) as Raw;
  const q = num(info.quality);
  const quality =
    q >= 2160 || /2160p|\b4k\b|\buhd\b/i.test(title)
      ? 2160
      : q >= 1080 || /1080[pi]/i.test(title)
        ? 1080
        : q >= 720 || /720p/i.test(title)
          ? 720
          : q > 0 || /480p|dvdrip|\bsd\b/i.test(title)
            ? 480
            : null;
  const videotype = String(info.videotype ?? "").toLowerCase();
  const hdr = /dolby ?vision|\bdv\b|\bdovi\b/i.test(title)
    ? "dv"
    : /\bhdr(10\+?)?\b/i.test(title) || videotype === "hdr"
      ? "hdr"
      : null;
  const source = /remux/i.test(title)
    ? "remux"
    : /\bbdrip\b|\bbrrip\b|\bhdrip\b/i.test(title)
      ? "bdrip"
      : /blu-?ray|\bbd\b|bdmv|\bdisc\b/i.test(title)
        ? "bluray"
        : /web-?dl/i.test(title)
          ? "web-dl"
          : /webrip|\bweb\b/i.test(title)
            ? "webrip"
            : /hdtv/i.test(title)
              ? "hdtv"
              : /dvd/i.test(title)
                ? "dvd"
                : /\b(cam|ts|telesync|camrip|tc)\b|экранк/i.test(title)
                  ? "cam"
                  : null;
  const voices = new Set<string>();
  for (const [re, name] of VOICES) if (re.test(title)) voices.add(name);
  const extra = info.voices;
  if (Array.isArray(extra))
    for (const v of extra)
      if (typeof v === "string" && v.trim()) voices.add(v.trim());
  const audio = AUDIO.filter(([re]) => re.test(title)).map(([, n]) => n);
  const date = String(raw.PublishDate ?? raw.publishDate ?? "").slice(0, 10);
  return {
    title,
    tracker: String(raw.Tracker ?? raw.tracker ?? "").trim(),
    size: num(raw.Size ?? raw.size),
    seeders: num(raw.Seeders ?? raw.seeders ?? raw.sid),
    peers: num(raw.Peers ?? raw.peers ?? raw.pir),
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    quality,
    hdr,
    source,
    voices: [...voices].slice(0, 6),
    subtitles: /\bsub|субт/i.test(title),
    audio: [...new Set(audio)],
  };
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-яіїєґ0-9]+/gi, " ")
    .trim();

/** Is this release about the title asked for (and not a namesake)? */
export function matches(
  release: Release,
  want: { title: string; original: string; year: number | null; tv: boolean },
) {
  const name = ` ${norm(release.title)} `;
  const titles = [want.title, want.original]
    .map(norm)
    .filter((t) => t.length >= 2);
  if (!titles.some((t) => name.includes(` ${t} `) || name.includes(` ${t}`)))
    return false;
  if (want.tv || !want.year) return true;
  const years = (release.title.match(/\b(19|20)\d{2}\b/g) ?? []).map(Number);
  return !years.length || years.some((y) => Math.abs(y - want.year!) <= 1);
}

export function summarize(releases: Release[]): TorrentSummary {
  const sorted = [...releases].sort(
    (a, b) => (b.quality ?? 0) - (a.quality ?? 0) || b.seeders - a.seeders,
  );
  const alive = releases.filter((r) => r.seeders > 0);
  const voices = new Map<string, number>();
  for (const r of alive)
    for (const v of r.voices)
      voices.set(v, (voices.get(v) ?? 0) + r.seeders + 1);
  return {
    count: releases.length,
    best: alive.length
      ? Math.max(...alive.map((r) => r.quality ?? 0)) || null
      : null,
    hdr: alive.some((r) => r.hdr),
    dv: alive.some((r) => r.hdr === "dv"),
    camOnly: releases.length > 0 && releases.every((r) => r.source === "cam"),
    maxSeeders: Math.max(0, ...releases.map((r) => r.seeders)),
    voices: [...voices]
      .sort((a, b) => b[1] - a[1])
      .map(([v]) => v)
      .slice(0, 8),
    releases: sorted.slice(0, 40),
  };
}

/** An own parser from the secrets, else the public one. */
export const parserUrl = (env: Env) =>
  (env.JACKETT_URL || env.TORRENT_PARSER_URL || "").trim().replace(/\/+$/, "");

export async function torrentsFor(
  deps: Deps,
  q: {
    type: "movie" | "tv";
    id: number;
    title: string;
    original: string;
    year: number | null;
  },
): Promise<string> {
  const base = parserUrl(deps.env);
  if (!/^https:\/\//.test(base))
    throw new ApiError(503, "torrents_not_configured", "No parser address");
  const key = `torrents/${q.type}/${q.id}`;
  const { body } = await cached(deps, key, TTL, async () => {
    const limit = Number(deps.env.TORRENTS_DAILY_LIMIT ?? DEFAULT_DAILY);
    const day = new Date(deps.now()).toISOString().slice(0, 10);
    if (!(await bump(deps, `torrents/day/${day}`, limit)))
      throw new ApiError(429, "torrents_limit", "Daily limit reached");
    const name = q.original || q.title;
    const url = new URL(`${base}/api/v2.0/indexers/all/results`);
    url.searchParams.set("apikey", deps.env.JACKETT_API_KEY || "null");
    url.searchParams.set(
      "Query",
      q.type === "movie" && q.year ? `${name} ${q.year}` : name,
    );
    // Jacred reads these to search more exactly; Jackett ignores them.
    url.searchParams.set("title", q.title);
    url.searchParams.set("title_original", q.original);
    if (q.year) url.searchParams.set("year", String(q.year));
    url.searchParams.set("is_serial", q.type === "tv" ? "2" : "1");
    let r: Response;
    try {
      r = await deps.fetch(url.toString(), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiError(504, "torrents_timeout", "The parser did not answer");
    }
    if (!r.ok) throw new ApiError(502, "torrents_error", `Parser ${r.status}`);
    const data = (await r.json().catch(() => null)) as
      { Results?: unknown } | unknown[] | null;
    const rows = Array.isArray(data)
      ? data
      : Array.isArray((data as { Results?: unknown })?.Results)
        ? (data as { Results: unknown[] }).Results
        : [];
    const want = {
      title: q.title,
      original: q.original,
      year: q.year,
      tv: q.type === "tv",
    };
    const releases = (rows as Raw[])
      .filter((x) => x && typeof x === "object")
      .map(parseRelease)
      .filter((x) => x.title && matches(x, want));
    return JSON.stringify(summarize(releases));
  });
  return body;
}
