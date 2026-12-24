import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { RatingBadge } from "../components";
import type { Advice } from "../lib/advice";
import { useAppState } from "../state";
import type { Status } from "../state";

/**
 * «Claude радить»: one title per visit, chosen in advance for this very
 * collection, with the reason why.
 */
export function AdviceCard({
  advice,
  onNext,
  onRefuse,
}: {
  advice: Advice | null;
  onNext: () => void;
  onRefuse: () => void;
}) {
  const { upsert } = useAppState();
  // The title just marked stays a moment, to be seen as saved.
  const [marked, setMarked] = useState<{ item: Advice; text: string } | null>(
    null,
  );
  useEffect(() => {
    if (!marked) return;
    const timer = window.setTimeout(() => setMarked(null), 1600);
    return () => window.clearTimeout(timer);
  }, [marked]);
  const item = marked?.item ?? advice;
  if (!item) return null;
  const to = `/title/${item.type}/${item.id}`;

  function mark(status: Status, text: string) {
    upsert({
      id: item!.id,
      type: item!.type,
      title: item!.title,
      poster: item!.poster.replace("/w342/", "/w185/"),
      year: item!.year,
      status,
      rating: null,
      note: "",
    });
    setMarked({ item: item!, text });
  }

  const pill =
    "inline-flex h-9 items-center rounded-full px-3.5 text-xs font-medium";
  return (
    <section
      aria-label="Claude радить"
      className="mb-4 rounded-2xl border border-hairline bg-card p-3 sm:p-4"
    >
      <div className="flex gap-3.5 sm:gap-5">
        <Link
          to={to}
          aria-label={item.title}
          className="relative w-24 shrink-0 self-start overflow-hidden rounded-xl sm:w-32"
        >
          {item.poster ? (
            <img
              src={item.poster}
              alt=""
              decoding="async"
              className="aspect-[2/3] w-full object-cover"
            />
          ) : (
            <div className="aspect-[2/3] bg-canvas-soft" />
          )}
          <RatingBadge type={item.type} id={item.id} />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-accent">Claude радить</p>
          <h2 className="mt-0.5 text-xl leading-tight tracking-tight">
            <Link to={to}>{item.title}</Link>
          </h2>
          <p className="mt-0.5 text-xs text-mute">
            {[item.type === "tv" ? "серіал" : "фільм", item.year]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {item.reason ? (
            <p className="mt-2 text-sm leading-snug">{item.reason}</p>
          ) : null}
          <Link
            to={`/picks/${item.from.id}`}
            className="mt-2 block truncate text-xs text-mute underline decoration-hairline underline-offset-4"
          >
            З добірки «{item.from.title}»
          </Link>
        </div>
      </div>
      {marked ? (
        <p role="status" className="mt-3 flex h-9 items-center text-sm text-ok">
          ✓ {marked.text}
        </p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => mark("watchlist", "Додано в «Хочу подивитися»")}
            className={`${pill} bg-ink text-canvas`}
          >
            Хочу подивитися
          </button>
          <button
            type="button"
            onClick={() => mark("watched", "Позначено як переглянуте")}
            className={`${pill} border border-hairline`}
          >
            Вже бачив
          </button>
          <button
            type="button"
            onClick={onNext}
            className={`${pill} border border-hairline`}
          >
            Інша порада
          </button>
          <button
            type="button"
            onClick={onRefuse}
            className={`${pill} px-1 text-mute`}
          >
            Не радити це
          </button>
        </div>
      )}
    </section>
  );
}
