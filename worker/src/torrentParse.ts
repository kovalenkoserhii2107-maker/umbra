/*
 * Reading a Jackett-compatible parser's answer (Jackett, Jacred): what to
 * ask and what its releases tell. No links or magnets come out of here.
 * Used by the worker and, when the parser turns the worker away, by the app
 * itself (src/lib/releasesDirect.ts), so it depends on nothing.
 */

export type Wanted = {
  type: "movie" | "tv";
  title: string;
  original: string;
  year: number | null;
};

export function searchAddress(base: string, apiKey: string, q: Wanted) {
  const name = q.original || q.title;
  const url = new URL(`${base}/api/v2.0/indexers/all/results`);
  url.searchParams.set("apikey", apiKey || "null");
  url.searchParams.set(
    "Query",
    q.type === "movie" && q.year ? `${name} ${q.year}` : name,
  );
  // Jacred reads these to search more exactly; Jackett ignores them.
  url.searchParams.set("title", q.title);
  url.searchParams.set("title_original", q.original);
  if (q.year) url.searchParams.set("year", String(q.year));
  url.searchParams.set("is_serial", q.type === "tv" ? "2" : "1");
  return url.toString();
}

export function readAnswer(data: unknown, q: Wanted): TorrentSummary {
  const results = (data as { Results?: unknown } | null)?.Results;
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(results)
      ? results
      : [];
  const want = {
    title: q.title,
    original: q.original,
    year: q.year,
    tv: q.type === "tv",
  };
  return summarize(
    (rows as Raw[])
      .filter((x) => x && typeof x === "object")
      .map(parseRelease)
      .filter((x) => x.title && matches(x, want)),
  );
}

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
  /** Every release found, by quality, best first. */
  groups: QualityGroup[];
  /** The most seeded ones of each quality. */
  releases: Release[];
};

/** What there is in one quality: a line of the title card. */
export type QualityGroup = {
  /** 2160, 1080, 720; null — lower or not told. */
  quality: number | null;
  count: number;
  seeders: number;
  minSize: number;
  maxSize: number;
  hdr: boolean;
  dv: boolean;
  ukrainian: boolean;
  dubbed: boolean;
  /** Some other voice-over. */
  voiced: boolean;
};

const UKRAINIAN = "Українська";
const DUBBED = "Дубляж";

const tier = (r: Release) => ((r.quality ?? 0) >= 720 ? r.quality : null);

function byTier(releases: Release[]) {
  const map = new Map<number | null, Release[]>();
  for (const r of releases) map.set(tier(r), [...(map.get(tier(r)) ?? []), r]);
  return [...map]
    .sort((a, b) => (b[0] ?? 0) - (a[0] ?? 0))
    .map(
      ([quality, list]) =>
        [quality, [...list].sort((a, b) => b.seeders - a.seeders)] as const,
    );
}

/** Lines of the title card; what nobody shares counts only when all is so. */
export function groupsOf(releases: Release[]): QualityGroup[] {
  // A camera copy named 1080p is not 1080p, once there is anything better.
  const real = releases.filter((r) => r.source !== "cam");
  return byTier(real.length ? real : releases).map(([quality, list]) => {
    const alive = list.filter((r) => r.seeders > 0);
    const use = alive.length ? alive : list;
    const sizes = use.map((r) => r.size).filter((x) => x > 0);
    return {
      quality,
      count: list.length,
      seeders: use[0]?.seeders ?? 0,
      minSize: sizes.length ? Math.min(...sizes) : 0,
      maxSize: sizes.length ? Math.max(...sizes) : 0,
      hdr: use.some((r) => r.hdr),
      dv: use.some((r) => r.hdr === "dv"),
      ukrainian: use.some((r) => r.voices.includes(UKRAINIAN)),
      dubbed: use.some((r) => r.voices.includes(DUBBED)),
      voiced: use.some((r) =>
        r.voices.some((v) => v !== UKRAINIAN && v !== DUBBED),
      ),
    };
  });
}

/** Of each quality: the most seeded, and the most seeded in Ukrainian. */
function shortlist(releases: Release[]) {
  return byTier(releases).flatMap(([, list]) => {
    const top = list.slice(0, 8);
    const own = list
      .filter((r) => r.voices.includes(UKRAINIAN) && !top.includes(r))
      .slice(0, 3);
    return [...top, ...own];
  });
}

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
  [
    /(^|[^a-z])(\d ?x ?)?ukr(ainian)?([^a-z]|$)|украин|україн|\bua\b/i,
    "Українська",
  ],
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
  // «Sub (Rus, Ukr, Eng)» names the subtitles, not the voices.
  const spoken = title.replace(
    /(\bsubs?\b|\bsubtitles?\b|субтитр\S*)[^|\]]*/gi,
    " ",
  );
  for (const [re, name] of VOICES) if (re.test(spoken)) voices.add(name);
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
    groups: groupsOf(releases),
    releases: shortlist(releases),
  };
}
