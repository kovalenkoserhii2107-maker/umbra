import type { Deps, Env } from "./env";
import { ApiError, bump, cached } from "./http";
import { readAnswer, searchAddress } from "./torrentParse";

export { matches, parseRelease, summarize } from "./torrentParse";

/*
 * What releases of a title exist on the trackers, through a Jackett-
 * compatible parser (Jackett itself or a public Jacred). Only facts for the
 * title card: quality, source, HDR, voice-overs, size, seeders. No links
 * or magnets leave the worker. Answers are kept six hours; a daily cap
 * keeps a public parser from being hammered.
 */

const DEFAULT_DAILY = 300;
const TTL = 6 * 3600;

/** An own parser from the secrets, else the public one. */
export const parserUrl = (env: Env) =>
  (env.JACKETT_URL || env.TORRENT_PARSER_URL || "").trim().replace(/\/+$/, "");

/**
 * The public parser's address for the app: some turn away requests from
 * data centres, where the worker lives, but answer a home connection. An own
 * parser (the secrets) is never given out.
 */
export const publicParser = (env: Env) =>
  env.JACKETT_URL ? "" : parserUrl(env);

export async function torrentsFor(
  deps: Deps,
  q: {
    type: "movie" | "tv";
    id: number;
    title: string;
    original: string;
    year: number | null;
  },
): Promise<string> {
  const base = parserUrl(deps.env);
  if (!/^https:\/\//.test(base))
    throw new ApiError(503, "torrents_not_configured", "No parser address");
  const key = `torrents/${q.type}/${q.id}`;
  const { body } = await cached(deps, key, TTL, async () => {
    const limit = Number(deps.env.TORRENTS_DAILY_LIMIT ?? DEFAULT_DAILY);
    const day = new Date(deps.now()).toISOString().slice(0, 10);
    if (!(await bump(deps, `torrents/day/${day}`, limit)))
      throw new ApiError(429, "torrents_limit", "Daily limit reached");
    const url = searchAddress(base, deps.env.JACKETT_API_KEY || "", q);
    let r: Response;
    try {
      r = await deps.fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiError(504, "torrents_timeout", "The parser did not answer");
    }
    if (!r.ok) throw new ApiError(502, "torrents_error", `Parser ${r.status}`);
    return JSON.stringify(readAnswer(await r.json().catch(() => null), q));
  });
  return body;
}
