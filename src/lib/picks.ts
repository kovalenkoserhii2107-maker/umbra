import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
} from "firebase/firestore";
import { useEffect, useState } from "react";
import { firebaseDb } from "./firebase";
import type { TmdbItem } from "./tmdb";

/** A selection an assistant sent to the account (worker/src/mcp.ts, send_picks). */
export type PickItem = {
  type: "movie" | "tv";
  id: number;
  title: string;
  poster: string;
  backdrop: string;
  year: string;
  rating: number | null;
  reason: string;
};

export type Picks = {
  id: string;
  title: string;
  note: string;
  from: string;
  createdAt: number;
  items: PickItem[];
};

const millis = (v: unknown) =>
  typeof v === "number"
    ? v
    : ((v as { toMillis?: () => number } | null)?.toMillis?.() ?? 0);

function parse(id: string, data: Record<string, unknown>): Picks {
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    id,
    title: String(data.title ?? "Добірка"),
    note: String(data.note ?? ""),
    from: String(data.from ?? "Claude"),
    createdAt: millis(data.createdAt),
    items: items
      .map((x) => x as Record<string, unknown>)
      .filter(
        (x) =>
          (x.type === "movie" || x.type === "tv") && typeof x.id === "number",
      )
      .map((x) => ({
        type: x.type as "movie" | "tv",
        id: x.id as number,
        title: String(x.title ?? ""),
        poster: String(x.poster ?? ""),
        backdrop: String(x.backdrop ?? ""),
        year: String(x.year ?? ""),
        rating: typeof x.rating === "number" ? x.rating : null,
        reason: String(x.reason ?? ""),
      })),
  };
}

/** The latest selections, newest first. */
export function useAllPicks(uid: string | null, count = 10) {
  const [list, setList] = useState<Picks[] | null>(null);
  useEffect(() => {
    if (!uid) {
      setList([]);
      return;
    }
    return onSnapshot(
      query(
        collection(firebaseDb, "users", uid, "picks"),
        orderBy("createdAt", "desc"),
        limit(count),
      ),
      (snap) => setList(snap.docs.map((d) => parse(d.id, d.data()))),
      () => setList([]),
    );
  }, [uid, count]);
  return list;
}

export function usePicks(uid: string | null, id: string) {
  const [picks, setPicks] = useState<Picks | null | undefined>(undefined);
  useEffect(() => {
    if (!uid || !id) {
      setPicks(null);
      return;
    }
    return onSnapshot(
      doc(firebaseDb, "users", uid, "picks", id),
      (snap) => setPicks(snap.exists() ? parse(snap.id, snap.data()) : null),
      () => setPicks(null),
    );
  }, [uid, id]);
  return picks;
}

export const deletePicks = (uid: string, id: string) =>
  deleteDoc(doc(firebaseDb, "users", uid, "picks", id));

/** A selection's titles as catalog items, the reason as the overview. */
export const picksAsItems = (p: Picks): TmdbItem[] =>
  p.items.map((x) => ({
    id: x.id,
    title: x.type === "movie" ? x.title : undefined,
    name: x.type === "tv" ? x.title : undefined,
    poster_path: x.poster || null,
    backdrop_path: x.backdrop || null,
    release_date: x.type === "movie" && x.year ? `${x.year}-01-01` : undefined,
    first_air_date: x.type === "tv" && x.year ? `${x.year}-01-01` : undefined,
    vote_average: x.rating ?? undefined,
    vote_count: x.rating ? 100 : 0,
    overview: x.reason,
    media_type: x.type,
  }));

/** Recent enough to stand at the top of the home screen. */
export const isFresh = (p: Picks, days = 14) =>
  Date.now() - p.createdAt < days * 86400_000;
