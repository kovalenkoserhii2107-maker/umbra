import { useEffect, useState } from "react";
import { ApiError, apiHealth, apiUrl, type TorrentSummary } from "../lib/api";
import { useAuth } from "../lib/auth";
import { loadReleases } from "../lib/releasesDirect";
import {
  SOURCE_LABEL,
  groupReleases,
  qualityLabel,
  sizeLabel,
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

import { Aside, Section } from "./TitleDetails";

/**
 * «Роздачі»: what releases exist and how good they are — quality, HDR,
 * voice-overs, size, seeders. Only for the accounts the worker allows.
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
  const [open, setOpen] = useState(false);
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
  const chips = [
    s.best ? `до ${qualityLabel(s.best)}` : null,
    s.dv ? "Dolby Vision" : s.hdr ? "HDR" : null,
    s.maxSeeders ? `до ${s.maxSeeders} сидів` : "без сидів",
  ].filter(Boolean) as string[];
  const groups = groupReleases(s.releases);
  return (
    <Section title="Роздачі" aside={<Aside>{s.count} на трекерах</Aside>}>
      <div className="rounded-2xl border border-hairline bg-card p-4">
        {s.camOnly ? (
          <p className="mb-2 text-sm text-accent">
            Поки що лише екранки — якісні роздачі з'являться після цифрового
            релізу.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <span
              key={c}
              className="rounded-full bg-accent/15 px-2.5 py-1 font-mono text-[11px] text-accent"
            >
              {c}
            </span>
          ))}
          {s.voices.slice(0, 5).map((v) => (
            <span
              key={v}
              className="rounded-full border border-hairline px-2.5 py-1 text-[11px] text-mute"
            >
              {v}
            </span>
          ))}
        </div>
        <div className="mt-3 space-y-3">
          {groups.map((g) => {
            const list = open ? g.releases : g.releases.slice(0, 3);
            return (
              <div key={g.quality ?? 0}>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-dim">
                  {qualityLabel(g.quality)} · {g.releases.length}
                </p>
                <ul className="mt-1 space-y-1.5">
                  {list.map((r, i) => (
                    <li
                      key={`${r.tracker}-${r.title}-${i}`}
                      className="text-xs leading-5"
                      title={r.title}
                    >
                      <span className="text-ink">
                        {[
                          r.source ? SOURCE_LABEL[r.source] : null,
                          r.hdr === "dv" ? "DV" : r.hdr ? "HDR" : null,
                          sizeLabel(r.size),
                          ...r.audio,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "Роздача"}
                      </span>
                      <span className={r.seeders ? "text-ok" : "text-dim"}>
                        {" "}
                        ▲ {r.seeders}
                      </span>
                      <span className="text-dim">
                        {r.tracker ? ` · ${r.tracker}` : ""}
                      </span>
                      {r.voices.length || r.subtitles ? (
                        <span className="block text-mute">
                          {[...r.voices, r.subtitles ? "субтитри" : null]
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        {groups.some((g) => g.releases.length > 3) ? (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="mt-3 text-xs text-accent"
          >
            {open ? "Згорнути" : "Показати всі"}
          </button>
        ) : null}
      </div>
    </Section>
  );
}
