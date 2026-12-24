import { useEffect, useMemo, useState } from "react";
import {
  adviceQueue,
  readAdvice,
  refuseAdvice,
  rememberAdvice,
  type Advice,
} from "./advice";
import type { LibraryItem } from "./library";
import type { Picks } from "./picks";

/** Away for this long, coming back counts as opening the app again. */
const NEW_VISIT = 2 * 3600_000;

/** What this visit advises: holds still while the person walks the screens. */
let current: { uid: string; key: string } | null = null;

/**
 * One advice per visit, and the next ones on request. `null` while the
 * selections load or when nothing is left to advise.
 */
export function useAdvice(
  uid: string | null,
  picks: Picks[] | null,
  library: LibraryItem[],
  ready: boolean,
) {
  const [version, setVersion] = useState(0);
  const again = () => setVersion((n) => n + 1);

  const queue = useMemo(
    () =>
      uid && picks && ready ? adviceQueue(picks, library, readAdvice(uid)) : [],
    [uid, picks, library, ready, version],
  );
  const held =
    current && current.uid === uid
      ? queue.find((x) => x.key === current!.key)
      : undefined;
  const advice: Advice | null = held ?? queue[0] ?? null;

  useEffect(() => {
    if (!uid || !advice || held) return;
    current = { uid, key: advice.key };
    rememberAdvice(uid, advice.key);
  }, [uid, advice?.key]);

  useEffect(() => {
    let away = 0;
    const onChange = () => {
      if (document.visibilityState === "hidden") away = Date.now();
      else if (away && Date.now() - away > NEW_VISIT) {
        current = null;
        away = 0;
        again();
      }
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  return {
    advice,
    /** Today's first, then those that come next. */
    queue: advice ? [advice, ...queue.filter((x) => x.key !== advice.key)] : [],
    next: () => {
      current = null;
      again();
    },
    refuse: () => {
      if (uid && advice) refuseAdvice(uid, advice.key);
      current = null;
      again();
    },
  };
}
