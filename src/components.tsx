import { Suspense, lazy, memo, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  mediaOf,
  posterUrl,
  titleOf,
  type MediaType,
  type TmdbItem,
} from "./lib/tmdb";
import { yearOf } from "./lib/format";
import { premiereLabel } from "./lib/upcoming";
import { cachedRating, ensureImdbRating, subscribeRating } from "./lib/ratings";
import { PLATFORMS } from "./lib/providers";
import { SyncStatus } from "./components/SyncStatus";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { InstallPrompt } from "./components/InstallPrompt";
import { BrandLockup } from "./components/Brand";
import { AccountMenu } from "./components/AccountMenu";
import { FriendBadge, FriendsIndexProvider } from "./components/FriendsIndex";
import { useTvScreenFocus } from "./components/TvFocus";
import { isTv } from "./lib/tvMode";

// Loaded with the games code, only inside the games section.
const SteamAutoSync = lazy(() =>
  import("./components/GameCollection").then((m) => ({
    default: m.SteamAutoSync,
  })),
);

/** How long a screen may take to fill in before its place is given up. */
const HOLD_MS = 4_000;

/**
 * Back to a screen whose lists load again: the page is too short at first
 * for its old place, so it is scrolled there as soon as it has grown enough.
 * Any touch, wheel or key of the person ends it.
 */
function holdScroll(top: number) {
  let holding = true;
  const observer = new ResizeObserver(() => settle());
  const events = ["pointerdown", "wheel", "touchstart", "keydown"] as const;
  const end = () => {
    if (!holding) return;
    holding = false;
    observer.disconnect();
    window.clearTimeout(timer);
    events.forEach((e) => window.removeEventListener(e, end));
  };
  const settle = () => {
    const reach = document.documentElement.scrollHeight - window.innerHeight;
    if (reach < top - 1) return;
    window.scrollTo({ top, behavior: "auto" });
    end();
  };
  const timer = window.setTimeout(end, HOLD_MS);
  events.forEach((e) =>
    window.addEventListener(e, end, { passive: true, once: true }),
  );
  observer.observe(document.documentElement);
  observer.observe(document.body);
  settle();
  return Object.assign(end, { holding: () => holding });
}

export function Layout({
  children,
  bare = false,
}: {
  children: ReactNode;
  bare?: boolean;
}) {
  const location = useLocation();
  const scrollY = useRef(new Map<string, number>());
  useTvScreenFocus(`${location.key} ${location.pathname}`);
  useLayoutEffect(() => {
    const saved = scrollY.current.get(location.key) ?? 0;
    window.scrollTo({ top: saved, behavior: "auto" });
    const stop = saved > 0 ? holdScroll(saved) : undefined;
    // Read as the person scrolls: by the time the screen is replaced, the
    // page may already be short and the browser may have moved it up.
    const remember = () => {
      if (!stop?.holding()) scrollY.current.set(location.key, window.scrollY);
    };
    window.addEventListener("scroll", remember, { passive: true });
    return () => {
      window.removeEventListener("scroll", remember);
      stop?.();
    };
  }, [location.key]);

  if (bare)
    return (
      <div
        className="min-h-dvh bg-canvas text-ink"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
      >
        <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:px-6">
          {children}
        </main>
        <UpdatePrompt />
      </div>
    );
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <Header />
      <main className="mx-auto w-full max-w-6xl px-4 pb-32 pt-6 sm:px-6">
        <SyncStatus />
        <FriendsIndexProvider>{children}</FriendsIndexProvider>
      </main>
      {isTv ? null : <InstallPrompt />}
      <UpdatePrompt />
      <nav className="fixed inset-x-0 bottom-0 z-30 md:hidden tv:hidden">
        <div className="border-t border-hairline bg-[#0c0c0c]/95 backdrop-blur-md">
          <SectionTabs />
        </div>
        <div
          className="bg-[#0c0c0c]"
          style={{ height: "env(safe-area-inset-bottom)" }}
        />
      </nav>
    </div>
  );
}

function TabIcon({
  name,
}: {
  name: "feed" | "search" | "platforms" | "library";
}) {
  const common = {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: "h-[22px] w-[22px]",
    "aria-hidden": true,
  };
  if (name === "feed") {
    return (
      <svg {...common}>
        <rect x="3.5" y="5" width="17" height="14" rx="2" />
        <path d="M8 5v14M16 5v14" />
      </svg>
    );
  }
  if (name === "search") {
    return (
      <svg {...common}>
        <circle cx="11" cy="11" r="6" />
        <path d="M15.5 15.5 20 20" />
      </svg>
    );
  }
  if (name === "platforms") {
    return (
      <svg {...common}>
        <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M6 4.5h12a1 1 0 0 1 1 1V20l-7-3.5L5 20V5.5a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

function SectionTabs() {
  const { pathname } = useLocation();
  const games = pathname.startsWith("/games");
  const tabs = games
    ? [
        { to: "/games", label: "Стрічка", icon: "feed" as const, end: true },
        { to: "/games/search", label: "Пошук", icon: "search" as const },
        {
          to: "/games/platforms",
          label: "Платформи",
          icon: "platforms" as const,
        },
        { to: "/games/library", label: "Колекція", icon: "library" as const },
      ]
    : [
        { to: "/", label: "Стрічка", icon: "feed" as const, end: true },
        { to: "/search", label: "Пошук", icon: "search" as const },
        { to: "/platforms", label: "Платформи", icon: "platforms" as const },
        { to: "/library", label: "Колекція", icon: "library" as const },
      ];
  return (
    <div className="grid h-16 grid-cols-4">
      {tabs.map((tab) => (
        <Tab key={tab.to} {...tab} />
      ))}
      {games ? (
        <Suspense fallback={null}>
          <SteamAutoSync />
        </Suspense>
      ) : null}
    </div>
  );
}

function Tab({
  to,
  label,
  icon,
  end,
}: {
  to: string;
  label: string;
  icon: "feed" | "search" | "platforms" | "library";
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `relative flex h-full flex-col items-center justify-center gap-1 ${isActive ? "text-ink" : "text-dim"}`
      }
    >
      {({ isActive }) => (
        <>
          <span
            className={`absolute top-0 h-0.5 w-7 rounded-full ${isActive ? "bg-accent" : "bg-transparent"}`}
          />
          <span className={isActive ? "text-accent" : "text-dim"}>
            <TabIcon name={icon} />
          </span>
          <span
            className={`max-w-full truncate px-1 font-mono text-[10px] leading-none uppercase tracking-[0.08em] ${isActive ? "text-ink" : "text-dim"}`}
          >
            {label}
          </span>
        </>
      )}
    </NavLink>
  );
}

function canGoBack() {
  const idx = (window.history.state as { idx?: number } | null)?.idx;
  return typeof idx === "number" && idx > 0;
}

function BackButton() {
  const navigate = useNavigate();
  const location = useLocation();
  const home = location.pathname === "/" || location.pathname === "/games";
  // On TV the remote has its own Back.
  if (home || isTv) return null;
  return (
    <button
      type="button"
      aria-label="Назад"
      onClick={() => {
        if (canGoBack()) navigate(-1);
        else if (location.pathname !== "/") navigate("/");
      }}
      className="flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-card px-2.5 text-mute sm:px-3"
    >
      <svg
        viewBox="0 0 24 24"
        className="h-[18px] w-[18px] text-accent"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14.5 6.5 8.5 12l6 5.5" />
      </svg>
      <span className="hidden font-mono text-[10px] uppercase tracking-[0.14em] sm:inline">
        Назад
      </span>
    </button>
  );
}

function ModeSwitch() {
  const { pathname } = useLocation();
  // Games are not part of the TV app.
  if (isTv) return <span className="ml-auto" />;
  const games = pathname.startsWith("/games");
  const item = (active: boolean) =>
    `flex h-8 items-center rounded-full px-3 font-mono text-[10px] uppercase tracking-[0.12em] ${active ? "bg-ink text-canvas" : "text-mute"}`;
  return (
    <div className="ml-auto flex h-10 shrink-0 items-center rounded-full border border-hairline bg-card p-1">
      <Link to="/" className={item(!games)}>
        Фільми
      </Link>
      <Link to="/games" className={item(games)}>
        Ігри
      </Link>
    </div>
  );
}

function Header() {
  const { pathname } = useLocation();
  const games = pathname.startsWith("/games");
  const links = isTv
    ? [
        { to: "/", label: "Стрічка", end: true },
        { to: "/search", label: "Пошук" },
        { to: "/tonight", label: "На вечір" },
        { to: "/library", label: "Колекція" },
        { to: "/platforms", label: "Платформи" },
      ]
    : games
      ? [
          { to: "/games", label: "Стрічка", end: true },
          { to: "/games/search", label: "Пошук" },
          { to: "/games/platforms", label: "Платформи" },
          { to: "/games/library", label: "Колекція" },
        ]
      : [
          { to: "/", label: "Стрічка", end: true },
          { to: "/search", label: "Пошук" },
          { to: "/platforms", label: "Платформи" },
          { to: "/library", label: "Колекція" },
          { to: "/guide", label: "Довідник" },
        ];
  return (
    <header
      className="sticky top-0 z-40 border-b border-hairline bg-canvas/85 backdrop-blur-md"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3 sm:gap-3 sm:px-6">
        <BackButton />
        <Link
          to="/"
          // On TV "Стрічка" in the menu does the same.
          tabIndex={isTv ? -1 : undefined}
          className="inline-flex shrink-0 items-center"
        >
          <BrandLockup />
        </Link>
        <nav className="hidden items-center gap-5 text-sm text-mute md:flex tv:flex tv:gap-1 tv:text-base">
          {links.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) =>
                `${isActive ? "text-ink tv:bg-white/10" : "hover:text-ink"} tv:rounded-full tv:px-3 tv:py-1.5`
              }
            >
              {link.label}
            </NavLink>
          ))}
        </nav>
        <ModeSwitch />
        <AccountMenu />
      </div>
    </header>
  );
}

export function RatingBadge({ type, id }: { type: MediaType; id: number }) {
  const [, setTick] = useState(0);
  useEffect(
    () => subscribeRating(type, id, () => setTick((n) => n + 1)),
    [type, id],
  );
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void ensureImdbRating(type, id).catch(() => undefined);
        }
      },
      { rootMargin: "150px" },
    );
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, [type, id]);
  const score = cachedRating(type, id).imdb;
  if (!score)
    return <div ref={root} className="absolute bottom-1.5 right-1.5" />;
  return (
    <div
      ref={root}
      className="absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 leading-none backdrop-blur-sm"
    >
      <p
        className="font-mono text-sm font-bold text-[#f5c518]"
        aria-label={`IMDb ${score}`}
      >
        {score}
      </p>
    </div>
  );
}

export function PersonLink({
  id,
  name,
  className = "",
}: {
  id: number;
  name: string;
  className?: string;
}) {
  return (
    <Link
      to={`/person/${id}`}
      className={`text-ink underline decoration-hairline underline-offset-4 hover:decoration-accent ${className}`}
    >
      {name}
    </Link>
  );
}

/** Memoized: the home screen holds hundreds of these. */
export const PosterCard = memo(function PosterCard({
  item,
  type,
  layout = "row",
}: {
  item: TmdbItem;
  type?: MediaType;
  layout?: "row" | "grid";
}) {
  const media = mediaOf(item, type);
  const poster = posterUrl(item.poster_path);
  const year = yearOf(item.release_date || item.first_air_date);
  return (
    <Link
      to={`/title/${media}/${item.id}`}
      className={`group block ${layout === "grid" ? "w-full" : "w-[42vw] shrink-0 sm:w-40"}`}
    >
      <div className="poster-hover relative overflow-hidden rounded-xl border border-hairline bg-card">
        {poster ? (
          <img
            src={poster}
            alt={titleOf(item)}
            className="aspect-[2/3] w-full object-cover"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="flex aspect-[2/3] items-end p-3 text-sm text-mute">
            {titleOf(item)}
          </div>
        )}
        <FriendBadge type={media} id={item.id} />
        <RatingBadge type={media} id={item.id} />
      </div>
      <div className="mt-2 space-y-0.5">
        <p className="line-clamp-2 text-sm leading-snug">{titleOf(item)}</p>
        {item.upcoming_date ? (
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-accent">
            {item.upcoming_season ? `сезон ${item.upcoming_season} · ` : ""}
            {premiereLabel(item.upcoming_date)}
          </p>
        ) : (
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-dim">
            {media === "tv" ? "серіал" : "фільм"}
            {year ? ` · ${year}` : ""}
          </p>
        )}
      </div>
    </Link>
  );
});

export function Row({
  title,
  items,
  type,
  to,
  loading = false,
  animate = true,
}: {
  title: string;
  items: TmdbItem[];
  type?: MediaType;
  to?: string;
  loading?: boolean;
  animate?: boolean;
}) {
  const visible = items.filter((i) => i.media_type !== "person");
  if (!visible.length) {
    if (!loading) return null;
    return (
      <section aria-hidden="true" data-tv-wait className="mb-10">
        <div className="mb-3 flex items-end justify-between gap-3">
          <div className="h-7 w-48 animate-pulse rounded-lg bg-card" />
        </div>
        <div className="row-scroll flex gap-3 overflow-x-auto pb-2">
          {Array.from({ length: 6 }, (_, idx) => (
            <div key={idx} className="w-[42vw] shrink-0 sm:w-40">
              <div className="aspect-[2/3] w-full animate-pulse rounded-xl border border-hairline bg-card" />
              <div className="mt-2 space-y-1">
                <div className="h-4 w-4/5 animate-pulse rounded bg-card" />
                <div className="h-3.5 w-1/2 animate-pulse rounded bg-card" />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }
  return (
    <section className={`${animate ? "rise " : ""}mb-10`}>
      <div className="mb-3 flex items-end justify-between gap-3">
        <h2 className="text-lg font-medium tracking-tight">{title}</h2>
        {to ? (
          <Link
            to={to}
            // On TV the row ends with "Ще" instead.
            className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent tv:hidden"
          >
            Усі
          </Link>
        ) : null}
      </div>
      <div className="row-scroll flex gap-3 overflow-x-auto pb-2">
        {visible.map((item) => (
          <PosterCard
            key={`${mediaOf(item, type)}-${item.id}`}
            item={item}
            type={type}
          />
        ))}
        {to ? (
          <Link
            to={to}
            className="flex w-[42vw] shrink-0 flex-col items-center justify-center rounded-xl border border-hairline bg-card text-center sm:w-40"
          >
            <span className="text-2xl text-accent">→</span>
            <span className="mt-2 font-mono text-[11px] uppercase tracking-[0.14em] text-mute">
              Ще
            </span>
          </Link>
        ) : null}
      </div>
    </section>
  );
}

export function Grid({ items, type }: { items: TmdbItem[]; type?: MediaType }) {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
      {items
        .filter((i) => i.media_type !== "person")
        .map((item) => (
          <PosterCard
            key={`${mediaOf(item, type)}-${item.id}`}
            item={item}
            type={type}
            layout="grid"
          />
        ))}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="py-16 text-center text-sm text-mute">{text}</p>;
}

export function PlatformChip({ id }: { id: number }) {
  const p = PLATFORMS.find((x) => x.id === id);
  if (!p) return null;
  return (
    <Link
      to={`/platforms/${p.slug}`}
      className="inline-flex items-center gap-2 rounded-full border border-hairline bg-card px-3 py-1 text-xs text-mute hover:text-ink"
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ background: p.tint }}
      />
      {p.name}
    </Link>
  );
}

/**
 * Answers of keyed useAsync calls, kept while the app is open: a screen
 * opened again (Back to the feed) shows them at once instead of reloading.
 */
const WARM_TTL = 5 * 60_000;
const MAX_WARM = 160;
const warmCache = new Map<string, { at: number; value: unknown }>();

export function hasWarmCache(key: string): boolean {
  return warmCache.has(key);
}

function writeWarmCache(key: string, value: unknown) {
  warmCache.delete(key);
  warmCache.set(key, { at: Date.now(), value });
  if (warmCache.size > MAX_WARM) {
    const oldest = warmCache.keys().next().value;
    if (oldest !== undefined) warmCache.delete(oldest);
  }
}

function sameDeps(a: unknown[], b: unknown[]) {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/** Failed loads, tried again when the connection or the app comes back. */
const failedLoads = new Set<() => void>();
const RETRY_AFTER = 4_000;
let watchingReturn = false;
function watchReturn() {
  if (watchingReturn || typeof window === "undefined") return;
  watchingReturn = true;
  const again = () => {
    if (document.visibilityState !== "visible" || !navigator.onLine) return;
    [...failedLoads].forEach((retry) => retry());
  };
  window.addEventListener("online", again);
  document.addEventListener("visibilitychange", again);
}

export function useAsync<T>(
  fn: () => Promise<T>,
  deps: unknown[],
  cacheKey?: string,
) {
  const warm = cacheKey ? warmCache.get(cacheKey) : undefined;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    deps: unknown[] | null;
    data: T | null;
    error: string | null;
  }>(() =>
    warm !== undefined
      ? { deps, data: warm.value as T, error: null }
      : { deps: null, data: null, error: null },
  );

  const matched = state.deps !== null && sameDeps(state.deps, deps);
  const error = matched ? state.error : null;

  useEffect(() => {
    let alive = true;
    const hit = cacheKey ? warmCache.get(cacheKey) : undefined;
    if (hit !== undefined && Date.now() - hit.at < WARM_TTL) {
      if (!matched) {
        setState({ deps, data: hit.value as T, error: null });
      }
      return () => {
        alive = false;
      };
    }
    Promise.resolve()
      .then(fn)
      .then((res) => {
        if (cacheKey) writeWarmCache(cacheKey, res);
        if (alive) setState({ deps, data: res, error: null });
      })
      .catch((err: Error) => {
        if (!alive) return;
        if (hit !== undefined) {
          setState({ deps, data: hit.value as T, error: null });
        } else {
          setState({ deps, data: null, error: err.message });
        }
      });
    return () => {
      alive = false;
    };
  }, [...deps, attempt]);

  // A failed load heals by itself: once the connection or the app is back.
  useEffect(() => {
    if (!error) return;
    watchReturn();
    const since = Date.now();
    const retry = () => {
      if (Date.now() - since > RETRY_AFTER) setAttempt((n) => n + 1);
    };
    failedLoads.add(retry);
    return () => {
      failedLoads.delete(retry);
    };
  }, [error, attempt]);

  return {
    data: matched ? state.data : warm !== undefined ? (warm.value as T) : null,
    error,
    loading: !matched && warm === undefined,
    /** Loads again; after an error the screen shows it as loading. */
    retry: () => {
      setState((s) => (s.error ? { deps: null, data: null, error: null } : s));
      setAttempt((n) => n + 1);
    },
  };
}

export function ErrorBox({
  code,
  onRetry,
}: {
  code: string;
  /** Without it "Повторить" reloads the page. */
  onRetry?: () => void;
}) {
  if (code === "BAD_KEY" || code === "NO_KEY") {
    return (
      <div className="rounded-2xl border border-hairline bg-card p-6 text-sm text-mute">
        Не вдалося підключити каталог TMDB.
      </div>
    );
  }
  const busy = /^HTTP_(429|5\d\d)$/.test(code);
  return (
    <div
      role="alert"
      className="rounded-2xl border border-hairline bg-card p-6 text-sm text-mute"
    >
      {code === "NETWORK" || !navigator.onLine
        ? "Немає зв’язку. Перевір інтернет — твоя колекція доступна й без мережі."
        : busy
          ? "Каталог фільмів (TMDB) зараз не відповідає. Спробуй через хвилину."
          : `Не вдалося завантажити дані (${code}).`}
      <button
        type="button"
        onClick={onRetry ?? (() => window.location.reload())}
        className="mt-3 block rounded-full border border-hairline px-4 py-1.5 text-ink"
      >
        Повторити
      </button>
    </div>
  );
}

export {
  ImageViewer,
  type GalleryImage,
  type ImageViewerProps,
} from "./components/ImageViewer";
