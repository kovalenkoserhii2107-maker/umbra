/*
 * What comes out and when: events of a film or a series from TMDB's answers,
 * and the .ics file made of them. Used by the calendar page and by the
 * worker's subscription, so it depends on nothing.
 */

export type CalendarKind =
  | "episode"
  /** The first episode of a season, or of the whole series. */
  | "season"
  | "series"
  /** In cinemas. */
  | "cinema"
  /** Online: to buy, rent or stream. */
  | "digital";

export type CalendarEvent = {
  /** YYYY-MM-DD. */
  date: string;
  type: "movie" | "tv";
  id: number;
  title: string;
  kind: CalendarKind;
  season?: number;
  /** First and last episode of that day. */
  episode?: number;
  lastEpisode?: number;
  /** The episode's name, when there is one episode that day. */
  name?: string;
  /** The country of the date, when it is not the person's own. */
  country?: string;
};

type EpisodeLike = {
  air_date?: string | null;
  season_number: number;
  episode_number: number;
  name?: string;
};

type ShowLike = {
  first_air_date?: string;
  next_episode_to_air?: EpisodeLike | null;
  last_episode_to_air?: EpisodeLike | null;
};

type MovieLike = {
  release_date?: string;
  release_dates?: {
    results: Array<{
      iso_3166_1: string;
      release_dates: Array<{ release_date: string; type: number }>;
    }>;
  };
};

const DATE = /^\d{4}-\d{2}-\d{2}/;
const day = (v?: string | null) => (v && DATE.test(v) ? v.slice(0, 10) : null);

export function shiftDay(iso: string, days: number) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** How far the calendar looks: what just came out and the year ahead. */
export const calendarRange = (today: string) => ({
  from: shiftDay(today, -14),
  to: shiftDay(today, 400),
});
type Range = ReturnType<typeof calendarRange>;

const inside = (date: string | null, r: Range): date is string =>
  Boolean(date && date >= r.from && date <= r.to);

/** The season worth asking for: the one with episodes near today. */
export function seasonToAsk(show: ShowLike, range: Range): number | null {
  const next = show.next_episode_to_air;
  if (next && inside(day(next.air_date), range)) return next.season_number;
  const last = show.last_episode_to_air;
  if (last && inside(day(last.air_date), range)) return last.season_number;
  return null;
}

/** A series' days; `season` is its season with all episodes, when known. */
export function showEvents(
  item: { id: number; title: string },
  show: ShowLike,
  season: EpisodeLike[] | null,
  range: Range,
): CalendarEvent[] {
  const known = [
    show.last_episode_to_air,
    show.next_episode_to_air,
    ...(season ?? []),
  ].filter((e): e is EpisodeLike => Boolean(e));
  const byDay = new Map<string, Map<string, EpisodeLike>>();
  for (const e of known) {
    const date = day(e.air_date);
    if (!inside(date, range) || e.season_number < 1) continue;
    const list = byDay.get(date) ?? new Map<string, EpisodeLike>();
    list.set(`${e.season_number}-${e.episode_number}`, e);
    byDay.set(date, list);
  }
  const events: CalendarEvent[] = [];
  for (const [date, map] of byDay) {
    const list = [...map.values()].sort(
      (a, b) =>
        a.season_number - b.season_number ||
        a.episode_number - b.episode_number,
    );
    const first = list[0];
    const last = list[list.length - 1];
    events.push({
      date,
      type: "tv",
      ...item,
      kind:
        first.episode_number === 1
          ? first.season_number === 1
            ? "series"
            : "season"
          : "episode",
      season: first.season_number,
      episode: first.episode_number,
      ...(last !== first && last.season_number === first.season_number
        ? { lastEpisode: last.episode_number }
        : {}),
      ...(list.length === 1 && first.name ? { name: first.name } : {}),
    });
  }
  // Announced with a date, but no episodes listed yet.
  const premiere = day(show.first_air_date);
  if (!events.length && inside(premiere, range))
    events.push({
      date: premiere,
      type: "tv",
      ...item,
      kind: "series",
      season: 1,
    });
  return events;
}

/** TMDB release types: 2 limited, 3 theatrical, 4 digital, 6 TV or stream. */
const CINEMA = [3, 2];
const DIGITAL = [4, 6];

/** A film's days: in cinemas and online, in the person's country first. */
export function movieEvents(
  item: { id: number; title: string },
  movie: MovieLike,
  region: string,
  range: Range,
): CalendarEvent[] {
  const earliest = (country: string, types: number[]) =>
    (movie.release_dates?.results ?? [])
      .filter((r) => r.iso_3166_1 === country)
      .flatMap((r) => r.release_dates)
      .filter((r) => types.includes(r.type))
      .map((r) => day(r.release_date))
      .filter((d): d is string => d !== null)
      .sort()[0] ?? null;
  const events: CalendarEvent[] = [];
  const add = (
    kind: CalendarKind,
    types: number[],
    fallback: string | null,
  ) => {
    const own = earliest(region, types);
    const abroad = own ? null : earliest("US", types);
    const date = own ?? abroad ?? fallback;
    if (!inside(date, range)) return;
    events.push({
      date,
      type: "movie",
      ...item,
      kind,
      ...(abroad && region !== "US" ? { country: "US" } : {}),
    });
  };
  add("cinema", CINEMA, null);
  add("digital", DIGITAL, null);
  const primary = day(movie.release_date);
  const dated = earliest(region, [...CINEMA, ...DIGITAL]);
  if (!events.length && !dated && inside(primary, range))
    events.push({ date: primary, type: "movie", ...item, kind: "cinema" });
  return events;
}

const ORDER: CalendarKind[] = [
  "series",
  "season",
  "episode",
  "cinema",
  "digital",
];
export const byDate = (a: CalendarEvent, b: CalendarEvent) =>
  a.date.localeCompare(b.date) ||
  ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
  a.title.localeCompare(b.title);

/** "сезон 2, серії 1–8", "прем'єра в кіно". */
export function eventLabel(e: CalendarEvent) {
  const where = e.country === "US" ? " (дата США)" : "";
  if (e.kind === "cinema") return `прем'єра в кіно${where}`;
  if (e.kind === "digital") return `вихід онлайн${where}`;
  const episodes = e.episode
    ? e.lastEpisode
      ? `серії ${e.episode}–${e.lastEpisode}`
      : `серія ${e.episode}`
    : "";
  if (e.kind === "series")
    return ["прем'єра серіалу", episodes].filter(Boolean).join(", ");
  return [`сезон ${e.season}`, episodes].filter(Boolean).join(", ");
}

const escape = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/([,;])/g, "\\$1")
    .replace(/\r?\n/g, "\\n");

/** Lines of an .ics file are at most 75 bytes, longer ones are folded. */
function fold(line: string) {
  const encoder = new TextEncoder();
  const out: string[] = [];
  let part = "";
  let size = 0;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    if (size + n > 74) {
      out.push(part);
      part = " ";
      size = 1;
    }
    part += ch;
    size += n;
  }
  return [...out, part].join("\r\n");
}

/** The whole calendar as an .ics file; `site` ends with a slash. */
export function toIcs(events: CalendarEvent[], site: string, now: number) {
  const stamp = new Date(now)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+/, "");
  const compact = (iso: string) => iso.replace(/-/g, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Umbra//Calendar//UK",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Umbra: прем'єри",
    "REFRESH-INTERVAL;VALUE=DURATION:PT12H",
    "X-PUBLISHED-TTL:PT12H",
  ];
  for (const e of [...events].sort(byDate)) {
    const link = `${site}#/title/${e.type}/${e.id}`;
    // The same event keeps its id when its date moves.
    const uid = [
      e.type,
      e.id,
      e.kind === "cinema" || e.kind === "digital"
        ? e.kind
        : `s${e.season ?? 0}e${e.episode ?? 0}`,
    ].join("-");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}@umbra`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(e.date)}`,
      `DTEND;VALUE=DATE:${compact(shiftDay(e.date, 1))}`,
      `SUMMARY:${escape(`${e.title}: ${eventLabel(e)}`)}`,
      `DESCRIPTION:${escape([e.name, link].filter(Boolean).join("\n"))}`,
      `URL:${link}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
