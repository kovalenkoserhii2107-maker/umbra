import { describe, expect, it } from "vitest";
import { handle } from "../../worker/src/index";
import { parseScores } from "../../worker/src/mdblist";
import type { CacheLike, Deps, Env } from "../../worker/src/env";

const SITE = "https://kovalenkoserhii2107-maker.github.io";
const env: Env = { ALLOWED_ORIGINS: SITE, MDBLIST_API_KEY: "mdb-key" };

type Call = { url: string; init?: RequestInit };

function memoryCache(): CacheLike {
  const store = new Map<string, string>();
  return {
    async match(key) {
      const body = store.get(key.url);
      return body === undefined ? undefined : new Response(body);
    },
    async put(key, response) {
      store.set(key.url, await response.text());
    },
  };
}

function setup(respond: (call: Call) => Response, extra: Partial<Env> = {}) {
  const calls: Call[] = [];
  const pending: Promise<unknown>[] = [];
  const deps: Deps = {
    env: { ...env, ...extra },
    cache: memoryCache(),
    now: () => Date.UTC(2026, 11, 3),
    waitUntil: (task) => pending.push(task),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = { url: String(input), init };
      calls.push(call);
      return respond(call);
    }) as typeof fetch,
  };
  const send = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", SITE);
    const response = await handle(
      new Request(`https://umbra-api.example.workers.dev${path}`, {
        ...init,
        headers,
      }),
      deps,
    );
    await Promise.all(pending);
    return response;
  };
  return { calls, send };
}

const answer = {
  id: 1396,
  title: "Breaking Bad",
  score: 93,
  ratings: [
    {
      source: "imdb",
      value: 9.5,
      score: 95,
      votes: 2100000,
      url: "https://imdb.com/x",
    },
    { source: "tomatoes", value: 96, score: 96 },
    { source: "popcorn", value: 97, score: 97 },
    {
      source: "letterboxd",
      value: 4.4,
      score: 88,
      url: "https://letterboxd.com/x",
    },
    { source: "trakt", value: 92, score: 92 },
    { source: "rogerebert", value: 0, score: 0 },
    { source: "unknown", value: 5 },
  ],
};

describe("MDBList", () => {
  it("keeps every known source, whatever its name, and drops empty ones", () => {
    const scores = parseScores({
      score_average: 81.6,
      ratings: [
        { source: "RTAudience", value: "88" },
        { source: "letterrating", value: 4.1 },
        { source: "mal", value: 8.7 },
        { source: "metacritic", value: null },
      ],
    });
    expect(scores).toEqual({
      score: 82,
      ratings: {
        popcorn: { value: 88 },
        letterboxd: { value: 4.1 },
        myanimelist: { value: 8.7 },
      },
    });
  });

  it("gives a title's ratings by TMDB id, series as «show», kept a day", async () => {
    const { send, calls } = setup(() => Response.json(answer));
    const response = await send("/mdblist/title/tv/1396");
    expect(response.status).toBe(200);
    const data = (await response.json()) as ReturnType<typeof parseScores>;
    expect(data.score).toBe(93);
    expect(data.ratings.letterboxd).toEqual({
      value: 4.4,
      url: "https://letterboxd.com/x",
    });
    expect(data.ratings.imdb?.votes).toBe(2100000);
    expect(data.ratings).not.toHaveProperty("rogerebert");
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(
      "https://api.mdblist.com/tmdb/show/1396",
    );
    expect(url.searchParams.get("apikey")).toBe("mdb-key");
    await send("/mdblist/title/tv/1396");
    expect(calls).toHaveLength(1);
  });

  it("asks for many titles in one batch and only for those not cached", async () => {
    const { send, calls } = setup((call) =>
      call.init?.method === "POST"
        ? Response.json(
            (JSON.parse(String(call.init.body)).ids as number[]).map((id) => ({
              ...answer,
              id: 9999,
              ids: { tmdb: id, imdb: `tt${id}` },
              score: id === 603 ? 88 : 70,
            })),
          )
        : Response.json({ ...answer, score: 75 }),
    );
    await send("/mdblist/title/movie/27205");
    const response = await send("/mdblist/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "movie", ids: [603, 27205, 680] }),
    });
    const data = (await response.json()) as Record<string, { score: number }>;
    expect(data["603"].score).toBe(88);
    expect(data["27205"].score).toBe(75);
    expect(data["680"].score).toBe(70);
    const batch = calls.find((c) => c.init?.method === "POST")!;
    expect(new URL(batch.url).pathname).toBe("/tmdb/movie");
    expect(JSON.parse(String(batch.init!.body))).toEqual({ ids: [603, 680] });
  });

  it("turns popular lists and their items into catalog rows", async () => {
    const { send } = setup((call) =>
      call.url.includes("/lists/top")
        ? Response.json([
            {
              id: 7,
              name: "Top Watched This Week",
              mediatype: "movie",
              items: 50,
              likes: 900,
            },
            { id: 8, name: "", items: 3 },
          ])
        : Response.json({
            movies: [
              {
                id: 603,
                rank: 2,
                title: "The Matrix",
                release_year: 1999,
                ids: { tmdb: 603 },
                poster: "https://image.tmdb.org/t/p/w500/abc.jpg",
              },
            ],
            shows: [
              {
                id: 1396,
                rank: 1,
                title: "Breaking Bad",
                release_year: 2008,
                poster: "https://other.example/p.jpg",
              },
            ],
            pagination: { has_more: true },
          }),
    );
    const lists = await (await send("/mdblist/lists/top")).json();
    expect(lists).toEqual([
      {
        id: 7,
        name: "Top Watched This Week",
        mediatype: "movie",
        items: 50,
        likes: 900,
      },
    ]);
    const page = (await (await send("/mdblist/list/7?page=2")).json()) as {
      items: Array<{ id: number; type: string; poster: string | null }>;
      more: boolean;
    };
    expect(page.items).toEqual([
      {
        id: 1396,
        type: "tv",
        title: "Breaking Bad",
        year: 2008,
        poster: "https://other.example/p.jpg",
      },
      {
        id: 603,
        type: "movie",
        title: "The Matrix",
        year: 1999,
        poster: "/abc.jpg",
      },
    ]);
    expect(page.more).toBe(true);
  });

  it("says when there is no key and stops at the daily cap", async () => {
    const off = setup(() => Response.json(answer), { MDBLIST_API_KEY: "" });
    const r = await off.send("/mdblist/title/movie/1");
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe(
      "mdblist_not_configured",
    );
    const health = (await (await off.send("/health")).json()) as {
      services: Record<string, boolean>;
    };
    expect(health.services.mdblist).toBe(false);

    const capped = setup(() => Response.json(answer), {
      MDBLIST_DAILY_LIMIT: "1",
    });
    expect((await capped.send("/mdblist/title/movie/1")).status).toBe(200);
    const second = await capped.send("/mdblist/title/movie/2");
    expect(second.status).toBe(429);
    expect(((await second.json()) as { error: string }).error).toBe(
      "mdblist_limit",
    );
    expect(capped.calls).toHaveLength(1);
  });
});
