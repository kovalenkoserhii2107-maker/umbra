import { useEffect, useRef, useState } from "react";
import { useRegisterSW } from "virtual:pwa-register/react";
import { useAppState } from "../state";
import { isTv } from "../lib/tvMode";

/** When the person last did something here; 0 — not yet since the start. */
let lastInput = 0;
if (typeof window !== "undefined")
  for (const type of ["pointerdown", "keydown", "wheel", "touchmove"])
    window.addEventListener(type, () => (lastInput = Date.now()), {
      passive: true,
      capture: true,
    });

const IDLE_MS = 60_000;

/** The new version reloads the page: never in the middle of using it. */
function quietNow() {
  if (document.visibilityState === "hidden") return true;
  const el = document.activeElement;
  const typed =
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
    el.value !== "";
  if (typed || document.querySelector("[role=dialog]")) return false;
  return !lastInput || Date.now() - lastInput > IDLE_MS;
}

export function UpdatePrompt() {
  const { sync } = useAppState();
  const [error, setError] = useState(false);
  const applying = useRef(false);
  const {
    needRefresh: [ready, setReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError: () => {
      if (!navigator.serviceWorker?.controller) setError(true);
    },
  });

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const check = async () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      try {
        const reg = await navigator.serviceWorker.getRegistration(
          import.meta.env.BASE_URL,
        );
        if (!reg || reg.installing) return;
        const res = await fetch(`${import.meta.env.BASE_URL}sw.js`, {
          cache: "no-store",
          headers: { "cache-control": "no-cache" },
        });
        if (res.ok) await reg.update();
      } catch {
        // Ignore transient network hiccups during background update checks.
      }
    };
    void navigator.serviceWorker.ready
      .then(() => check())
      .catch(() => undefined);
    const timer = setInterval(() => {
      void check();
    }, 60_000);
    const onVisible = () => {
      void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, []);

  // Downloaded updates apply by themselves on phone, desktop and TV: once no
  // library changes wait to sync, and the app is just opened, in the
  // background or left alone for a minute.
  useEffect(() => {
    if (!ready || sync === "pending") return;
    const apply = () => {
      if (applying.current || !quietNow()) return;
      applying.current = true;
      void updateServiceWorker(true).catch(() => {
        applying.current = false;
        setError(true);
      });
    };
    apply();
    const timer = setInterval(apply, 10_000);
    document.addEventListener("visibilitychange", apply);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", apply);
    };
  }, [ready, sync, updateServiceWorker]);

  if (isTv) return null;
  if (!error && !ready) return null;
  return (
    <aside
      role="status"
      className="fixed bottom-24 right-4 z-50 max-w-sm rounded-2xl border border-hairline bg-card p-4 shadow-xl"
    >
      <p className="text-sm">
        {ready
          ? "Доступна нова версія Umbra"
          : "Не вдалося увімкнути роботу без мережі. Перевір з'єднання."}
      </p>
      <div className="mt-3 flex gap-3 text-sm">
        {ready ? (
          <button
            disabled={sync === "pending"}
            onClick={() => {
              void updateServiceWorker(true).catch(() => setError(true));
            }}
            className="text-accent disabled:opacity-50"
          >
            {sync === "pending" ? "Зберігаю зміни…" : "Оновити"}
          </button>
        ) : null}
        <button
          onClick={() => {
            setReady(false);
            setError(false);
          }}
        >
          Пізніше
        </button>
      </div>
    </aside>
  );
}
