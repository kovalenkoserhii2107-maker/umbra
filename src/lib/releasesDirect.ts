import {
  readAnswer,
  searchAddress,
  type Wanted,
} from "../../worker/src/torrentParse";
import { ApiError, torrentParser, torrents, type TorrentSummary } from "./api";
import { readStorage, writeStorage } from "./storage";

/*
 * Releases of a title: through the worker, and when the public parser turns
 * the worker away (it lives in a data centre), from this device, as Lampa
 * does. Only for the accounts the worker allows: it gives the address.
 */

const KEY = "umbra.releases.v1";
const TTL = 6 * 3600_000;
const MAX_KEPT = 40;

type Kept = Record<string, { at: number; value: TorrentSummary }>;

function read(): Kept {
  try {
    return (JSON.parse(readStorage(KEY) || "{}") as Kept) || {};
  } catch {
    return {};
  }
}

function keep(key: string, value: TorrentSummary) {
  const rows = Object.entries({ ...read(), [key]: { at: Date.now(), value } })
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_KEPT);
  writeStorage(KEY, JSON.stringify(Object.fromEntries(rows)));
}

/** The worker was turned away once: the next titles go straight. */
let parser: string | null = null;

async function direct(base: string, q: Wanted) {
  let response: Response;
  try {
    response = await fetch(searchAddress(base, "", q), {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiError(504, "torrents_timeout");
  }
  if (!response.ok) throw new ApiError(502, "torrents_error");
  const data: unknown = await response.json().catch(() => null);
  if (!data) throw new ApiError(502, "torrents_error");
  return readAnswer(data, q);
}

export async function loadReleases(
  type: "movie" | "tv",
  id: number,
  q: { title: string; original: string; year: number | null },
): Promise<TorrentSummary> {
  const wanted: Wanted = { type, ...q };
  const key = `${type}-${id}`;
  if (!parser) {
    try {
      return await torrents(type, id, q);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      if (code !== "torrents_error" && code !== "torrents_timeout") throw error;
      const { url } = await torrentParser();
      if (!/^https:\/\//.test(url)) throw error;
      parser = url;
    }
  }
  const hit = read()[key];
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = await direct(parser, wanted);
  keep(key, value);
  return value;
}
