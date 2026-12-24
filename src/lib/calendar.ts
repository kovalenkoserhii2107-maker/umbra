import {
  byDate,
  calendarRange,
  movieEvents,
  seasonToAsk,
  showEvents,
  type CalendarEvent,
} from "../../worker/src/calendarEvents";
import type { LibraryItem } from "./library";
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

/** A month as weeks from Monday; null — a day of another month. */
export function monthGrid(month: string): Array<string | null> {
  const [y, m] = month.split("-").map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: Array<string | null> = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from(
      { length: count },
      (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`,
    ),
  ];
  while (cells.length % 7) cells.push(null);
  return cells;
}

export function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}
