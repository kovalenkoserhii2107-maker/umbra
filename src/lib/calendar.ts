import {
  byDate,
  calendarRange,
  movieEvents,
  seasonToAsk,
  showEvents,
  type CalendarEvent,
} from "../../worker/src/calendarEvents";
import type { LibraryItem } from "./library";
import { daysUntil } from "./releases";
import { tmdb } from "./tmdb";
import { tvApi } from "./tv";

export {
  eventLabel,
  type CalendarEvent,
} from "../../worker/src/calendarEvents";

const RANK = { watching: 0, watchlist: 1, watched: 2, dropped: 9 } as const;
const MAX_TITLES = 150;

/** Titles with something to wait for: the watchlist and every series. */
export const calendarItems = (items: LibraryItem[]) =>
  items
    .filter(
      (x) =>
        x.status === "watchlist" || (x.type === "tv" && x.status !== "dropped"),
    )
    .sort((a, b) => RANK[a.status] - RANK[b.status])
    .slice(0, MAX_TITLES);

/** Names an answer of loadCalendar, for the cache shared by the screens. */
export const calendarKey = (
  uid: string | null,
  items: LibraryItem[],
  region: string,
  today: string,
) =>
  `calendar:${uid ?? ""}:${region}:${today}:${calendarItems(items)
    .map((x) => `${x.type}-${x.id}`)
    .join()}`;

/** Everything that comes out for the collection, by date. */
export async function loadCalendar(
  items: LibraryItem[],
  region: string,
  today: string,
): Promise<CalendarEvent[]> {
  const range = calendarRange(today);
  let failed = 0;
  const wanted = calendarItems(items);
  const lists = await Promise.all(
    wanted.map(async (x) => {
      const item = { id: x.id, title: x.title };
      try {
        if (x.type === "movie")
          return movieEvents(
            item,
            await tmdb.movieReleases(x.id),
            region,
            range,
          );
        const show = await tmdb.showAirDates(x.id);
        const n = seasonToAsk(show, range);
        const season =
          n === null ? null : await tvApi.season(x.id, n).catch(() => null);
        return showEvents(item, show, season?.episodes ?? null, range);
      } catch {
        failed++;
        return [];
      }
    }),
  );
  if (wanted.length && failed === wanted.length) throw new Error("NETWORK");
  return lists.flat().sort(byDate);
}

/** Events by day, in order. */
export function byDay(events: CalendarEvent[]) {
  const days = new Map<string, CalendarEvent[]>();
  for (const e of events) days.set(e.date, [...(days.get(e.date) ?? []), e]);
  return [...days];
}

const MONTHS = [
  "Січень",
  "Лютий",
  "Березень",
  "Квітень",
  "Травень",
  "Червень",
  "Липень",
  "Серпень",
  "Вересень",
  "Жовтень",
  "Листопад",
  "Грудень",
];

export type Period = { key: string; title: string; events: CalendarEvent[] };

/**
 * What is ahead in stretches that matter to a person, only those with
 * something in them: today and tomorrow, the week, then month by month.
 */
export function periods(events: CalendarEvent[], today: string): Period[] {
  const out = new Map<string, Period>();
  const thisMonth = today.slice(0, 7);
  for (const e of events) {
    const days = daysUntil(e.date, today);
    if (days < 0) continue;
    const month = e.date.slice(0, 7);
    const [year, m] = month.split("-");
    const name = MONTHS[Number(m) - 1];
    const [key, title] =
      days <= 1
        ? ["soon", "Сьогодні й завтра"]
        : days <= 7
          ? ["week", "Найближчий тиждень"]
          : [
              month,
              month === thisMonth
                ? "До кінця місяця"
                : year === today.slice(0, 4)
                  ? name
                  : `${name} ${year}`,
            ];
    const period = out.get(key) ?? { key, title, events: [] };
    period.events.push(e);
    out.set(key, period);
  }
  return [...out.values()];
}

/** What came out lately and can be watched now, the newest first. */
export const justOut = (events: CalendarEvent[], today: string) =>
  events.filter((e) => e.date < today).reverse();

/** A title once, with its nearest event: for rows of posters. */
export function oncePerTitle(events: CalendarEvent[]) {
  const seen = new Set<string>();
  return events.filter((e) => {
    const key = `${e.type}-${e.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const WEEKDAYS = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];
const SHORT_MONTHS = [
  "січ",
  "лют",
  "бер",
  "кві",
  "тра",
  "чер",
  "лип",
  "сер",
  "вер",
  "жов",
  "лис",
  "гру",
];

/** 2026-12-25 → { day: "25", month: "гру", weekday: "пт" }. */
export function dayParts(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return {
    day: String(d),
    month: SHORT_MONTHS[m - 1],
    weekday: WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()],
  };
}
