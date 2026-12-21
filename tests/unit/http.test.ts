import { afterEach, beforeEach, expect, it, vi } from "vitest";
beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());
it("deduplicates concurrent requests and caches successful responses", async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ value: 1 })));
  vi.stubGlobal("fetch", fetcher);
  const { requestJson } = await import("../../src/lib/http");
  const values = await Promise.all([
    requestJson("https://example.test/1"),
    requestJson("https://example.test/1"),
  ]);
  expect(values).toEqual([{ value: 1 }, { value: 1 }]);
  await requestJson("https://example.test/1");
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("limits concurrent network operations to six", async () => {
  let active = 0;
  let peak = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return new Response("{}");
    }),
  );
  const { requestJson } = await import("../../src/lib/http");
  await Promise.all(
    Array.from({ length: 20 }, (_, n) =>
      requestJson(`https://example.test/${n}`),
    ),
  );
  expect(peak).toBe(6);
});
it("does not retry authorization failures or cache their result", async () => {
  const fetcher = vi.fn(async () => new Response("{}", { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const { requestJson } = await import("../../src/lib/http");
  await expect(requestJson("https://example.test/1")).rejects.toThrow(
    "BAD_KEY",
  );
  await expect(requestJson("https://example.test/1")).rejects.toThrow(
    "BAD_KEY",
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("local game details do not wait behind slow external catalog requests", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("https://")) await gate;
      return new Response("{}");
    }),
  );
  const { requestJson } = await import("../../src/lib/http");
  const slow = Array.from({ length: 6 }, (_, n) =>
    requestJson(`https://slow.test/${n}`),
  );
  try {
    await expect(
      requestJson("/umbra/catalog/details/620.json"),
    ).resolves.toEqual({});
  } finally {
    release();
    await Promise.all(slow);
  }
});
it("serves high-priority requests before queued low-priority ones", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/busy/")) await gate;
      order.push(url);
      return new Response("{}");
    }),
  );
  const { requestJson } = await import("../../src/lib/http");
  // Six slow requests take every slot; the rest wait in the queue.
  const busy = Array.from({ length: 6 }, (_, n) =>
    requestJson(`https://x.test/busy/${n}`),
  );
  const low = requestJson("https://x.test/low", 60_000, { priority: "low" });
  const high = requestJson("https://x.test/high", 60_000, {
    priority: "high",
  });
  release();
  await Promise.all([...busy, low, high]);
  expect(order.indexOf("https://x.test/high")).toBeLessThan(
    order.indexOf("https://x.test/low"),
  );
});
it("reads a body cut off halfway as a network failure, after one more try", async () => {
  const fetcher = vi.fn(async () => new Response('{"value":'));
  vi.stubGlobal("fetch", fetcher);
  const { requestJson } = await import("../../src/lib/http");
  await expect(requestJson("https://example.test/cut")).rejects.toThrow(
    "NETWORK",
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});
