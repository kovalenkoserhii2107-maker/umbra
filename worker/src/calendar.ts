import type { Deps } from "./env";
import {
  calendarRange,
  movieEvents,
  seasonToAsk,
  showEvents,
  toIcs,
  type CalendarEvent,
} from "./calendarEvents";
import { firestore } from "./firestore";
import { ApiError, cacheKey } from "./http";
import { library, site, tmdbDirect } from "./mcp";

/*
 * The premieres of the person's collection as a calendar the phone
 * subscribes to: it asks for the file by itself, so the address holds a
 * secret key instead of a sign-in. The key is made on first use and can be
 * replaced, which cuts off the old address.
 */

const REGIONS = ["UA", "US", "GB", "DE", "PL"];
const regionOf = (v: string | null) => (v && REGIONS.includes(v) ? v : "UA");

const place = (uid: string) => ["users", uid, "assistant", "calendar"];

/** The address of the person's calendar; `fresh` replaces the key. */
export async function calendarLink(
  deps: Deps,
  uid: string,
  origin: string,
  region: string | null,
  fresh = false,
) {
  const store = firestore(deps);
  const doc = fresh ? null : await store.get(place(uid));
  let key = typeof doc?.fields.key === "string" ? doc.fields.key : "";
  if (!/^[a-f0-9]{32}$/.test(key)) {
    key = crypto.randomUUID().replace(/-/g, "");
    await store.set(place(uid), { key, createdAt: new Date(deps.now()) });
  }
  return {
    url: `${origin}/calendar/${uid}/${key}.ics?region=${regionOf(region)}`,
  };
}

export const CALENDAR_PATH =
  /^\/calendar\/([A-Za-z0-9_-]{1,128})\/([a-f0-9]{32})\.ics$/;

/** Calls to TMDB per request: a Worker may make 50 in all. */
const BUDGET = 38;
const AT_ONCE = 6;
/** A title's dates are asked again after this long. */
const FRESH = 20 * 3600_000;
const KEEP = 30 * 86400;

type Kept = Record<string, { at: number; events: CalendarEvent[] }>;

export async function calendarFile(
  deps: Deps,
  uid: string,
  key: string,
  regionParam: string | null,
): Promise<Response> {
  const doc = await firestore(deps).get(place(uid));
  if (!doc || doc.fields.key !== key)
    throw new ApiError(404, "no_calendar", "No such calendar");
  const region = regionOf(regionParam);
  const now = deps.now();
  const range = calendarRange(new Date(now).toISOString().slice(0, 10));
  const rank = { watching: 0, watchlist: 1, watched: 2, dropped: 9 } as const;
  const items = (await library(deps, uid))
    .filter(
      (e) =>
        e.status === "watchlist" || (e.type === "tv" && e.status !== "dropped"),
    )
    .sort((a, b) => rank[a.status] - rank[b.status]);

  // What was learned before: with a large collection each visit asks about
  // the titles that waited longest, and the rest keep their dates.
  const memory = cacheKey(`calendar/${uid}/${region}`);
  const hit = await deps.cache?.match(memory);
  const kept: Kept = hit ? ((await hit.json()) as Kept) : {};
  const stale = items
    .filter((e) => now - (kept[`${e.type}-${e.id}`]?.at ?? 0) > FRESH)
    .sort(
      (a, b) =>
        (kept[`${a.type}-${a.id}`]?.at ?? 0) -
        (kept[`${b.type}-${b.id}`]?.at ?? 0),
    );
  let budget = BUDGET;
  const ask = <T>(path: string, params?: Record<string, string>) => {
    budget--;
    return tmdbDirect<T>(deps, path, params);
  };
  for (let i = 0; i < stale.length && budget >= AT_ONCE * 2; i += AT_ONCE)
    await Promise.all(
      stale.slice(i, i + AT_ONCE).map(async (e) => {
        try {
          let events: CalendarEvent[];
          if (e.type === "movie")
            events = movieEvents(
              { id: e.id, title: e.title },
              await ask(`/movie/${e.id}`, {
                append_to_response: "release_dates",
              }),
              region,
              range,
            );
          else {
            const show = await ask<Parameters<typeof showEvents>[1]>(
              `/tv/${e.id}`,
            );
            const n = seasonToAsk(show, range);
            const season =
              n === null
                ? null
                : await ask<{ episodes?: Parameters<typeof showEvents>[2] }>(
                    `/tv/${e.id}/season/${n}`,
                  ).catch(() => null);
            events = showEvents(
              { id: e.id, title: e.title },
              show,
              season?.episodes ?? null,
              range,
            );
          }
          kept[`${e.type}-${e.id}`] = { at: now, events };
        } catch {
          /* the dates known before stay */
        }
      }),
    );
  // Only titles still in the collection.
  const wanted = new Set(items.map((e) => `${e.type}-${e.id}`));
  for (const k of Object.keys(kept)) if (!wanted.has(k)) delete kept[k];
  if (deps.cache && stale.length)
    deps.waitUntil(
      deps.cache.put(
        memory,
        new Response(JSON.stringify(kept), {
          headers: { "Cache-Control": `public, max-age=${KEEP}` },
        }),
      ),
    );
  const events = Object.values(kept)
    .flatMap((k) => k.events)
    .filter((e) => e.date >= range.from && e.date <= range.to);
  return new Response(toIcs(events, site(deps), now), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="umbra.ics"',
      "Cache-Control": "private, max-age=3600",
    },
  });
}
