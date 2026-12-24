import type { LibraryItem } from "./library";
import type { PickItem, Picks } from "./picks";
import { readStorage, writeStorage } from "./storage";

/*
 * «Claude радить»: one title each time the app is opened, out of the
 * selections Claude sent in advance (users/{uid}/picks). What is already in
 * the collection, was shown before or turned down does not come up; the
 * selections take turns, so evenings differ.
 */

export type Advice = PickItem & {
  key: string;
  /** The selection it comes from. */
  from: { id: string; title: string };
};

export type AdviceMemory = {
  /** When a title was last advised. */
  shown: Record<string, number>;
  /** Turned down for good. */
  no: string[];
};

const EMPTY: AdviceMemory = { shown: {}, no: [] };
const MAX_KEPT = 800;
const keyOf = (uid: string) => `umbra.advice.v1:${uid}`;

export function readAdvice(uid: string): AdviceMemory {
  try {
    const v = JSON.parse(readStorage(keyOf(uid)) || "null") as AdviceMemory;
    if (v && typeof v.shown === "object" && Array.isArray(v.no)) return v;
  } catch {
    /* damaged: start anew */
  }
  return EMPTY;
}

function write(uid: string, memory: AdviceMemory) {
  const shown = Object.entries(memory.shown)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_KEPT);
  writeStorage(
    keyOf(uid),
    JSON.stringify({
      shown: Object.fromEntries(shown),
      no: memory.no.slice(-MAX_KEPT),
    }),
  );
}

export function rememberAdvice(uid: string, key: string, now = Date.now()) {
  const memory = readAdvice(uid);
  write(uid, { ...memory, shown: { ...memory.shown, [key]: now } });
}

export function refuseAdvice(uid: string, key: string) {
  const memory = readAdvice(uid);
  if (!memory.no.includes(key))
    write(uid, { ...memory, no: [...memory.no, key] });
}

/**
 * Titles to advise, the next one first: never shown before shown ones (the
 * longest ago first), one from each selection in turn, starting with the
 * selection that has waited longest.
 */
export function adviceQueue(
  picks: Picks[],
  library: LibraryItem[],
  memory: AdviceMemory,
): Advice[] {
  const have = new Set(library.map((x) => `${x.type}-${x.id}`));
  const no = new Set(memory.no);
  const seen = new Set<string>();
  const last = (key: string) => memory.shown[key] ?? 0;
  const groups = picks
    .map((p) => ({
      // Turns are counted by all its titles, those since watched included.
      turn: Math.max(0, ...p.items.map((x) => last(`${x.type}-${x.id}`))),
      list: p.items
        .map((x) => ({
          ...x,
          key: `${x.type}-${x.id}`,
          from: { id: p.id, title: p.title },
        }))
        .filter((x) => {
          if (have.has(x.key) || no.has(x.key) || seen.has(x.key)) return false;
          seen.add(x.key);
          return true;
        }),
    }))
    .sort((a, b) => a.turn - b.turn);
  const round = (lists: Advice[][]) => {
    const out: Advice[] = [];
    for (let i = 0; lists.some((l) => i < l.length); i++)
      for (const l of lists) if (l[i]) out.push(l[i]);
    return out;
  };
  const fresh = round(groups.map((g) => g.list.filter((x) => !last(x.key))));
  const again = groups
    .flatMap((g) => g.list.filter((x) => last(x.key)))
    .sort((a, b) => last(a.key) - last(b.key));
  return [...fresh, ...again];
}
