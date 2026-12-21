import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VITE_TMDB_KEY", "key");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function serve(ratings: Record<string, number>, down = false) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.hostname === "api.themoviedb.org") {
        const id = Number(url.pathname.split("/")[3]);
        return Response.json({ imdb_id: `tt${id}` });
      }
      asked.push(url.search);
      if (down) return new Response("", { status: 404 });
      return Response.json(
        url.searchParams
          .getAll("id")
          .map((imdbId) => ({ imdbId, rating: ratings[imdbId] ?? null })),
      );
    }),
  );
  return asked;
}

it("asks for the ratings of posters shown together in one request", async () => {
  const asked = serve({ tt1: 7.1, tt2: 8.2 });
  const { ensureImdbRating, cachedRating } =
    await import("../../src/lib/ratings");
  expect(
    await Promise.all([1, 2, 3].map((id) => ensureImdbRating("movie", id))),
  ).toEqual(["7.1", "8.2", null]);
  expect(asked).toHaveLength(1);
  expect(cachedRating("movie", 2).imdb).toBe("8.2");
  // The one without a score is not asked for again.
  expect(await ensureImdbRating("movie", 3)).toBeNull();
  expect(asked).toHaveLength(1);
});

it("asks again after a failure: that is not «no score»", async () => {
  const asked = serve({}, true);
  const { ensureImdbRating, cachedRating } =
    await import("../../src/lib/ratings");
  expect(await ensureImdbRating("movie", 1)).toBeNull();
  expect(cachedRating("movie", 1).none).toBeUndefined();
  await ensureImdbRating("movie", 1);
  expect(asked).toHaveLength(2);
});
