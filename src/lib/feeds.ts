import { tmdb, type MediaType, type TmdbItem, type TmdbPage } from "./tmdb";
import { upcomingMovies, upcomingShows } from "./upcoming";
import { loadShelf, SHELVES, type ShelfId } from "./shelves";
import { loadMdbList, mdbListName } from "./mdblist";

export type FeedId =
  | "theaters"
  | "trending"
  | "airing"
  | "upcoming"
  | "upcoming-tv"
  | "watchlist"
  | "imdb250-movie"
  | "imdb250-tv"
  | "recs"
  | ShelfId
  /** A public MDBList list by its id. */
  | `mdb-${number}`;

export type FeedMeta = {
  id: FeedId;
  title: string;
  type?: MediaType;
  more: boolean;
};

export const FEEDS: FeedMeta[] = [
  { id: "theaters", title: "Зараз у кінотеатрах", type: "movie", more: true },
  { id: "trending", title: "Популярні новинки", more: true },
  { id: "airing", title: "Серіали в ефірі", type: "tv", more: true },
  { id: "upcoming", title: "Скоро вийдуть фільми", type: "movie", more: true },
  {
    id: "upcoming-tv",
    title: "Скоро вийдуть серіали",
    type: "tv",
    more: true,
  },
  { id: "watchlist", title: "Хочу подивитися", more: false },
  {
    id: "imdb250-movie",
    title: "Топ 250 фільмів IMDb",
    type: "movie",
    more: true,
  },
  { id: "imdb250-tv", title: "Топ 250 серіалів IMDb", type: "tv", more: true },
  { id: "recs", title: "Рекомендації", more: true },
  ...SHELVES.map((s) => ({
    id: s.id,
    title: s.title,
    type: s.type,
    more: true,
  })),
];

export function isShelf(id: string): id is ShelfId {
  return SHELVES.some((s) => s.id === id);
}

export function feedById(id: string): FeedMeta | undefined {
  const list = id.match(/^mdb-(\d+)$/);
  if (list)
    return {
      id: id as FeedId,
      title: mdbListName(Number(list[1])) ?? "Добірка MDBList",
      more: true,
    };
  return FEEDS.find((f) => f.id === id);
}

export async function loadFeedPage(
  id: FeedId,
  page: number,
  recSeed?: { type: MediaType; id: number },
): Promise<TmdbPage<TmdbItem>> {
  if (id === "theaters") return tmdb.nowPlaying(page);
  if (id === "trending") return tmdb.fresh(page);
  if (id === "airing") return tmdb.onAir(page);
  if (id === "upcoming") return upcomingMovies(page);
  if (id === "upcoming-tv") return upcomingShows(page);
  if (id === "imdb250-movie") return tmdb.imdbChart("movie", page);
  if (id === "imdb250-tv") return tmdb.imdbChart("tv", page);
  if (isShelf(id)) return loadShelf(id, page);
  const list = id.match(/^mdb-(\d+)$/);
  if (list) return loadMdbList(Number(list[1]), page);
  if (id === "recs") {
    if (recSeed) return tmdb.recommendations(recSeed.type, recSeed.id, page);
    return tmdb.trending("week", page);
  }
  return { page: 1, results: [], total_pages: 0, total_results: 0 };
}
