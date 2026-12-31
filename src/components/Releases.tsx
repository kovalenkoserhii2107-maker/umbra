import { useEffect, useState } from "react";
import {
  ApiError,
  apiHealth,
  apiUrl,
  type QualityGroup,
  type Release,
  type TorrentSummary,
} from "../lib/api";
import { useAuth } from "../lib/auth";
import { loadReleases } from "../lib/releasesDirect";
import { groupsOf } from "../../worker/src/torrentParse";
import {
  SOURCE_LABEL,
  bestPick,
  groupVoices,
  ofQuality,
  qualityLabel,
  releaseVoices,
  sizeLabel,
  sharing,
  sizeRange,
  speedOf,
} from "../lib/torrents";

/*
 * Releases of a title on the trackers, for the accounts the worker allows
 * (TORRENT_USERS). Everyone else never sees the block and never asks.
 */
let ready: Promise<boolean> | null = null;
/** The worker has a parser; asked once a visit. */
function parserReady() {
  if (!apiUrl()) return Promise.resolve(false);
  ready ??= apiHealth()
    .then((h) => Boolean(h.services.torrents))
    .catch(() => {
      // No answer is not a "no": the next title asks again.
      ready = null;
      return false;
    });
  return ready;
}

/** Not this account: stop asking for this visit. */
let refused = false;

export type ReleasesState =
  | { status: "off" }
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; data: TorrentSummary };

export function useReleases(
  type: "movie" | "tv",
  id: number,
  q: { title: string; original: string; year: number | null },
): ReleasesState {
  const { account } = useAuth();
  const [state, setState] = useState<ReleasesState>({ status: "off" });
  const signedIn = Boolean(account);
  useEffect(() => {
    let alive = true;
    if (!signedIn || refused || !id) {
      setState({ status: "off" });
      return;
    }
    (async () => {
      if (!(await parserReady()) || !alive) return;
      setState({ status: "loading" });
      try {
        const data = await loadReleases(type, id, q);
        if (alive) setState({ status: "ready", data });
      } catch (error) {
        const code = error instanceof ApiError ? error.code : "network";
        if (code === "torrents_private" || code === "torrents_not_configured") {
          refused = true;
          if (alive) setState({ status: "off" });
        } else if (alive) setState({ status: "error", code });
      }
    })();
    return () => {
      alive = false;
    };
  }, [signedIn, type, id, q.title, q.original, q.year]);
  return state;
}

import { Section } from "./TitleDetails";

/**
 * «Роздачі»: the one to take, then a line for each quality — size, language,
 * speed — that opens into its releases. Only for the accounts the worker allows.
 */
export function Releases({
  type,
  id,
  title,
  original,
  year,
}: {
  type: "movie" | "tv";
  id: number;
  title: string;
  original: string;
  year: number | null;
}) {
  const state = useReleases(type, id, { title, original, year });
  const [open, setOpen] = useState<number | null>(null);
  if (state.status === "off") return null;
  if (state.status === "loading")
    return (
      <Section title="Роздачі">
        <div className="h-16 animate-pulse rounded-2xl border border-hairline bg-card" />
      </Section>
    );
  if (state.status === "error")
    return (
      <Section title="Роздачі">
        <p className="text-sm text-mute">
          {state.code === "torrents_limit"
            ? "Ліміт пошуку роздач на сьогодні вичерпано."
            : "Парсер роздач зараз не відповідає."}
        </p>
      </Section>
    );
  const s = state.data;
  if (!s.count)
    return (
      <Section title="Роздачі">
        <p className="text-sm text-mute">Роздач поки не знайдено.</p>
      </Section>
    );
  const groups = s.groups ?? groupsOf(s.releases);
  const pick = bestPick(s.releases);
  return (
    <Section title="Роздачі">
      <div className="overflow-hidden rounded-2xl border border-hairline bg-card">
        {s.camOnly ? (
          <p className="p-4 text-sm text-accent">
            Поки що лише екранки. Якісні роздачі з'являться після цифрового
            релізу.
          </p>
        ) : pick ? (
          <Best release={pick} />
        ) : (
          <p className="p-4 text-sm text-mute">
            Роздачі є, але зараз їх ніхто не роздає.
          </p>
        )}
        {groups.map((g) => (
          <QualityLine
            key={g.quality ?? 0}
            group={g}
            open={open === (g.quality ?? 0)}
            onToggle={() =>
              setOpen(open === (g.quality ?? 0) ? null : (g.quality ?? 0))
            }
            releases={ofQuality(s.releases, g.quality)}
          />
        ))}
      </div>
    </Section>
  );
}

/** Three bars, as of a phone's signal: how fast it will load, and why. */
export function Signal({ seeders }: { seeders: number }) {
  const { label, level } = speedOf(seeders);
  const color =
    level === 3 ? "bg-ok" : level === 2 ? "bg-accent" : "bg-[#f7768e]";
  return (
    <span className="shrink-0 whitespace-nowrap text-right text-xs text-mute">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="flex items-end gap-0.5">
          {[1, 2, 3].map((n) => (
            <span
              key={n}
              className={`w-1 rounded-sm ${n <= level ? color : "bg-hairline"}`}
              style={{ height: 3 + n * 3 }}
            />
          ))}
        </span>
        {label}
      </span>
      {seeders ? (
        <span className="mt-0.5 block">{sharing(seeders)}</span>
      ) : null}
    </span>
  );
}

export const hdrLabel = (x: { dv: boolean; hdr: boolean }) =>
  x.dv ? "Dolby Vision" : x.hdr ? "HDR" : null;

/** What to take, in one look. */
function Best({ release: r }: { release: Release }) {
  const voices = [...releaseVoices(r), ...(r.subtitles ? ["Субтитри"] : [])];
  const picture = hdrLabel({ dv: r.hdr === "dv", hdr: r.hdr !== null });
  return (
    <div className="bg-accent/10 p-4">
      <p className="text-xs text-accent">Найкращий варіант</p>
      <div className="mt-1 flex items-start justify-between gap-x-3">
        <p className="text-xl font-medium tracking-tight">
          {[qualityLabel(r.quality), picture].filter(Boolean).join(" ")}
          {r.size ? (
            <span className="text-mute"> · {sizeLabel(r.size)}</span>
          ) : null}
        </p>
        <Signal seeders={r.seeders} />
      </div>
      {voices.length ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {voices.map((v) => (
            <span
              key={v}
              className="rounded-full bg-white/10 px-2.5 py-1 text-xs text-ink"
            >
              {v}
            </span>
          ))}
        </div>
      ) : null}
      <p className="mt-2.5 text-xs text-mute">
        {[r.source ? SOURCE_LABEL[r.source] : null, r.tracker]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </div>
  );
}

/** One quality; a tap shows its releases. */
function QualityLine({
  group: g,
  open,
  onToggle,
  releases,
}: {
  group: QualityGroup;
  open: boolean;
  onToggle: () => void;
  releases: Release[];
}) {
  const voices = groupVoices(g);
  return (
    <div className="border-t border-hairline first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className="w-16 shrink-0">
          <span className="block text-base font-medium">
            {qualityLabel(g.quality)}
          </span>
          {hdrLabel(g) ? (
            <span className="block text-[11px] leading-tight text-mute">
              {hdrLabel(g)}
            </span>
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm">
            {sizeRange(g.minSize, g.maxSize) || "розмір невідомий"}
          </span>
          <span className="block text-xs text-mute">
            {voices.join(", ") || "Мова не вказана"}
          </span>
        </span>
        <Signal seeders={g.seeders} />
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className={`h-4 w-4 shrink-0 text-dim transition-transform ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <ul className="space-y-3 px-4 pb-4">
          {releases.map((r, i) => (
            <li key={`${r.tracker}-${r.title}-${i}`} title={r.title}>
              <div className="flex items-start justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <span>
                    {[
                      sizeLabel(r.size),
                      r.source ? SOURCE_LABEL[r.source] : null,
                      hdrLabel({ dv: r.hdr === "dv", hdr: r.hdr !== null }),
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Роздача"}
                  </span>
                  <p className="mt-0.5 text-xs leading-5 text-mute">
                    {[...r.voices, r.subtitles ? "субтитри" : null]
                      .filter(Boolean)
                      .join(", ") || "Мова не вказана"}
                    {r.tracker ? (
                      <span className="text-dim"> · {r.tracker}</span>
                    ) : null}
                  </p>
                </div>
                <Signal seeders={r.seeders} />
              </div>
            </li>
          ))}
          {g.count > releases.length ? (
            <li className="text-xs text-dim">
              і ще {g.count - releases.length}, де роздають менше
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
