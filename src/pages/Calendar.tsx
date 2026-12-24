import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorBox, useAsync } from "../components";
import { ApiError, apiUrl, calendarAddress } from "../lib/api";
import {
  byDay,
  calendarItems,
  eventLabel,
  loadCalendar,
  monthGrid,
  shiftMonth,
  type CalendarEvent,
} from "../lib/calendar";
import { dateLabel, dayMonthLabel } from "../lib/format";
import { localIso, relativeDay } from "../lib/releases";
import { correctPosterUrl } from "../lib/tmdb";
import { useAppState } from "../state";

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
const WEEK = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"];

function EventRow({ event }: { event: CalendarEvent }) {
  const { get } = useAppState();
  const poster = get(event.type, event.id)?.poster;
  return (
    <Link
      to={`/title/${event.type}/${event.id}`}
      className="flex items-center gap-3 rounded-xl border border-hairline bg-card p-2 hover:border-accent/40"
    >
      {poster ? (
        <img
          src={correctPosterUrl(poster)}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-[66px] w-11 shrink-0 rounded-lg object-cover"
        />
      ) : (
        <div className="h-[66px] w-11 shrink-0 rounded-lg bg-canvas-soft" />
      )}
      <span className="min-w-0">
        <span className="block truncate">{event.title}</span>
        <span className="block text-sm text-accent">{eventLabel(event)}</span>
        {event.name ? (
          <span className="block truncate text-xs text-mute">{event.name}</span>
        ) : null}
      </span>
    </Link>
  );
}

function Month({
  month,
  days,
  today,
  selected,
  onSelect,
}: {
  month: string;
  days: Map<string, CalendarEvent[]>;
  today: string;
  selected: string | null;
  onSelect: (day: string) => void;
}) {
  return (
    <div className="mt-3 grid grid-cols-7 gap-1 text-center">
      {WEEK.map((d) => (
        <span key={d} aria-hidden="true" className="pb-1 text-[11px] text-dim">
          {d}
        </span>
      ))}
      {monthGrid(month).map((d, i) => {
        if (!d) return <span key={`empty-${i}`} />;
        const events = days.get(d) ?? [];
        const number = Number(d.slice(8));
        const base = `flex h-11 flex-col items-center justify-center rounded-xl text-sm ${
          selected === d
            ? "bg-ink text-canvas"
            : d === today
              ? "border border-accent"
              : ""
        }`;
        if (!events.length)
          return (
            <span
              key={d}
              className={`${base} ${selected === d ? "" : d === today ? "text-ink" : "text-dim"}`}
            >
              {number}
            </span>
          );
        return (
          <button
            key={d}
            type="button"
            aria-pressed={selected === d}
            aria-label={`${dayMonthLabel(d)}: ${events.map((e) => e.title).join(", ")}`}
            onClick={() => onSelect(d)}
            className={`${base} ${selected === d ? "" : "bg-card"}`}
          >
            {number}
            <span aria-hidden="true" className="mt-0.5 flex gap-0.5">
              {events.slice(0, 3).map((e, n) => (
                <span
                  key={n}
                  className={`h-1 w-1 rounded-full ${e.type === "tv" ? "bg-accent" : "bg-ok"}`}
                />
              ))}
            </span>
          </button>
        );
      })}
    </div>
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

/** Premieres of the collection: a month at a glance, then day by day. */
export function CalendarPage() {
  const { items, settings, uid } = useAppState();
  const today = localIso(new Date());
  const wanted = calendarItems(items);
  const key = wanted.map((x) => `${x.type}-${x.id}`).join();
  const data = useAsync(
    () => loadCalendar(items, settings.region, today),
    [key, settings.region, today],
    `calendar:${uid ?? ""}:${settings.region}:${today}:${key}`,
  );
  const events = useMemo(() => data.data ?? [], [data.data]);
  const days = useMemo(() => new Map(byDay(events)), [events]);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selected, setSelected] = useState<string | null>(null);

  const next = byDay(events.filter((e) => e.date >= today));
  const recent = byDay(events.filter((e) => e.date < today)).reverse();
  const chosen = selected ? (days.get(selected) ?? []) : [];
  const [year, m] = month.split("-");
  const last = events.length ? events[events.length - 1].date.slice(0, 7) : "";
  const arrow =
    "flex h-10 w-10 items-center justify-center rounded-full border border-hairline text-lg disabled:opacity-30";
  const day = (date: string) => (
    <h3 className="mb-2 text-sm text-mute">
      <span className="text-ink">{dateLabel(date)}</span>
      {" · "}
      {relativeDay(date, today)}
    </h3>
  );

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
      ) : (
        <>
          <div className="mt-6 flex items-center justify-between">
            <button
              type="button"
              aria-label="Попередній місяць"
              disabled={month <= shiftMonth(today.slice(0, 7), -1)}
              onClick={() => {
                setMonth(shiftMonth(month, -1));
                setSelected(null);
              }}
              className={arrow}
            >
              ‹
            </button>
            <h2 className="text-lg tracking-tight" aria-live="polite">
              {MONTHS[Number(m) - 1]} {year}
            </h2>
            <button
              type="button"
              aria-label="Наступний місяць"
              disabled={!last || month >= last}
              onClick={() => {
                setMonth(shiftMonth(month, 1));
                setSelected(null);
              }}
              className={arrow}
            >
              ›
            </button>
          </div>
          <Month
            month={month}
            days={days}
            today={today}
            selected={selected}
            onSelect={(d) => setSelected(selected === d ? null : d)}
          />
          {chosen.length ? (
            <section aria-label="Обраний день" className="mt-4">
              {day(selected!)}
              <div className="space-y-2">
                {chosen.map((e) => (
                  <EventRow key={`${e.type}-${e.id}-${e.kind}`} event={e} />
                ))}
              </div>
            </section>
          ) : null}
          {data.loading ? (
            <p role="status" className="py-8 text-center text-sm text-mute">
              Збираю дати…
            </p>
          ) : !events.length ? (
            <Empty text="Поки нічого не чекаємо. Додай серіали або фільми, які ще не вийшли." />
          ) : (
            <>
              {next.length ? (
                <section className="mt-8" aria-label="Далі">
                  <h2 className="mb-3 text-lg tracking-tight">Далі</h2>
                  <div className="space-y-5">
                    {next.map(([date, list]) => (
                      <div key={date}>
                        {day(date)}
                        <div className="space-y-2">
                          {list.map((e) => (
                            <EventRow
                              key={`${e.type}-${e.id}-${e.kind}`}
                              event={e}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
              {recent.length ? (
                <section className="mt-8" aria-label="Щойно вийшло">
                  <h2 className="mb-3 text-lg tracking-tight">Щойно вийшло</h2>
                  <div className="space-y-5">
                    {recent.map(([date, list]) => (
                      <div key={date}>
                        {day(date)}
                        <div className="space-y-2">
                          {list.map((e) => (
                            <EventRow
                              key={`${e.type}-${e.id}-${e.kind}`}
                              event={e}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </>
      )}
      <Subscribe region={settings.region} />
    </div>
  );
}
