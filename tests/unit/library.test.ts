import { describe, expect, it } from "vitest";
import {
  parseImport,
  parseItem,
  reuseItems,
  type LibraryItem,
} from "../../src/lib/library";
const item = {
  id: 1,
  type: "movie",
  title: "Film",
  poster: "",
  year: "2026",
  status: "watchlist",
  rating: null,
  note: "",
  updatedAt: 1,
};
describe("library validation and migration", () => {
  it("omits undefined optional fields before Firestore serialization", () => {
    const parsed = parseItem({
      ...item,
      season: undefined,
      episode: undefined,
    });
    expect(Object.hasOwn(parsed, "season")).toBe(false);
    expect(Object.values(parsed)).not.toContain(undefined);
  });
  it.each([
    null,
    {},
    { ...item, rating: 11 },
    { ...item, note: "x".repeat(5001) },
    { ...item, id: -1 },
    { ...item, status: "admin" },
    { ...item, poster: "javascript:alert(1)" },
  ])("rejects invalid rows atomically", (value) => {
    expect(() =>
      parseImport(JSON.stringify({ items: [item, value] })),
    ).toThrow();
  });
  it("supports old exports but deduplicates rows and strips unexpected fields", () => {
    const rows = parseImport(
      JSON.stringify({
        items: [item, { ...item, note: "new", role: "admin" }],
      }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].note).toBe("new");
    expect(rows[0]).not.toHaveProperty("role");
  });
  it("rejects unknown export versions", () =>
    expect(() =>
      parseImport(JSON.stringify({ version: 2, items: [item] })),
    ).toThrow());
});

describe("the library's objects between snapshots", () => {
  const item = (id: number, patch = {}) =>
    ({
      id,
      type: "movie",
      title: `t${id}`,
      poster: "",
      year: "2020",
      status: "watched",
      rating: 7,
      note: "",
      updatedAt: id,
      ...patch,
    }) as LibraryItem;
  it("stay the same when nothing changed, and only the changed one is new", () => {
    const prev = [item(1), item(2)];
    expect(reuseItems(prev, [item(1), item(2)])).toBe(prev);
    const next = reuseItems(prev, [item(1), item(2, { rating: 8 })]);
    expect(next).not.toBe(prev);
    expect(next[0]).toBe(prev[0]);
    expect(next[1].rating).toBe(8);
    expect(reuseItems(prev, [item(2), item(1)]).map((x) => x.id)).toEqual([
      2, 1,
    ]);
    expect(reuseItems(prev, [item(1)])).toHaveLength(1);
    expect(reuseItems(prev, [item(1), item(2, { season: 1 })])[1].season).toBe(
      1,
    );
  });
});
