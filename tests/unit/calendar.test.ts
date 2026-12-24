import { describe, expect, it } from "vitest";
import {
  calendarRange,
  eventLabel,
  movieEvents,
  seasonToAsk,
  showEvents,
  toIcs,
} from "../../worker/src/calendarEvents";
import {
  dayParts,
  justOut,
  oncePerTitle,
  periods,
} from "../../src/lib/calendar";

const range = calendarRange("2026-12-24");
const show = { id: 1, title: "Шоу" };
const film = { id: 2, title: "Кіно" };
const ep = (n: number, air_date: string, season_number = 2, name = "") => ({
  air_date,
  season_number,
  episode_number: n,
  name,
});

describe("calendar of premieres", () => {
  it("puts a season on its days, several episodes of a day together", () => {
    const answer = { next_episode_to_air: ep(1, "2027-01-10") };
    expect(seasonToAsk(answer, range)).toBe(2);
    const events = showEvents(
      show,
      answer,
      [
        ep(1, "2027-01-10"),
        ep(2, "2027-01-10"),
        ep(3, "2027-01-17", 2, "Дім"),
        ep(4, "2029-01-01"),
      ],
      range,
    );
    expect(events.map((e) => [e.date, e.kind, eventLabel(e), e.name])).toEqual([
      ["2027-01-10", "season", "сезон 2, серії 1–2", undefined],
      ["2027-01-17", "episode", "сезон 2, серія 3", "Дім"],
    ]);
    expect(
      seasonToAsk({ last_episode_to_air: ep(8, "2020-01-01") }, range),
    ).toBe(null);
  });
  it("knows a series announced without episodes", () => {
    expect(
      showEvents(show, { first_air_date: "2027-02-01" }, null, range),
    ).toMatchObject([{ date: "2027-02-01", kind: "series" }]);
  });
  it("takes a film's dates of the country, else of the US and says so", () => {
    const events = movieEvents(
      film,
      {
        release_date: "2027-03-01",
        release_dates: {
          results: [
            {
              iso_3166_1: "UA",
              release_dates: [
                { release_date: "2027-03-04T00:00:00.000Z", type: 3 },
              ],
            },
            {
              iso_3166_1: "US",
              release_dates: [
                { release_date: "2027-03-01T00:00:00.000Z", type: 3 },
                { release_date: "2027-04-20T00:00:00.000Z", type: 4 },
              ],
            },
          ],
        },
      },
      "UA",
      range,
    );
    expect(events.map((e) => [e.date, eventLabel(e)])).toEqual([
      ["2027-03-04", "прем'єра в кіно"],
      ["2027-04-20", "вихід онлайн (дата США)"],
    ]);
    // A film long out does not come back with its main date.
    expect(
      movieEvents(film, { release_date: "2010-01-01" }, "UA", range),
    ).toEqual([]);
  });
  it("writes a file calendars accept: escaped, folded, with steady ids", () => {
    const ics = toIcs(
      [
        {
          date: "2026-12-31",
          type: "movie",
          id: 2,
          title: `Кіно, частина; ${"дуже ".repeat(20)}довга`,
          kind: "cinema",
        },
      ],
      "https://site/umbra/",
      Date.UTC(2026, 11, 24),
    );
    expect(ics).toContain("DTSTART;VALUE=DATE:20261231\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20270101\r\n");
    expect(ics).toContain("UID:movie-2-cinema@umbra\r\n");
    expect(ics).toContain("Кіно\\, частина\\;");
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    expect(Math.max(...ics.split("\r\n").map(bytes))).toBeLessThanOrEqual(75);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
  it("groups what is ahead by stretches, without empty ones", () => {
    const at = (date: string, id: number) => ({
      date,
      type: "tv" as const,
      id,
      title: "x",
      kind: "episode" as const,
    });
    const events = [
      at("2026-12-20", 9),
      at("2026-12-24", 1),
      at("2026-12-25", 1),
      at("2026-12-29", 2),
      at("2027-02-03", 3),
    ];
    expect(
      periods(events, "2026-12-24").map((p) => [p.title, p.events.length]),
    ).toEqual([
      ["Сьогодні й завтра", 2],
      ["Найближчий тиждень", 1],
      ["Лютий 2027", 1],
    ]);
    expect(periods([at("2026-12-20", 1)], "2026-12-04")[0].title).toBe(
      "До кінця місяця",
    );
    expect(justOut(events, "2026-12-24").map((e) => e.id)).toEqual([9]);
    expect(oncePerTitle(events.slice(1, 4)).map((e) => e.date)).toEqual([
      "2026-12-24",
      "2026-12-29",
    ]);
    expect(dayParts("2026-12-25")).toEqual({
      day: "25",
      month: "гру",
      weekday: "пт",
    });
  });
});
