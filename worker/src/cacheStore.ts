import type { CacheLike } from "./env";

/**
 * The worker's cache. Cloudflare's Cache API does nothing on *.workers.dev
 * addresses, where this worker lives, so answers are kept in the isolate's
 * memory first and in a Durable Object (one per key) behind it: shared by
 * the whole world, it saves the daily limits of MDBList, OpenCritic and the
 * others. A cache that fails is only a miss, never an error.
 */

type Kept = { body: string; until: number };

type DurableState = {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    deleteAll(): Promise<void>;
    setAlarm(time: number): Promise<void>;
  };
};

/** One cached answer; it deletes itself once it is out of date. */
export class SharedCache {
  private state: DurableState;
  constructor(state: DurableState) {
    this.state = state;
  }

  async fetch(request: Request) {
    if (request.method === "PUT") {
      const kept = (await request.json()) as Kept;
      await this.state.storage.put("kept", kept);
      await this.state.storage.setAlarm(kept.until);
      return Response.json({ ok: true });
    }
    const kept = await this.state.storage.get<Kept>("kept");
    if (!kept || kept.until <= Date.now())
      return new Response(null, { status: 404 });
    return Response.json(kept);
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };
};

/** A Durable Object value holds up to 2 MB. */
const MAX_SHARED = 1_000_000;
const MAX_NEAR = 250_000;
const MAX_NEAR_TOTAL = 12_000_000;

/** Answers in this isolate's memory, the oldest leaving first. */
export function memoryStore(now: () => number = Date.now) {
  const map = new Map<string, Kept>();
  let size = 0;
  const drop = (key: string) => {
    const old = map.get(key);
    if (!old) return;
    size -= old.body.length;
    map.delete(key);
  };
  return {
    get(key: string): Kept | undefined {
      const kept = map.get(key);
      if (kept && kept.until <= now()) {
        drop(key);
        return undefined;
      }
      return kept;
    },
    set(key: string, kept: Kept) {
      drop(key);
      if (kept.body.length > MAX_NEAR) return;
      map.set(key, kept);
      size += kept.body.length;
      while (size > MAX_NEAR_TOTAL) drop(map.keys().next().value!);
    },
  };
}

const maxAge = (response: Response) =>
  Number(
    response.headers.get("Cache-Control")?.match(/max-age=(\d+)/)?.[1] ?? 0,
  );

export function sharedCache(
  namespace: Namespace,
  memory = memoryStore(),
  now: () => number = Date.now,
): CacheLike {
  const stub = (key: string) => namespace.get(namespace.idFromName(key));
  const near: CacheLike = {
    async match(request) {
      const kept = memory.get(request.url);
      return kept ? new Response(kept.body) : undefined;
    },
    async put(request, response) {
      const ttl = maxAge(response);
      if (ttl > 0)
        memory.set(request.url, {
          body: await response.text(),
          until: now() + ttl * 1000,
        });
    },
  };
  return {
    near,
    async match(request) {
      const key = request.url;
      const hit = memory.get(key);
      if (hit) return new Response(hit.body);
      try {
        const answer = await stub(key).fetch("https://cache/get");
        if (!answer.ok) return undefined;
        const kept = (await answer.json()) as Kept;
        memory.set(key, kept);
        return new Response(kept.body);
      } catch {
        return undefined;
      }
    },
    async put(request, response) {
      const key = request.url;
      const ttl = maxAge(response);
      if (ttl <= 0) return;
      const kept = {
        body: await response.text(),
        until: now() + ttl * 1000,
      };
      memory.set(key, kept);
      if (kept.body.length > MAX_SHARED) return;
      try {
        await stub(key).fetch("https://cache/put", {
          method: "PUT",
          body: JSON.stringify(kept),
        });
      } catch {
        /* kept in memory only */
      }
    },
  };
}
