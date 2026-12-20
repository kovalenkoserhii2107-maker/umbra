import { Link, useNavigate, useParams } from "react-router-dom";
import { PickCard } from "../components/TonightCards";
import { useAppState } from "../state";
import { watchlistEntry, type Pick } from "../lib/tonight";
import { deletePicks, picksAsItems, usePicks } from "../lib/picks";

const when = (ms: number) =>
  ms
    ? new Date(ms).toLocaleString("uk-UA", {
        day: "numeric",
        month: "long",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

/** «Від Claude»: a selection an assistant sent to the account. */
export function PicksPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { uid, get, upsert } = useAppState();
  const picks = usePicks(uid, id);

  if (picks === undefined)
    return (
      <p role="status" className="mt-6 text-sm text-mute">
        Завантаження…
      </p>
    );
  if (!picks)
    return (
      <div className="mt-6">
        <h1 className="text-2xl tracking-tight">Добірки немає</h1>
        <p className="mt-2 text-sm text-mute">
          Можливо, її вже видалили.{" "}
          <Link to="/" className="text-accent">
            На головну
          </Link>
        </p>
      </div>
    );

  const cards: Pick[] = picksAsItems(picks).map((item, i) => ({
    key: `${item.media_type}:${item.id}`,
    type: item.media_type as "movie" | "tv",
    item,
    score: picks.items.length - i,
    reasons: picks.items[i].reason ? [picks.items[i].reason] : [],
  }));

  return (
    <div className="rise max-w-3xl">
      <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-accent">
        від {picks.from} · {when(picks.createdAt)}
      </p>
      <h1 className="mt-1 text-3xl tracking-tight">{picks.title}</h1>
      {picks.note ? (
        <p className="mt-2 text-sm text-mute">{picks.note}</p>
      ) : null}
      <div className="mt-6 space-y-3">
        {cards.map((p, i) => (
          <div
            key={p.key}
            className="pk-deal"
            style={{ animationDelay: `${Math.min(i, 8) * 80}ms` }}
          >
            <PickCard
              pick={{ ...p, item: { ...p.item, overview: undefined } }}
              saved={get(p.type, p.item.id)?.status === "watchlist"}
              onSave={() => upsert(watchlistEntry(p))}
              mine={get(p.type, p.item.id)}
            />
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => {
          if (uid) void deletePicks(uid, picks.id).then(() => navigate("/"));
        }}
        className="mt-6 text-sm text-mute"
      >
        Видалити добірку
      </button>
    </div>
  );
}
