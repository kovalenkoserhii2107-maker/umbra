import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Empty, ErrorBox, Grid } from "../components";
import { feedById, loadFeedPage, type FeedId } from "../lib/feeds";
import { tasteSeed } from "../lib/spotlight";
import { useAppState } from "../state";
import type { TmdbItem } from "../lib/tmdb";

type Kept = { rows: TmdbItem[]; page: number; done: boolean; at: number };
/** Lists as they were left, by their place in history: Back finds them whole. */
const kept = new Map<string, Kept>();
const KEEP_MS = 30 * 60_000;

export function FeedPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  // Another list, or the same one opened anew, starts from its beginning.
  return (
    <Feed
      key={`${location.key} ${id}`}
      id={id}
      place={`${location.key} ${id}`}
    />
  );
}

function Feed({ id, place }: { id: string; place: string }) {
  const feed = feedById(id);
  const { items } = useAppState();
  // Only the recommendations depend on the collection, as on the home screen.
  const seed = id === "recs" ? tasteSeed(items) : undefined;
  const [back] = useState(() => {
    const was = kept.get(place);
    return was && Date.now() - was.at < KEEP_MS ? was : null;
  });
  const [page, setPage] = useState(back?.page ?? 1);
  const [attempt, retry] = useState(0);
  const [rows, setRows] = useState<TmdbItem[]>(back?.rows ?? []);
  const [done, setDone] = useState(back?.done ?? false);
  const [loading, setLoading] = useState(!back);
  const [error, setError] = useState<string | null>(null);
  const sentry = useRef<HTMLDivElement | null>(null);

  /** The page the list came back with is already in it. */
  const have = useRef(back?.page ?? 0);

  useEffect(() => {
    if (!rows.length) return;
    kept.delete(place);
    kept.set(place, { rows, page: have.current, done, at: Date.now() });
    if (kept.size > 12) kept.delete(kept.keys().next().value!);
  }, [rows, done, place]);

  useEffect(() => {
    if (!feed || page <= have.current) return;
    let alive = true;
    setLoading(true);
    setError(null);
    loadFeedPage(
      feed.id as FeedId,
      page,
      seed ? { type: seed.type, id: seed.id } : undefined,
    )
      .then((data) => {
        if (!alive) return;
        have.current = page;
        setRows((prev) => {
          const seen = new Set(
            prev.map((x) => `${x.media_type || feed.type}-${x.id}`),
          );
          const next = data.results.filter(
            (x) => !seen.has(`${x.media_type || feed.type}-${x.id}`),
          );
          return [...prev, ...next];
        });
        if (page >= data.total_pages || data.results.length === 0)
          setDone(true);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [feed?.id, page, seed?.id, seed?.type, attempt]);

  useEffect(() => {
    if (!sentry.current || done || error) return;
    const node = sentry.current;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !loading)
          setPage((p) => p + 1);
      },
      { rootMargin: "600px" },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [done, loading, rows.length, error]);

  if (!feed) return <Empty text="Розділ не знайдено." />;
  if (error && !rows.length)
    return <ErrorBox code={error} onRetry={() => retry((n) => n + 1)} />;

  return (
    <div className="rise">
      <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-accent">
        каталог
      </p>
      <h1 className="mt-1 text-3xl tracking-tight">{feed.title}</h1>
      <div className="mt-6">
        <Grid items={rows} type={feed.type} />
      </div>
      {error ? (
        <p role="alert" className="py-4 text-sm text-accent">
          Не вдалося завантажити наступну сторінку.{" "}
          <button onClick={() => retry((n) => n + 1)} className="underline">
            Повторити
          </button>{" "}
          Перезавантаж розділ, коли з'єднання відновиться.
        </p>
      ) : null}
      <div ref={sentry} className="h-10" />
      {loading ? (
        <p className="py-6 text-center text-sm text-mute">Завантажую ще…</p>
      ) : null}
      {done && !loading ? (
        <p className="py-6 text-center text-sm text-dim">Це все</p>
      ) : null}
    </div>
  );
}
