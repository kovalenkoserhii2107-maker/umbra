import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useAsync } from "../components";
import { FEEDS, loadFeedPage, type FeedId } from "../lib/feeds";
import {
  likedSeeds,
  loadForYou,
  pickKey,
  rankForYou,
  spotlightMemory,
  takeTurns,
  tasteGenres,
  tasteSeed,
} from "../lib/spotlight";
import { loadShelf, shelfOrder, type ShelfId } from "../lib/shelves";
import { loadMdbList, mdbShelfLists } from "../lib/mdblist";
import { isFresh, picksAsItems, useAllPicks, usePicks } from "../lib/picks";
import {
  calendarKey,
  dayParts,
  eventLabel,
  justOut,
  loadCalendar,
  oncePerTitle,
  periods,
  type CalendarEvent,
} from "../lib/calendar";
import { localIso, relativeDay } from "../lib/releases";
import { useAdvice } from "../lib/useAdvice";
import {
  continueWatching,
  episodeLabel,
  loadWatchingShows,
} from "../lib/tracking";
import { tmdb, type MediaType, type TmdbItem } from "../lib/tmdb";
import { byCatalogRank } from "../lib/rank";
import { useAppState, type LibraryItem } from "../state";
import { cardsOf, fromLibrary, type Card, type CardRow } from "./cards";
import { RowsScreen } from "./RowsScreen";
import { Pill } from "./ui";
import { useTvBack } from "../components/TvFocus";
import { useLibraryMeta } from "../lib/meta";
import {
  DECADES,
  RATING_BANDS,
  SORTS,
  filterCollection,
  genresOf,
  type CollectionFilters,
} from "../lib/collection";

const recent = (a: LibraryItem, b: LibraryItem) => b.updatedAt - a.updatedAt;

/** MDBList's lists go after the first six shelves. */
const withLists = (shelves: CardRow[], lists: CardRow[]) => [
  ...shelves.slice(0, 6),
  ...lists,
  ...shelves.slice(6),
];

function useFeed(id: FeedId, seed?: { type: MediaType; id: number }) {
  const key = seed ? `tv:feed:${id}:${seed.type}:${seed.id}` : `tv:feed:${id}`;
  return useAsync(
    () => loadFeedPage(id, 1, seed),
    [id, seed?.type, seed?.id],
    key,
  );
}

/** Loaded shelves, kept while the app is open. */
const shelfPages = new Map<string, { at: number; items: TmdbItem[] }>();
const SHELF_FRESH = 30 * 60_000;

/**
 * Shelves appear from the top down as they load: one that is slow does not
 * hold back those above it, and none slips in above where the person is.
 */
function useShelves(order: ShelfId[]): Partial<Record<string, TmdbItem[]>> {
  const key = order.join();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer = 0;
    // Several at once, not a redraw for each.
    const show = () => {
      if (!alive || timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        setVersion((n) => n + 1);
      }, 300);
    };
    for (const id of order) {
      const kept = shelfPages.get(id);
      if (kept && Date.now() - kept.at < SHELF_FRESH) continue;
      void loadShelf(id)
        .then((page) =>
          shelfPages.set(id, { at: Date.now(), items: page.results }),
        )
        // Left out this time; the next visit to the screen asks again.
        .catch(() => {
          if (!kept) shelfPages.set(id, { at: 0, items: [] });
        })
        .then(show);
    }
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);
  return useMemo(() => {
    const out: Partial<Record<string, TmdbItem[]>> = {};
    for (const id of order) {
      const kept = shelfPages.get(id);
      if (!kept) break;
      out[id] = kept.items;
    }
    return out;
  }, [key, version]);
}

const feedRow = (id: FeedId, data: { results: TmdbItem[] } | null): CardRow => {
  const meta = FEEDS.find((f) => f.id === id)!;
  return {
    key: id,
    title: meta.title,
    cards: cardsOf(data?.results ?? [], meta.type),
  };
};

/** Стрічка: a personal pick first, then what you watch and want to, then the catalog. */
export function TvHome() {
  const { uid, libraryReady, items } = useAppState();
  const seed = tasteSeed(items);
  const today = localIso(new Date());
  const likedKey = likedSeeds(items, today)
    .map((x) => `${x.type}-${x.id}`)
    .join();
  const [memory] = useState(spotlightMemory.read);
  const sent = useAllPicks(uid, 60);
  const latestPicks =
    sent?.find((p) => isFresh(p, 7) && p.items.length) ?? null;
  const advice = useAdvice(uid, sent, items, libraryReady);
  const advisedKey = advice.queue
    .slice(0, 20)
    .map((x) => x.key)
    .join();
  const advised = useMemo(() => advice.queue.slice(0, 20), [advisedKey]);
  const watchingItems = items.filter(
    (x) => x.type === "tv" && x.status === "watching",
  );
  const watchingKey = watchingItems.map((x) => x.id).join();
  const trending = useFeed("trending");
  const theaters = useFeed("theaters");
  const forYou = useAsync(
    () => loadForYou(items, today),
    [likedKey, today],
    `tv:foryou:${uid ?? ""}:${today}:${likedKey}`,
  );
  const shows = useAsync(
    () => loadWatchingShows(items),
    [watchingKey],
    `tv:watching:${uid ?? ""}:${watchingKey}`,
  );
  const airing = useFeed("airing");
  const recs = useAsync(
    () =>
      seed
        ? loadFeedPage("recs", 1, { type: seed.type, id: seed.id })
        : Promise.resolve(null),
    [seed?.type, seed?.id],
    `tv:recs:${seed?.type ?? ""}:${seed?.id ?? ""}`,
  );
  // Genre and theme shelves, after the top rails, in the order they stand.
  const order = shelfOrder(forYou.data ? tasteGenres(forYou.data.recs) : null);
  const shelves = useShelves(order.map((x) => x.id));
  // Popular public lists from MDBList, with their first page.
  const mdbLists = useAsync(
    async () => {
      const lists = await mdbShelfLists();
      return Promise.all(
        lists.map((l) =>
          loadMdbList(l.id).then(
            (page) => [l, page.results] as const,
            () => [l, [] as TmdbItem[]] as const,
          ),
        ),
      );
    },
    [],
    "tv:mdb-lists",
  );
  const upcoming = useFeed("upcoming");
  const upcomingTv = useFeed("upcoming-tv");
  const topMovies = useFeed("imdb250-movie");
  const topTv = useFeed("imdb250-tv");

  // The top rails appear together, once: later changes never blank them again.
  const [settled, setSettled] = useState(false);
  const ready =
    libraryReady &&
    (!watchingItems.length || !shows.loading) &&
    !forYou.loading &&
    !trending.loading &&
    !theaters.loading;

  // "Для тебе" opens the screen: new, popular, highly rated, to the taste.
  // The first card (and so the backdrop) changes from visit to visit.
  const picks = useMemo(
    () =>
      !libraryReady || forYou.loading || trending.loading
        ? []
        : takeTurns(
            rankForYou({
              forYou: forYou.data,
              popular: trending.data?.results ?? [],
              library: items,
              today,
            }),
            memory,
          ).slice(0, 20),
    [
      libraryReady,
      forYou.loading,
      forYou.data,
      trending.loading,
      trending.data,
      items,
      today,
      memory,
    ],
  );
  const firstPick = picks[0] ? pickKey(picks[0]) : null;
  useEffect(() => {
    if (firstPick) spotlightMemory.remember(firstPick);
  }, [firstPick]);
  const topSettled = settled || ready;

  useEffect(() => {
    if (settled) return;
    if (ready) {
      setSettled(true);
      return;
    }
    const timer = window.setTimeout(() => setSettled(true), 700);
    return () => window.clearTimeout(timer);
  }, [ready, settled]);

  // Rows are rebuilt only when their data changes: posters skip re-rendering.
  const rows: CardRow[] = useMemo(() => {
    const built: CardRow[] = [
      // One of Claude's advices a visit leads, the next ones follow it.
      {
        key: "advice",
        title: "Claude радить",
        cards: cardsOf(
          picksAsItems({
            id: "",
            title: "",
            note: "",
            from: "",
            createdAt: 0,
            items: advised,
          }),
        ),
      },
      // The latest selection an assistant sent stays while fresh.
      ...(latestPicks
        ? [
            {
              key: `picks-${latestPicks.id}`,
              title: `Від ${latestPicks.from}: «${latestPicks.title}»`,
              cards: cardsOf(picksAsItems(latestPicks)),
            },
          ]
        : []),
      {
        key: "for-you",
        title: items.some(
          (x) => x.status === "watched" || x.status === "watching",
        )
          ? "Для тебе: нове й високо оцінене"
          : "Нове й високо оцінене",
        cards: cardsOf(picks.map((p) => ({ ...p.item, media_type: p.media }))),
      },
      {
        key: "continue",
        title: "Продовжити дивитися",
        cards: continueWatching(items, shows.data ?? {}).map((c) =>
          fromLibrary(c.item, c.next ? episodeLabel(c.next) : undefined),
        ),
      },
      {
        key: "watchlist",
        title: "Хочу подивитися",
        cards: items
          .filter((x) => x.status === "watchlist")
          .sort(recent)
          .map((x) => fromLibrary(x)),
      },
      feedRow("trending", trending.data),
      feedRow("theaters", theaters.data),
      feedRow("airing", airing.data),
      feedRow("recs", recs.data),
      ...withLists(
        order.map((shelf): CardRow => ({
          key: shelf.id,
          title: shelf.title,
          cards: cardsOf(shelves[shelf.id] ?? [], shelf.type),
        })),
        (mdbLists.data ?? []).map(([list, items]): CardRow => ({
          key: `mdb-${list.id}`,
          title: `${list.name} · MDBList`,
          cards: cardsOf(items),
        })),
      ),
      feedRow("upcoming", upcoming.data),
      feedRow("upcoming-tv", upcomingTv.data),
      feedRow("imdb250-movie", topMovies.data),
      feedRow("imdb250-tv", topTv.data),
    ];
    return topSettled ? built : built.map((r) => ({ ...r, cards: [] }));
  }, [
    topSettled,
    items,
    latestPicks,
    advised,
    picks,
    shows.data,
    trending.data,
    theaters.data,
    airing.data,
    recs.data,
    forYou.data,
    shelves,
    mdbLists.data,
    upcoming.data,
    upcomingTv.data,
    topMovies.data,
    topTv.data,
  ]);
  const failed = [theaters, trending].every((x) => x.error);
  return (
    <RowsScreen
      tab="/"
      rows={rows}
      empty={
        failed
          ? "Каталог зараз не відповідає. Перевір інтернет."
          : "Завантажую…"
      }
    />
  );
}

type Filters = Omit<CollectionFilters, "q" | "status">;

const NO_FILTERS: Filters = {
  type: "all",
  genre: "",
  rating: "all",
  decade: "all",
  sort: "recent",
};

/** The filters stay while the app is open, like on a TV's own screens. */
let kept: Filters = NO_FILTERS;

type Group = {
  key: keyof Filters;
  label: string;
  options: Array<{ id: string; label: string }>;
};

/** Колекція: the library as rows by status, with filters on top. */
export function TvCollection() {
  const { items } = useAppState();
  const { meta } = useLibraryMeta(items);
  const [filters, setFilters] = useState<Filters>(kept);
  const [open, setOpen] = useState<keyof Filters | null>(null);
  const genres = useMemo(() => genresOf(items, meta), [items, meta]);

  const groups: Group[] = [
    {
      key: "type",
      label: "Тип",
      options: [
        { id: "all", label: "Фільми та серіали" },
        { id: "movie", label: "Фільми" },
        { id: "tv", label: "Серіали" },
      ],
    },
    {
      key: "genre",
      label: "Жанр",
      options: [
        { id: "", label: "Всі жанри" },
        ...genres.map((g) => ({ id: g, label: g })),
      ],
    },
    { key: "rating", label: "Оцінка", options: RATING_BANDS },
    { key: "decade", label: "Роки", options: DECADES },
    { key: "sort", label: "Порядок", options: SORTS },
  ];
  /** Short labels for the chips; the full ones are in the list of choices. */
  const SHORT: Partial<Record<keyof Filters, string>> = {
    type: "всі",
    genre: "всі",
    rating: "будь-яка",
    decade: "будь-які",
    sort: "нещодавні",
  };
  const valueOf = (g: Group) => {
    if (filters[g.key] === NO_FILTERS[g.key]) return SHORT[g.key];
    const label = g.options.find((o) => o.id === filters[g.key])?.label ?? "";
    return g.key === "sort"
      ? label.replace(/^За |^Спочатку /, "").toLowerCase()
      : label;
  };
  const openGroup = groups.find((g) => g.key === open);

  const rows: CardRow[] = useMemo(() => {
    const list = filterCollection(
      items,
      { ...filters, q: "", status: "all" },
      meta,
    );
    const by = (status: LibraryItem["status"]) =>
      list.filter((x) => x.status === status);
    return [
      {
        key: "watching",
        title: "Дивлюся",
        cards: by("watching").map((x) =>
          fromLibrary(
            x,
            x.season && x.episode ? `S${x.season}E${x.episode}` : undefined,
          ),
        ),
      },
      {
        key: "watchlist",
        title: "Хочу подивитися",
        cards: by("watchlist").map((x) => fromLibrary(x)),
      },
      {
        key: "watched",
        title: "Переглянуто",
        cards: by("watched").map((x) =>
          fromLibrary(x, x.rating ? `★ ${x.rating}` : undefined),
        ),
      },
      {
        key: "dropped",
        title: "Покинуто",
        cards: by("dropped").map((x) => fromLibrary(x)),
      },
    ];
  }, [items, meta, filters]);

  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  // Back with a list of options open closes it first.
  useTvBack(open !== null, () => setOpen(null));

  return (
    <RowsScreen
      tab="/library"
      rows={rows}
      empty={
        filtered
          ? "Під ці фільтри нічого немає. Зміни їх угорі."
          : "Колекція поки порожня. Відкрий фільм і натисни «Хочу подивитися»."
      }
      toolbar={(focus) => ({
        lanes: [
          {
            key: "filters",
            size: groups.length + (filtered ? 1 : 0),
            onSelect: (i) => {
              const g = groups[i];
              if (!g) {
                kept = NO_FILTERS;
                setFilters(NO_FILTERS);
                return;
              }
              setOpen(g.key);
              focus(
                "options",
                Math.max(
                  0,
                  g.options.findIndex((o) => o.id === filters[g.key]),
                ),
              );
            },
          },
          {
            key: "options",
            size: openGroup?.options.length ?? 0,
            onSelect: (i) => {
              const option = openGroup?.options[i];
              if (!openGroup || !option) return;
              const next = { ...filters, [openGroup.key]: option.id };
              kept = next;
              setFilters(next);
              setOpen(null);
              focus(
                "filters",
                groups.findIndex((g) => g.key === openGroup.key),
              );
            },
          },
        ],
        node: (at) => (
          <div className="absolute inset-x-0 top-[66px] z-10">
            <div data-lane="filters" className="flex gap-2 px-12">
              {groups.map((g, i) => {
                const changed = filters[g.key] !== NO_FILTERS[g.key];
                return (
                  <Pill key={g.key} focused={at("filters", i)}>
                    <span className="text-[13px] opacity-60">{g.label}:</span>
                    <span
                      className={
                        changed && !at("filters", i) ? "text-accent" : ""
                      }
                    >
                      {valueOf(g)}
                    </span>
                  </Pill>
                );
              })}
              {filtered ? (
                <Pill focused={at("filters", groups.length)}>Скинути</Pill>
              ) : null}
            </div>
            {openGroup ? (
              <div className="tv-rise mt-2 bg-black/70 py-2">
                <div className="-mx-0 overflow-hidden">
                  <OptionRail
                    options={openGroup.options}
                    current={filters[openGroup.key]}
                    at={at}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ),
      })}
    />
  );
}

/** The open filter's choices, the chosen one in the accent colour. */
function OptionRail({
  options,
  current,
  at,
}: {
  options: Array<{ id: string; label: string }>;
  current: string;
  at: (lane: string, i: number) => boolean;
}) {
  const col = Math.max(
    0,
    options.findIndex((_, i) => at("options", i)),
  );
  // Long lists (genres) slide so the focused choice stays in view.
  const shift = Math.max(0, col - 4) * 150;
  return (
    <div
      data-lane="options"
      className="flex gap-2 px-12 transition-transform duration-200"
      style={{ transform: `translate3d(${-shift}px,0,0)` }}
    >
      {options.map((o, i) => (
        <Pill key={o.id} focused={at("options", i)} accent={o.id === current}>
          {o.label}
        </Pill>
      ))}
    </div>
  );
}

/** Календар: premieres of the collection, a row for each stretch of time. */
export function TvCalendar() {
  const { items, settings, uid, get } = useAppState();
  const today = localIso(new Date());
  const key = calendarKey(uid, items, settings.region, today);
  const data = useAsync(
    () => loadCalendar(items, settings.region, today),
    [key],
    key,
  );
  const rows: CardRow[] = useMemo(() => {
    const events = data.data ?? [];
    const card = (e: CalendarEvent): Card => {
      const item = get(e.type, e.id);
      const { day, month } = dayParts(e.date);
      return {
        ...(item
          ? fromLibrary(item)
          : { type: e.type, id: e.id, title: e.title, poster: null }),
        badge: `${day} ${month}`,
        when: [relativeDay(e.date, today), eventLabel(e)].join(" · "),
      };
    };
    return [
      { key: "out", title: "Щойно вийшло", events: justOut(events, today) },
      ...periods(events, today),
    ].map((p) => ({
      key: p.key,
      title: p.title,
      cards: oncePerTitle(p.events).map(card),
    }));
  }, [data.data, get, today]);
  return (
    <RowsScreen
      tab="/calendar"
      rows={rows}
      empty={
        data.error
          ? "Не вдалося зібрати дати. Перевір інтернет."
          : data.loading
            ? "Збираю дати…"
            : "Поки нічого не чекаємо. Додай серіали або фільми, які ще не вийшли."
      }
    />
  );
}

/** A person: films and series as rows, most known first. */
export function TvPerson() {
  const { id = "" } = useParams();
  const person = useAsync(() => tmdb.person(Number(id)), [id]);
  const credits = [
    ...(person.data?.combined_credits?.cast ?? []),
    ...(person.data?.combined_credits?.crew ?? []),
  ];
  const of = (type: MediaType) =>
    cardsOf(byCatalogRank(credits.filter((c) => c.media_type === type)), type);
  const rows: CardRow[] = useMemo(
    () => [
      { key: "movies", title: "Фільми", cards: of("movie") },
      { key: "shows", title: "Серіали", cards: of("tv") },
    ],
    [person.data],
  );
  return (
    <RowsScreen
      tab={null}
      rows={rows}
      heading={
        person.data ? (
          <p className="mb-3 font-mono text-[12px] uppercase tracking-[0.16em] text-accent">
            {person.data.name} · фільмографія
          </p>
        ) : null
      }
      empty={
        person.error ? "Не вдалося завантажити фільмографію." : "Завантажую…"
      }
    />
  );
}

/** «Від Claude» on the TV: a selection an assistant sent, the reason in the hero. */
export function TvPicks() {
  const { id = "" } = useParams();
  const { uid } = useAppState();
  const picks = usePicks(uid, id);
  const rows: CardRow[] = useMemo(
    () =>
      picks
        ? [
            {
              key: "picks",
              title: picks.title,
              cards: cardsOf(picksAsItems(picks)),
            },
          ]
        : [],
    [picks],
  );
  return (
    <RowsScreen
      tab={null}
      rows={rows}
      heading={
        picks ? (
          <p className="mb-3 font-mono text-[12px] uppercase tracking-[0.16em] text-accent">
            від {picks.from}
            {picks.note ? ` · ${picks.note}` : ""}
          </p>
        ) : null
      }
      empty={picks === null ? "Цієї добірки вже немає." : "Завантажую…"}
    />
  );
}
