import { describe, expect, it } from "vitest";
import { adviceQueue, type AdviceMemory } from "../../src/lib/advice";
import type { LibraryItem } from "../../src/lib/library";
import type { Picks } from "../../src/lib/picks";

const picks = (id: string, ids: number[]): Picks => ({
  id,
  title: id,
  note: "",
  from: "Claude",
  createdAt: 1,
  items: ids.map((n) => ({
    type: "movie",
    id: n,
    title: `t${n}`,
    poster: "",
    backdrop: "",
    year: "2020",
    rating: null,
    reason: `r${n}`,
  })),
});
const have = (id: number) => ({ type: "movie", id }) as LibraryItem;
const none: AdviceMemory = { shown: {}, no: [] };
const ids = (list: Array<{ id: number }>) => list.map((x) => x.id);

describe("Claude's advice for each visit", () => {
  const all = [picks("a", [1, 2, 3]), picks("b", [11, 12])];
  it("takes the selections in turn, best first, each title once", () => {
    expect(ids(adviceQueue(all, [], none))).toEqual([1, 11, 2, 12, 3]);
    expect(ids(adviceQueue([...all, picks("c", [1, 21])], [], none))).toEqual([
      1, 11, 21, 2, 12, 3,
    ]);
  });
  it("leaves out what is in the collection or was turned down", () => {
    expect(
      ids(adviceQueue(all, [have(1)], { shown: {}, no: ["movie-11"] })),
    ).toEqual([2, 12, 3]);
  });
  it("does not repeat itself until everything was advised", () => {
    const memory: AdviceMemory = { shown: {}, no: [] };
    const order: number[] = [];
    for (let visit = 1; visit <= 6; visit++) {
      const next = adviceQueue(all, [], memory)[0];
      order.push(next.id);
      memory.shown[next.key] = visit;
    }
    expect(new Set(order.slice(0, 5)).size).toBe(5);
    // Neighbouring visits come from different selections while both last.
    expect(order.slice(0, 4).map((x) => x > 10)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    // Then from the one advised longest ago.
    expect(order[5]).toBe(order[0]);
  });
});
