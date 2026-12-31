import { describe, expect, it } from "vitest";
import { premiereFacts } from "../../src/lib/premiere";
import type { TitleDetails } from "../../src/lib/tmdb";

const TODAY = "2026-12-30";
const facts = (item: unknown, media: "movie" | "tv" = "movie") =>
  premiereFacts(item as TitleDetails, media, "UA", TODAY).map((f) =>
    [f.label, f.main, f.note, f.tone].join(" | "),
  );
const dates = (by: Record<string, Array<[number, string]>>) => ({
  results: Object.entries(by).map(([iso_3166_1, list]) => ({
    iso_3166_1,
    release_dates: list.map(([type, d]) => ({
      type,
      release_date: `${d}T00:00:00.000Z`,
    })),
  })),
});

describe("when a title came out or will", () => {
  it("tells a film's days in cinemas and online", () => {
    expect(
      facts({
        id: 1,
        release_date: "2026-12-10",
        release_dates: dates({
          UA: [[3, "2026-12-12"]],
          US: [
            [3, "2026-12-10"],
            [4, "2027-01-20"],
          ],
        }),
      }),
    ).toEqual([
      "Вийшов у кіно | 18 днів тому | 12 грудня 2026 | fresh",
      "Виходить онлайн | через 21 день | 20 січня 2027 · США | soon",
    ]);
  });
  it("says when the online date is not known, and when nothing is", () => {
    expect(
      facts({
        id: 1,
        release_dates: dates({ UA: [[3, "2026-12-29"]] }),
      }),
    ).toEqual([
      "Вийшов у кіно | учора | 29 грудня 2026 | fresh",
      "Онлайн | дати ще немає |  | calm",
    ]);
    expect(facts({ id: 1, status: "Post Production" })).toEqual([
      "Вихід | дати ще немає |  | calm",
    ]);
    expect(facts({ id: 1, release_date: "2027-05-01" })).toEqual([
      "Виходить | 1 травня 2027 |  | soon",
    ]);
  });
  it("gives an old film its own date, not a re-release's", () => {
    expect(
      facts({
        id: 1,
        release_date: "2014-11-05",
        release_dates: dates({ UA: [[3, "2026-12-20"]] }),
      }),
    ).toEqual(["Вийшов | 5 листопада 2014 |  | calm"]);
  });
  it("tells a series' next episode, the last one or the wait", () => {
    const ep = (season_number: number, episode_number: number, d: string) => ({
      season_number,
      episode_number,
      air_date: d,
    });
    expect(
      facts(
        {
          id: 1,
          first_air_date: "2022-02-18",
          next_episode_to_air: ep(3, 4, "2026-12-31"),
          last_episode_to_air: ep(3, 3, "2026-12-24"),
        },
        "tv",
      ),
    ).toEqual([
      "Далі сезон 3, серія 4 | завтра | 31 грудня 2026 | soon",
      "Вийшла: сезон 3, серія 3 | 6 днів тому | 24 грудня 2026 | fresh",
    ]);
    expect(
      facts(
        {
          id: 1,
          first_air_date: "2022-02-18",
          status: "Returning Series",
          last_episode_to_air: ep(2, 9, "2025-03-01"),
        },
        "tv",
      ),
    ).toEqual([
      "Нові серії | дати ще немає |  | calm",
      "Прем'єра | 18 лютого 2022 |  | calm",
    ]);
    expect(facts({ id: 1, first_air_date: "2027-01-05" }, "tv")).toEqual([
      "Прем'єра серіалу | через 6 днів | 5 січня 2027 | soon",
    ]);
  });
});
