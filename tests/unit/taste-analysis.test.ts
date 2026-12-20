import { describe, expect, it } from "vitest";
import { analyzeTaste, type TasteEntry } from "../../worker/src/mcpTaste";

const e = (
  id: number,
  rating: number | null,
  status = "watched",
): TasteEntry => ({
  type: "movie",
  id,
  title: `F${id}`,
  year: "2015",
  status,
  rating,
});

describe("what the person's ratings say about content", () => {
  it("finds themes and genres rated above and below their own average", () => {
    const entries = [
      e(1, 10),
      e(2, 9),
      e(3, 9),
      e(4, 4),
      e(5, 3),
      e(6, null, "dropped"),
      e(7, null, "watchlist"),
    ];
    const sigs = {
      "movie-1": {
        g: ["фантастика"],
        k: ["space", "time travel"],
        d: ["Nolan"],
      },
      "movie-2": { g: ["фантастика"], k: ["space"], d: ["Nolan"] },
      "movie-3": { g: ["драма"], k: ["time travel"], d: [] },
      "movie-4": { g: ["жахи"], k: ["slasher"], d: [] },
      "movie-5": { g: ["жахи"], k: ["slasher"], d: [] },
      "movie-6": { g: ["жахи"], k: ["slasher"], d: [] },
      "movie-7": { g: ["комедія"], k: ["road trip"], d: [] },
    };
    const p = analyzeTaste(entries, sigs);
    expect(p.your_average).toBe(7);
    expect(p.analyzed_titles).toBe(6);
    expect(p.themes_loved.map((x) => x.name)).toEqual(["space", "time travel"]);
    expect(p.themes_disliked[0]).toMatchObject({
      name: "slasher",
      average: 3.5,
      dropped: 1,
    });
    expect(p.genres[0].name).toBe("фантастика");
    expect(p.genres.at(-1)!.name).toBe("жахи");
    expect(p.directors[0]).toMatchObject({ name: "Nolan", average: 9.5 });
    // The watchlist says nothing about how titles were liked.
    expect(p.genres.some((g) => g.name === "комедія")).toBe(false);
  });
});
