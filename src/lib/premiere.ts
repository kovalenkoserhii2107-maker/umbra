import { dateLabel } from "./format";
import { daysUntil, relativeDay } from "./releases";
import type { AirDate, MediaType, TitleDetails } from "./tmdb";

/**
 * When a title came out or will: the first thing to know about it, said at
 * the top of its card. A close date is told by the days left or passed.
 */
export type PremiereFact = {
  label: string;
  /** "через 5 днів", "18 днів тому" or the date itself when it is far. */
  main: string;
  /** The date under it, and whose it is when not the person's country. */
  note: string;
  /** soon — ahead; fresh — out within two months; calm — long ago or unknown. */
  tone: "soon" | "fresh" | "calm";
};

const CLOSE = 60;
/** TMDB release types: 2 limited, 3 theatrical; 4 digital, 6 TV or stream. */
const CINEMA = [2, 3];
const DIGITAL = [4, 6];

const day = (v?: string | null) =>
  v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;

function fact(
  label: string,
  date: string,
  today: string,
  country = "",
): PremiereFact {
  const days = daysUntil(date, today);
  const close = Math.abs(days) <= CLOSE;
  return {
    label,
    main: close ? relativeDay(date, today) : dateLabel(date),
    note: [close ? dateLabel(date) : "", country].filter(Boolean).join(" · "),
    tone: days >= 0 ? "soon" : close ? "fresh" : "calm",
  };
}

const unknown = (label: string): PremiereFact => ({
  label,
  main: "дати ще немає",
  note: "",
  tone: "calm",
});

function movieFacts(item: TitleDetails, region: string, today: string) {
  const primary = day(item.release_date);
  // Long out: one date says it all, and a re-release must not replace it.
  if (primary && daysUntil(primary, today) < -365)
    return [fact("Вийшов", primary, today)];
  const earliest = (country: string, types: number[]) =>
    (item.release_dates?.results ?? [])
      .filter((r) => r.iso_3166_1 === country)
      .flatMap((r) => r.release_dates)
      .filter((r) => types.includes(r.type))
      .map((r) => day(r.release_date))
      .filter((d): d is string => d !== null)
      .sort()[0] ?? null;
  const find = (types: number[]) => {
    const own = earliest(region, types);
    if (own) return { date: own, country: "" };
    const us = earliest("US", types);
    return us ? { date: us, country: region === "US" ? "" : "США" } : null;
  };
  const cinema = find(CINEMA);
  const digital = find(DIGITAL);
  const ahead = (date: string) => daysUntil(date, today) >= 0;
  const facts: PremiereFact[] = [];
  if (cinema)
    facts.push(
      fact(
        ahead(cinema.date) ? "Виходить у кіно" : "Вийшов у кіно",
        cinema.date,
        today,
        cinema.country,
      ),
    );
  if (digital)
    facts.push(
      fact(
        ahead(digital.date) ? "Виходить онлайн" : "Вийшов онлайн",
        digital.date,
        today,
        digital.country,
      ),
    );
  else if (cinema && !ahead(cinema.date)) facts.push(unknown("Онлайн"));
  if (facts.length) return facts;
  if (primary)
    return [fact(ahead(primary) ? "Виходить" : "Вийшов", primary, today)];
  return item.status === "Released" ? [] : [unknown("Вихід")];
}

type Show = TitleDetails & {
  next_episode_to_air?: AirDate | null;
  last_episode_to_air?: AirDate | null;
};

const episode = (e: AirDate) =>
  `сезон ${e.season_number}, серія ${e.episode_number}`;

function showFacts(item: Show, today: string) {
  const first = day(item.first_air_date);
  if (first && daysUntil(first, today) >= 0)
    return [fact("Прем'єра серіалу", first, today)];
  const facts: PremiereFact[] = [];
  const next = item.next_episode_to_air;
  const nextDay = day(next?.air_date);
  const last = item.last_episode_to_air;
  const lastDay = day(last?.air_date);
  if (next && nextDay && daysUntil(nextDay, today) >= 0)
    facts.push(
      fact(
        next.episode_number === 1
          ? `Новий сезон ${next.season_number}`
          : `Далі ${episode(next)}`,
        nextDay,
        today,
      ),
    );
  if (last && lastDay && daysUntil(lastDay, today) >= -CLOSE)
    facts.push(fact(`Вийшла: ${episode(last)}`, lastDay, today));
  else if (
    !facts.length &&
    (item.in_production || item.status === "Returning Series")
  )
    facts.push(unknown("Нові серії"));
  if (first && facts.length < 2) facts.push(fact("Прем'єра", first, today));
  return facts;
}

export function premiereFacts(
  item: TitleDetails,
  media: MediaType,
  region: string,
  today: string,
): PremiereFact[] {
  return media === "movie"
    ? movieFacts(item, region, today)
    : showFacts(item as Show, today);
}
