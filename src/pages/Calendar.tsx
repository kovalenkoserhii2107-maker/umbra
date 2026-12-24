import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorBox, useAsync } from "../components";
import { ApiError, apiUrl, calendarAddress } from "../lib/api";
import {
  byDay,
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
import { correctPosterUrl } from "../lib/tmdb";
import { useAppState } from "../state";

function usePoster(event: CalendarEvent) {
  const poster = useAppState().get(event.type, event.id)?.poster;
  return poster ? correctPosterUrl(poster) : "";
}

function EventRow({ event }: { event: CalendarEvent }) {
  const poster = usePoster(event);
  return (
    <Link
      to={`/title/${event.type}/${event.id}`}
      className="flex items-center gap-3 rounded-2xl border border-hairline bg-card p-2 pr-3 hover:border-accent/40"
    >
      {poster ? (
        <img
          src={poster}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-[72px] w-12 shrink-0 rounded-xl object-cover"
        />
      ) : (
        <span className="h-[72px] w-12 shrink-0 rounded-xl bg-canvas-soft" />
      )}
      <span className="min-w-0">
        <span className="line-clamp-2 leading-snug">{event.title}</span>
        <span className="mt-0.5 block text-sm text-accent">
          {eventLabel(event)}
        </span>
        {event.name ? (
          <span className="block truncate text-xs text-mute">{event.name}</span>
        ) : null}
      </span>
    </Link>
  );
}

/** A day with something in it: the date at the side, its titles by it. */
function Day({
  date,
  events,
  today,
}: {
  date: string;
  events: CalendarEvent[];
  today: string;
}) {
  const { day, month, weekday } = dayParts(date);
  return (
    <li className="flex gap-3 sm:gap-5">
      <time dateTime={date} className="w-12 shrink-0 pt-2 text-center">
        <span
          className={`block text-2xl leading-none tracking-tight ${date === today ? "text-accent" : ""}`}
        >
          {day}
        </span>
        <span className="mt-1 block text-xs text-mute">
          {month}, {weekday}
        </span>
      </time>
      <div className="min-w-0 flex-1">
        <div className="grid gap-2 sm:grid-cols-2">
          {events.map((e) => (
            <EventRow key={`${e.type}-${e.id}-${e.kind}`} event={e} />
          ))}
        </div>
        <p className="mt-1.5 text-xs text-dim">{relativeDay(date, today)}</p>
      </div>
    </li>
  );
}

/** Out already: posters to choose from right away. */
function JustOut({
  events,
  today,
}: {
  events: CalendarEvent[];
  today: string;
}) {
  if (!events.length) return null;
  return (
    <section className="mt-6" aria-label="Щойно вийшло">
      <h2 className="mb-3 text-lg tracking-tight">Щойно вийшло</h2>
      <div className="row-scroll flex gap-3 overflow-x-auto pb-2">
        {events.map((e) => (
          <OutCard key={`${e.type}-${e.id}`} event={e} today={today} />
        ))}
      </div>
    </section>
  );
}

function OutCard({ event, today }: { event: CalendarEvent; today: string }) {
  const poster = usePoster(event);
  return (
    <Link
      to={`/title/${event.type}/${event.id}`}
      className="block w-28 shrink-0 sm:w-36"
    >
      {poster ? (
        <img
          src={poster}
          alt=""
          loading="lazy"
          decoding="async"
          className="aspect-[2/3] w-full rounded-xl border border-hairline object-cover"
        />
      ) : (
        <span className="block aspect-[2/3] rounded-xl border border-hairline bg-card" />
      )}
      <span className="mt-2 line-clamp-2 text-sm leading-snug">
        {event.title}
      </span>
      <span className="mt-0.5 block text-xs text-accent">
        {eventLabel(event)}
      </span>
      <span className="block text-xs text-mute">
        {relativeDay(event.date, today)}
      </span>
    </Link>
  );
}

/** The phone's own calendar: a subscription that updates by itself. */
function Subscribe({ region }: { region: string }) {
  const [url, setUrl] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const [copied, setCopied] = useState(false);
  if (!apiUrl()) return null;

  async function ask(fresh = false) {
    setState("busy");
    setCopied(false);
    try {
      setUrl((await calendarAddress(region, fresh)).url);
      setState("idle");
    } catch (e) {
      console.error("calendar", e instanceof ApiError ? e.code : e);
      setState("error");
    }
  }

  const webcal = url.replace(/^https?:/, "webcal:");
  const action =
    "inline-flex h-10 items-center rounded-full px-4 text-sm font-medium";
  return (
    <section className="mt-8 rounded-2xl border border-hairline bg-card p-4">
      <h2 className="text-lg tracking-tight">У календарі телефона</h2>
      <p className="mt-1 text-sm text-mute">
        Прем'єри з'являться поруч з іншими подіями й оновлюватимуться самі, коли
        змінюється колекція.
      </p>
      {url ? (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <a href={webcal} className={`${action} bg-accent text-black`}>
              Відкрити в Календарі
            </a>
            <a
              href={`https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`}
              target="_blank"
              rel="noreferrer"
              className={`${action} border border-hairline`}
            >
              Google Календар
            </a>
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(url)
                  .then(() => setCopied(true))
                  .catch(() => undefined)
              }
              className={`${action} border border-hairline`}
            >
              {copied ? "Скопійовано" : "Копіювати адресу"}
            </button>
          </div>
          <p className="mt-3 text-xs text-mute">
            Адреса особиста: хто її має, бачить твої прем'єри.{" "}
            <button
              type="button"
              disabled={state === "busy"}
              onClick={() => void ask(true)}
              className="text-ink underline underline-offset-4 disabled:opacity-50"
            >
              Замінити адресу
            </button>
          </p>
        </>
      ) : (
        <button
          type="button"
          disabled={state === "busy"}
          onClick={() => void ask()}
          className={`${action} mt-3 bg-accent text-black disabled:opacity-60`}
        >
          {state === "busy" ? "Готую…" : "Підключити"}
        </button>
      )}
      {state === "error" ? (
        <p role="alert" className="mt-2 text-sm text-mute">
          Не вдалося отримати адресу. Спробуй ще раз.
        </p>
      ) : null}
    </section>
  );
}

type Kind = "all" | "tv" | "movie";
const KINDS: Array<[Kind, string]> = [
  ["all", "Усе"],
  ["tv", "Серіали"],
  ["movie", "Фільми"],
];

/**
 * Premieres of the collection. Only days with something in them: on a phone
 * a month's grid is mostly empty squares.
 */
export function CalendarPage() {
  const { items, settings, uid } = useAppState();
  const today = localIso(new Date());
  const key = calendarKey(uid, items, settings.region, today);
  const data = useAsync(
    () => loadCalendar(items, settings.region, today),
    [key],
    key,
  );
  const [kind, setKind] = useState<Kind>("all");
  const all = useMemo(() => data.data ?? [], [data.data]);
  const events = kind === "all" ? all : all.filter((e) => e.type === kind);
  const mixed = new Set(all.map((e) => e.type)).size > 1;

  return (
    <div className="rise mx-auto max-w-3xl">
      <h1 className="text-3xl tracking-tight">Календар прем'єр</h1>
      <p className="mt-1 text-sm text-mute">
        Нові серії твоїх серіалів і фільми з «Хочу подивитися»
      </p>
      {data.error ? (
        <div className="mt-6">
          <ErrorBox code={data.error} onRetry={data.retry} />
        </div>
      ) : data.loading ? (
        <p role="status" className="py-12 text-center text-sm text-mute">
          Збираю дати…
        </p>
      ) : !all.length ? (
        <Empty text="Поки нічого не чекаємо. Додай серіали або фільми, які ще не вийшли." />
      ) : (
        <>
          {mixed ? (
            <div className="mt-4 flex gap-1.5">
              {KINDS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={kind === id}
                  onClick={() => setKind(id)}
                  className={`rounded-full border px-3.5 py-1.5 text-sm ${kind === id ? "border-ink bg-ink text-canvas" : "border-hairline text-mute"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <JustOut
            events={oncePerTitle(justOut(events, today))}
            today={today}
          />
          {periods(events, today).map((p) => (
            <section key={p.key} className="mt-8" aria-label={p.title}>
              <h2 className="mb-3 text-lg tracking-tight">{p.title}</h2>
              <ol className="space-y-4">
                {byDay(p.events).map(([date, list]) => (
                  <Day key={date} date={date} events={list} today={today} />
                ))}
              </ol>
            </section>
          ))}
        </>
      )}
      <Subscribe region={settings.region} />
    </div>
  );
}
