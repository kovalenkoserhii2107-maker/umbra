import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  mdbScores: vi.fn(),
  mdbTitle: vi.fn(),
  mdbList: vi.fn(),
  mdbTopLists: vi.fn(),
}));
vi.mock("../../src/lib/api", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/api")>()),
  apiUrl: () => "https://api.test",
  ...api,
}));

import {
  cleanScores,
  consensus,
  fetchMdbBatch,
  loadMdbList,
  mdbShelfLists,
  mdbTiles,
} from "../../src/lib/mdblist";
import { feedById } from "../../src/lib/feeds";
import { posterUrl } from "../../src/lib/tmdb";
import { blendConsensus, type Scored } from "../../src/lib/engine/score";

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  Object.values(api).forEach((f) => f.mockReset());
});

describe("MDBList in the app", () => {
  it("blends critics and audiences when MDBList has no score", () => {
    expect(consensus({ score: 91, ratings: {} })).toBe(91);
    expect(
      consensus({
        score: null,
        ratings: {
          imdb: { value: 8 },
          letterboxd: { value: 4 },
          tomatoes: { value: 90 },
        },
      }),
    ).toBe(83);
    expect(consensus({ score: null, ratings: {} })).toBeNull();
  });

  it("ignores answers that are not ratings", async () => {
    expect(cleanScores({ devices: [] })).toBeNull();
    expect(cleanScores([])).toBeNull();
    expect(
      cleanScores({
        score: 80,
        ratings: { imdb: { value: "x" }, trakt: { value: 7 } },
      }),
    ).toEqual({ score: 80, ratings: { trakt: { value: 7 } } });
    api.mdbScores.mockResolvedValue({ devices: [] });
    expect((await fetchMdbBatch([{ type: "movie", id: 1 }])).size).toBe(0);
  });

  it("shows Letterboxd, the audience, Trakt and the blend", () => {
    const tiles = mdbTiles(
      {
        score: 88,
        ratings: {
          letterboxd: { value: 4.2, url: "https://letterboxd.com/film/x" },
          popcorn: { value: 91 },
          trakt: { value: 8.4 },
        },
      },
      false,
    );
    const byLabel = Object.fromEntries(tiles.map((t) => [t.label, t.value]));
    expect(byLabel).toEqual({
      Letterboxd: "4.2",
      Попкорн: "91%",
      Trakt: "84%",
      MyAnimeList: null,
      MDBList: "88",
    });
    expect(mdbTiles(undefined, true)[0].value).toBeUndefined();
    expect(mdbTiles(null, false).every((t) => t.value === null)).toBe(true);
  });

  it("asks once for many titles and keeps the answers", async () => {
    api.mdbScores.mockResolvedValue({ "603": { score: 90, ratings: {} } });
    const first = await fetchMdbBatch([
      { type: "movie", id: 603 },
      { type: "movie", id: 603 },
    ]);
    expect(first.get("movie:603")?.score).toBe(90);
    expect(api.mdbScores).toHaveBeenCalledWith("movie", [603]);
    await fetchMdbBatch([{ type: "movie", id: 603 }]);
    expect(api.mdbScores).toHaveBeenCalledTimes(1);
  });

  it("turns popular lists into shelves that open with their name", async () => {
    api.mdbTopLists.mockResolvedValue([
      { id: 1, name: "A", mediatype: "movie", items: 40, likes: 10 },
      { id: 2, name: "B", mediatype: "show", items: 40, likes: 30 },
      { id: 3, name: "Tiny", mediatype: "movie", items: 2, likes: 99 },
    ]);
    const lists = await mdbShelfLists(4, 0);
    expect(lists.map((l) => l.id)).toEqual([2, 1]);
    expect(feedById("mdb-2")?.title).toBe("B");
    expect(feedById("mdb-77")?.title).toBe("Добірка MDBList");

    api.mdbList.mockResolvedValue({
      items: [
        {
          id: 603,
          type: "movie",
          title: "Матриця",
          year: 1999,
          poster: "/a.jpg",
        },
        {
          id: 1396,
          type: "tv",
          title: "Пуститися берега",
          year: 2008,
          poster: "https://x.example/p.jpg",
        },
      ],
      more: true,
    });
    const page = await loadMdbList(2, 1);
    expect(page.total_pages).toBe(2);
    expect(page.results[0]).toMatchObject({
      title: "Матриця",
      release_date: "1999-01-01",
      media_type: "movie",
    });
    expect(page.results[1]).toMatchObject({
      name: "Пуститися берега",
      media_type: "tv",
    });
    expect(posterUrl(page.results[1].poster_path)).toBe(
      "https://x.example/p.jpg",
    );
  });

  it("lets critics and audiences lift a title in the evening picks", () => {
    const pick = (id: number, score: number, quality: number): Scored => ({
      key: `movie:${id}`,
      type: "movie",
      item: { id },
      score,
      quality,
      reasons: ["твоє: драма"],
      genres: [],
      seedIds: [],
    });
    const out = blendConsensus(
      [pick(1, 0.6, 0.6), pick(2, 0.58, 0.6)],
      new Map([
        ["movie:1", 60],
        ["movie:2", 94],
      ]),
    );
    expect(out.map((p) => p.item.id)).toEqual([2, 1]);
    expect(out[0].reasons).toEqual([
      "твоє: драма",
      "критики й глядачі разом: 94/100",
    ]);
  });
});
