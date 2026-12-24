import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../../worker/src/index";
import { resetAccessCache } from "../../worker/src/mcpAuth";
import {
  applyDevices,
  type Device,
  type DeviceOp,
  type DeviceStore,
} from "../../worker/src/tvRemote";
import type { CacheLike, Deps } from "../../worker/src/env";

const SITE = "https://kovalenkoserhii2107-maker.github.io";
const API = "https://umbra-api.example.workers.dev";
const PROJECT = "umbra-18ba8";
const NOW = Date.UTC(2026, 11, 20, 12);
const DOCS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/`;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

const b64url = (bytes: Uint8Array | string) =>
  btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const rsa = () =>
  crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  ) as Promise<CryptoKeyPair>;

let firebaseKeys: CryptoKeyPair;
let firebaseJwk: JsonWebKey;
let serviceAccount: string;

beforeAll(async () => {
  firebaseKeys = await rsa();
  firebaseJwk = await crypto.subtle.exportKey("jwk", firebaseKeys.publicKey);
  const der = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", (await rsa()).privateKey),
  );
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))
    .match(/.{1,64}/g)!
    .join("\n")}\n-----END PRIVATE KEY-----\n`;
  serviceAccount = JSON.stringify({
    client_email: "firebase-adminsdk@umbra-18ba8.iam.gserviceaccount.com",
    private_key: pem,
  });
});

beforeEach(() => resetAccessCache());

async function idToken(uid: string) {
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "key-1" }));
  const body = b64url(
    JSON.stringify({
      aud: PROJECT,
      iss: `https://securetoken.google.com/${PROJECT}`,
      sub: uid,
      iat: NOW / 1000 - 60,
      exp: NOW / 1000 + 3000,
    }),
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    firebaseKeys.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}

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

type Raw = { fields: Record<string, unknown>; updateTime: string };

/** Firestore's REST API, in memory. */
function fakeFirestore() {
  const docs = new Map<string, Raw>();
  let clock = 0;
  const respond = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname).split("/documents/")[1];
    const parts = path.split("/");
    const method = init?.method ?? "GET";
    if (method === "GET" && parts.length % 2 === 1) {
      const documents = [...docs]
        .filter(
          ([k]) =>
            k.startsWith(`${path}/`) &&
            k.split("/").length === parts.length + 1,
        )
        .map(([k, d]) => ({
          name: `projects/x/databases/(default)/documents/${k}`,
          ...d,
        }));
      return Response.json({ documents });
    }
    const current = docs.get(path);
    if (method === "GET")
      return current
        ? Response.json({
            name: `projects/x/databases/(default)/documents/${path}`,
            ...current,
          })
        : new Response("{}", { status: 404 });
    if (method === "DELETE") {
      docs.delete(path);
      return Response.json({});
    }
    const exists = u.searchParams.get("currentDocument.exists");
    const when = u.searchParams.get("currentDocument.updateTime");
    if (
      (exists === "true" && !current) ||
      (exists === "false" && current) ||
      (when && current?.updateTime !== when)
    )
      return new Response('{"error":{"status":"FAILED_PRECONDITION"}}', {
        status: 400,
      });
    const body = JSON.parse(String(init?.body)) as {
      fields: Record<string, unknown>;
    };
    const doc = { fields: body.fields, updateTime: `t${++clock}` };
    docs.set(path, doc);
    return Response.json({ name: `x/documents/${path}`, ...doc });
  };
  const plain = (path: string) => {
    const d = docs.get(path);
    if (!d) return null;
    return Object.fromEntries(
      Object.entries(d.fields).map(([k, v]) => [
        k,
        Object.values(v as object)[0],
      ]),
    );
  };
  return { docs, respond, plain };
}

const movie = (id: number, title: string) => ({
  id,
  title,
  original_title: title,
  release_date: "2014-11-05",
  poster_path: `/p${id}.jpg`,
  vote_average: 8.4,
  vote_count: 30000,
  overview: "Космос.",
  media_type: "movie",
});

function setup() {
  const store = fakeFirestore();
  const accounts = new Map<string, Device[]>();
  const devices: DeviceStore = (uid) => ({
    async run(op: DeviceOp) {
      const next = applyDevices(accounts.get(uid) ?? [], op, NOW);
      accounts.set(uid, next);
      return next;
    },
  });
  const pushes: any[] = [];
  const counter = { fetches: 0 };
  const pending: Promise<unknown>[] = [];
  const deps: Deps = {
    env: {
      ALLOWED_ORIGINS: SITE,
      FIREBASE_PROJECT_ID: PROJECT,
      FIREBASE_SERVICE_ACCOUNT: serviceAccount,
      TMDB_KEY: "tmdb",
      SITE_URL: `${SITE}/umbra/`,
    },
    devices,
    cache: memoryCache(),
    now: () => NOW,
    waitUntil: (task) => pending.push(task),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      counter.fetches++;
      const url = String(input);
      if (url.includes("securetoken@system.gserviceaccount.com"))
        return Response.json({
          keys: [{ ...firebaseJwk, kid: "key-1", alg: "RS256" }],
        });
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({
          access_token: "google-access",
          expires_in: 3600,
        });
      if (url.startsWith(DOCS)) {
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer google-access",
        );
        return store.respond(url, init);
      }
      if (url.startsWith("https://fcm.googleapis.com/")) {
        pushes.push(JSON.parse(String(init?.body)));
        return Response.json({ name: "sent" });
      }
      if (url.startsWith("https://api.themoviedb.org/3/")) {
        const u = new URL(url);
        if (u.pathname === "/3/search/multi")
          return Response.json({
            results: [
              movie(157336, "Інтерстеллар"),
              { id: 9, media_type: "person" },
            ],
          });
        if (u.pathname === "/3/movie/157336")
          return Response.json({
            ...movie(157336, "Інтерстеллар"),
            genres: [{ name: "фантастика" }],
            runtime: 169,
            keywords: {
              keywords: [{ name: "space" }, { name: "time travel" }],
            },
            credits: {
              crew: [{ name: "Christopher Nolan", job: "Director" }],
              cast: [{ name: "Matthew McConaughey" }],
            },
            "watch/providers": {
              results: { UA: { flatrate: [{ provider_name: "Netflix" }] } },
            },
            external_ids: { imdb_id: "tt0816692" },
          });
        if (u.pathname === "/3/tv/1396")
          return Response.json({
            id: 1396,
            name: "Пуститися берега",
            poster_path: "/bb.jpg",
            first_air_date: "2008-01-20",
            last_episode_to_air: {
              air_date: "2026-12-18",
              season_number: 2,
              episode_number: 5,
              name: "Нова",
            },
          });
        const any = u.pathname.match(/^\/3\/movie\/(5\d{3})$/);
        if (any)
          return Response.json({
            id: Number(any[1]),
            title: `Фільм ${any[1]}`,
            genres: [{ name: Number(any[1]) % 2 ? "драма" : "комедія" }],
            keywords: { keywords: [{ name: "friendship" }] },
            credits: { crew: [] },
          });
        if (u.pathname === "/3/movie/777")
          return Response.json({
            id: 777,
            title: "Прем'єра",
            poster_path: "/n.jpg",
            release_date: "2026-12-25",
          });
        return new Response("{}", { status: 404 });
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch,
  };
  const send = async (
    path: string,
    init: RequestInit = {},
    origin?: string,
  ) => {
    const headers = new Headers(init.headers);
    if (origin) headers.set("Origin", origin);
    const r = await handle(
      new Request(`${API}${path}`, { ...init, headers }),
      deps,
    );
    await Promise.all(pending);
    return r;
  };
  return { store, send, pushes, accounts, counter };
}

const verifier = "v".repeat(43) + "erifier-of-the-test";
async function challenge() {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return b64url(new Uint8Array(d));
}

/** Claude's whole sign-in: register, authorize, consent on the site, code → tokens. */
async function connect(t: ReturnType<typeof setup>, uid = "user-1") {
  const reg = await t.send("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK] }),
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const q = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    code_challenge: await challenge(),
    code_challenge_method: "S256",
    state: "st-1",
    scope: "umbra",
    resource: `${API}/mcp`,
  });
  const auth = await t.send(`/oauth/authorize?${q}`);
  const site = new URL(auth.headers.get("Location")!);
  const r = new URLSearchParams(site.hash.split("?")[1]).get("r")!;
  const ok = await t.send(
    "/oauth/approve",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await idToken(uid)}`,
      },
      body: JSON.stringify({ r, allow: true }),
    },
    SITE,
  );
  const back = new URL(((await ok.json()) as { redirect: string }).redirect);
  const code = back.searchParams.get("code")!;
  const tok = await t.send("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: CALLBACK,
      client_id,
      code_verifier: verifier,
    }),
  });
  return {
    client_id,
    code,
    back,
    site,
    tokens: (await tok.json()) as Record<string, string>,
  };
}

const rpc = (
  t: ReturnType<typeof setup>,
  access: string,
  method: string,
  params: unknown = {},
  id = 1,
) =>
  t.send("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${access}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });

async function tool(
  t: ReturnType<typeof setup>,
  access: string,
  name: string,
  args: unknown = {},
) {
  const r = (await (
    await rpc(t, access, "tools/call", { name, arguments: args })
  ).json()) as {
    result: { content: Array<{ text: string }>; isError?: boolean };
  };
  return {
    error: r.result.isError,
    data: JSON.parse(
      r.result.content[0].text.startsWith("{")
        ? r.result.content[0].text
        : "{}",
    ),
    text: r.result.content[0].text,
  };
}

describe("Umbra MCP server and its sign-in", () => {
  it("tells Claude where to sign in", async () => {
    const t = setup();
    const r = await t.send("/mcp", { method: "POST", body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="${API}/.well-known/oauth-protected-resource"`,
    );
    const meta = (await (
      await t.send("/.well-known/oauth-protected-resource")
    ).json()) as Record<string, unknown>;
    expect(meta).toMatchObject({
      resource: `${API}/mcp`,
      authorization_servers: [API],
    });
    const as = (await (
      await t.send("/.well-known/oauth-authorization-server")
    ).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: API,
      registration_endpoint: `${API}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
  });

  it("registers only Claude's callbacks and needs PKCE", async () => {
    const t = setup();
    const bad = await t.send("/oauth/register", {
      method: "POST",
      body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
    });
    expect(bad.status).toBe(400);
    const reg = await t.send("/oauth/register", {
      method: "POST",
      body: JSON.stringify({ redirect_uris: ["http://localhost/callback"] }),
    });
    const { client_id } = (await reg.json()) as { client_id: string };
    // Claude Code comes back on any port.
    const noPkce = await t.send(
      `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: "http://localhost:3118/callback", state: "s" })}`,
    );
    expect(
      new URL(noPkce.headers.get("Location")!).searchParams.get("error"),
    ).toBe("invalid_request");
    const other = await t.send(
      `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: CALLBACK })}`,
    );
    expect(other.status).toBe(400);
  });

  it("signs in through the site, gives one-time codes and rotating tokens", async () => {
    const t = setup();
    const c = await connect(t);
    expect(c.site.origin + c.site.pathname).toBe(`${SITE}/umbra/`);
    expect(c.site.hash).toMatch(/^#\/connect\?r=/);
    expect(c.back.searchParams.get("state")).toBe("st-1");
    expect(c.back.searchParams.get("iss")).toBe(API);
    expect(c.tokens.token_type).toBe("Bearer");
    const connection = [...t.store.docs.keys()].find((k) =>
      k.startsWith("users/user-1/connections/"),
    )!;
    expect(t.store.plain(connection)).toMatchObject({
      client: "Claude",
      host: "claude.ai",
      code: "",
    });

    // The consent screen says who asks.
    const again = await t.send("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: c.code,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
      }),
    });
    expect(((await again.json()) as { error: string }).error).toBe(
      "invalid_grant",
    );

    const refresh = async (token: string) =>
      (await (
        await t.send("/oauth/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: token,
          }),
        })
      ).json()) as Record<string, string>;
    const next = await refresh(c.tokens.refresh_token);
    expect(next.access_token).toBeTruthy();
    expect((await refresh(c.tokens.refresh_token)).error).toBe("invalid_grant");
    expect((await refresh(next.refresh_token)).access_token).toBeTruthy();
  });

  it("a wrong code verifier or a declined consent gives nothing", async () => {
    const t = setup();
    const reg = await t.send("/oauth/register", {
      method: "POST",
      body: JSON.stringify({ redirect_uris: [CALLBACK] }),
    });
    const { client_id } = (await reg.json()) as { client_id: string };
    const q = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: CALLBACK,
      code_challenge: await challenge(),
      code_challenge_method: "S256",
    });
    const site = new URL(
      (await t.send(`/oauth/authorize?${q}`)).headers.get("Location")!,
    );
    const r = new URLSearchParams(site.hash.split("?")[1]).get("r")!;
    const info = (await (
      await t.send(`/oauth/request?r=${encodeURIComponent(r)}`, {}, SITE)
    ).json()) as Record<string, unknown>;
    expect(info).toMatchObject({ client: "Claude", host: "claude.ai" });
    const no = await t.send(
      "/oauth/approve",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await idToken("u2")}` },
        body: JSON.stringify({ r, allow: false }),
      },
      SITE,
    );
    expect(
      new URL(
        ((await no.json()) as { redirect: string }).redirect,
      ).searchParams.get("error"),
    ).toBe("access_denied");
    expect(
      [...t.store.docs.keys()].some((k) => k.includes("/connections/")),
    ).toBe(false);
    // Without a sign-in the site cannot approve.
    const anon = await t.send(
      "/oauth/approve",
      { method: "POST", body: JSON.stringify({ r, allow: true }) },
      SITE,
    );
    expect(anon.status).toBe(401);
  });

  it("works with the collection: search, add, rate, read, remove", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    const access = tokens.access_token;
    const init = (await (
      await rpc(t, access, "initialize", { protocolVersion: "2025-06-18" })
    ).json()) as any;
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("umbra");
    const list = (await (await rpc(t, access, "tools/list")).json()) as any;
    const names = list.result.tools.map((x: { name: string }) => x.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "search_catalog",
        "add_to_library",
        "update_entry",
        "open_title",
        "get_taste_summary",
      ]),
    );
    expect(
      list.result.tools.find((x: any) => x.name === "remove_from_library")
        .annotations.destructiveHint,
    ).toBe(true);
    const note = await t.send("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    });
    expect(note.status).toBe(202);

    const found = await tool(t, access, "search_catalog", {
      query: "Interstellar",
    });
    expect(found.data.results).toHaveLength(1);
    expect(found.data.results[0]).toMatchObject({
      type: "movie",
      id: 157336,
      in_collection: null,
    });

    const added = await tool(t, access, "add_to_library", {
      type: "movie",
      id: 157336,
    });
    expect(added.data.saved).toMatchObject({
      title: "Інтерстеллар",
      status: "watchlist",
      year: "2014",
    });
    const doc = t.store.plain("users/user-1/library/movie-157336")!;
    expect(doc).toMatchObject({
      id: "157336",
      type: "movie",
      poster: "https://image.tmdb.org/t/p/w185/p157336.jpg",
      status: "watchlist",
      note: "",
    });
    expect(doc.updatedAt).toBe(new Date(NOW).toISOString());

    const rated = await tool(t, access, "update_entry", {
      type: "movie",
      id: 157336,
      rating: 9,
      note: "Шедевр",
    });
    expect(rated.data.saved).toMatchObject({
      status: "watched",
      rating: 9,
      note: "Шедевр",
    });
    expect(
      (
        await tool(t, access, "update_entry", {
          type: "movie",
          id: 1,
          rating: 5,
        })
      ).error,
    ).toBe(true);
    expect(
      (
        await tool(t, access, "update_entry", {
          type: "movie",
          id: 157336,
          rating: 11,
        })
      ).error,
    ).toBe(true);

    const lib = await tool(t, access, "get_library", { status: "watched" });
    expect(lib.data.total).toBe(1);
    const taste = await tool(t, access, "get_taste_summary");
    expect(taste.data).toMatchObject({ total: 1, average_rating: 9 });
    expect(taste.data.best[0].title).toBe("Інтерстеллар");

    const card = await tool(t, access, "get_title", {
      type: "movie",
      id: 157336,
    });
    expect(card.data).toMatchObject({
      directors: ["Christopher Nolan"],
      streaming: { subscription: ["Netflix"] },
      in_collection: { rating: 9 },
      umbra_link: `${SITE}/umbra/#/title/movie/157336`,
    });

    const removed = await tool(t, access, "remove_from_library", {
      type: "movie",
      id: 157336,
    });
    expect(removed.data.removed).toBe(true);
    expect(t.store.docs.has("users/user-1/library/movie-157336")).toBe(false);
  });

  it("opens a title on the TV in Umbra, or gives a link for the phone", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    const phone = await tool(t, tokens.access_token, "open_title", {
      type: "tv",
      id: 1396,
      where: "phone",
    });
    expect(phone.data.link).toBe(`${SITE}/umbra/#/title/tv/1396`);
    const none = await tool(t, tokens.access_token, "open_title", {
      type: "tv",
      id: 1396,
      where: "tv",
    });
    expect(none.data.opened).toBe(false);
    t.accounts.set("user-1", [
      {
        id: "tv1",
        token: "token-of-tv1-0123456789",
        device: "BRAVIA",
        lampa: false,
        background: true,
        updatedAt: NOW,
      },
    ]);
    const tv = await tool(t, tokens.access_token, "open_title", {
      type: "tv",
      id: 1396,
      where: "tv",
    });
    expect(tv.data).toMatchObject({ opened: true, tvs: 1 });
    expect(t.pushes[0].message.data).toEqual({
      action: "umbra",
      route: "/title/tv/1396",
    });
  });

  it("tells what is new: episodes of followed series and watchlist releases", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    const a = tokens.access_token;
    await tool(t, a, "update_entry", { type: "tv", id: 1396 }).catch(
      () => null,
    );
    await tool(t, a, "add_to_library", {
      type: "tv",
      id: 1396,
      status: "watching",
    });
    await tool(t, a, "update_entry", {
      type: "tv",
      id: 1396,
      season: 2,
      episode: 4,
    });
    await tool(t, a, "add_to_library", { type: "movie", id: 777 });
    await tool(t, a, "add_to_library", { type: "movie", id: 157336 });
    const news = await tool(t, a, "get_updates", { days: 7 });
    expect(news.data.new_episodes).toEqual([
      expect.objectContaining({
        id: 1396,
        episode: "S2E5",
        aired: true,
        already_watched: false,
        your_progress: "S2E4",
      }),
    ]);
    expect(news.data.watchlist_releases).toEqual([
      expect.objectContaining({ id: 777, date: "2026-12-25", released: false }),
    ]);
  });

  it("sends a selection into Umbra and opens it on the TV", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    t.accounts.set("user-1", [
      {
        id: "tv1",
        token: "token-of-tv1-0123456789",
        device: "BRAVIA",
        lampa: false,
        background: true,
        updatedAt: NOW,
      },
    ]);
    const sent = await tool(t, tokens.access_token, "send_picks", {
      title: "Космос на вечір",
      note: "Те, про що говорили",
      items: [
        { type: "movie", id: 157336, reason: "Нолан, як ти любиш" },
        { type: "tv", id: 1396, reason: "Напруга до останньої серії" },
        { type: "movie", id: 157336 },
        { type: "movie", id: 424242 },
      ],
      where: "tv",
    });
    expect(sent.data).toMatchObject({
      sent: true,
      titles: 2,
      tv: { opened: true },
    });
    expect(sent.data.link).toBe(`${SITE}/umbra/#/picks/${sent.data.id}`);
    expect(t.pushes[0].message.data).toEqual({
      action: "umbra",
      route: `/picks/${sent.data.id}`,
    });
    const doc = t.store.docs.get(`users/user-1/picks/${sent.data.id}`)!;
    expect(Object.values(doc.fields.title as object)[0]).toBe(
      "Космос на вечір",
    );
    const items = (doc.fields.items as any).arrayValue.values;
    expect(items).toHaveLength(2);
    expect(items[0].mapValue.fields.reason.stringValue).toBe(
      "Нолан, як ти любиш",
    );
    expect(items[0].mapValue.fields.poster.stringValue).toBe(
      "https://image.tmdb.org/t/p/w342/p157336.jpg",
    );
  });

  it("learns what the rated titles are about and keeps selections apart from statuses", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    const a = tokens.access_token;
    await tool(t, a, "add_to_library", {
      type: "movie",
      id: 157336,
      rating: 9,
    });
    expect(t.store.plain("users/user-1/assistant/taste")).not.toBeNull();
    const taste = await tool(t, a, "get_taste_summary");
    expect(taste.data.content_profile).toMatchObject({
      analyzed_titles: 1,
      engaged_titles: 1,
      your_average: 9,
    });
    const lib = await tool(t, a, "get_library");
    expect(lib.data.items[0]).toMatchObject({
      genres: ["фантастика"],
      themes: ["space", "time travel"],
      directors: ["Christopher Nolan"],
    });

    const sent = await tool(t, a, "send_picks", {
      title: "Вечір",
      items: [{ type: "movie", id: 157336, reason: "Нолан" }],
    });
    const id = sent.data.id;
    // The selection is its own category: the entry keeps its status.
    expect(t.store.plain("users/user-1/library/movie-157336")).toMatchObject({
      status: "watched",
    });
    const updated = await tool(t, a, "update_picks", {
      id,
      title: "Вечір удвох",
      add: [{ type: "tv", id: 1396, reason: "Серіал на вихідні" }],
      remove: [{ type: "movie", id: 157336 }],
    });
    expect(updated.data).toMatchObject({ saved: true, titles: 1 });
    const list = await tool(t, a, "list_picks");
    expect(list.data.picks[0]).toMatchObject({
      id,
      title: "Вечір удвох",
      titles: [{ type: "tv", id: 1396, reason: "Серіал на вихідні" }],
    });
    const phone = await tool(t, a, "open_picks", { id, where: "phone" });
    expect(phone.data.link).toBe(`${SITE}/umbra/#/picks/${id}`);
    t.accounts.set("user-1", [
      {
        id: "tv1",
        token: "token-of-tv1-0123456789",
        device: "BRAVIA",
        lampa: false,
        background: true,
        updatedAt: NOW,
      },
    ]);
    const tv = await tool(t, a, "open_picks", { id, where: "tv" });
    expect(tv.data.opened).toBe(true);
    expect(t.pushes.at(-1).message.data).toEqual({
      action: "umbra",
      route: `/picks/${id}`,
    });
    expect((await tool(t, a, "delete_picks", { id })).data.deleted).toBe(true);
  });

  it("reads the taste of a big collection within the Worker's limit of outside calls", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    for (let i = 0; i < 200; i++)
      t.store.docs.set(`users/user-1/library/movie-${5000 + i}`, {
        fields: {
          id: { integerValue: String(5000 + i) },
          type: { stringValue: "movie" },
          title: { stringValue: `Фільм ${5000 + i}` },
          year: { stringValue: "2019" },
          status: { stringValue: "watched" },
          rating:
            i % 3 ? { integerValue: String(5 + (i % 6)) } : { nullValue: null },
          note: { stringValue: "" },
          updatedAt: { timestampValue: new Date(NOW - i * 1000).toISOString() },
        },
        updateTime: "t0",
      });
    let analyzed = 0;
    for (let round = 0; round < 3; round++) {
      t.counter.fetches = 0;
      const r = await tool(t, tokens.access_token, "get_taste_summary");
      expect(r.error).toBeFalsy();
      expect(t.counter.fetches).toBeLessThan(40);
      expect(r.data.content_profile.analyzed_titles).toBeGreaterThan(analyzed);
      analyzed = r.data.content_profile.analyzed_titles;
    }
    expect(analyzed).toBe(24);
    t.counter.fetches = 0;
    expect(
      (await tool(t, tokens.access_token, "get_updates")).error,
    ).toBeFalsy();
    expect(t.counter.fetches).toBeLessThan(40);
  });

  it("stops working once the person disconnects it in Umbra", async () => {
    const t = setup();
    const { tokens } = await connect(t);
    expect((await rpc(t, tokens.access_token, "ping")).status).toBe(200);
    for (const k of [...t.store.docs.keys()])
      if (k.includes("/connections/")) t.store.docs.delete(k);
    resetAccessCache();
    const r = await rpc(t, tokens.access_token, "ping");
    expect(r.status).toBe(401);
    expect(r.headers.get("WWW-Authenticate")).toContain(
      'error="invalid_token"',
    );
  });
});

describe("the calendar the phone subscribes to", () => {
  const doc = (fields: Record<string, unknown>) => ({
    fields: Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [
        k,
        typeof v === "number"
          ? { integerValue: String(v) }
          : { stringValue: String(v) },
      ]),
    ),
    updateTime: "t0",
  });
  const link = async (t: ReturnType<typeof setup>, query = "") =>
    (
      (await (
        await t.send(
          `/calendar/link?region=UA${query}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${await idToken("user-1")}` },
          },
          SITE,
        )
      ).json()) as { url: string }
    ).url;

  it("gives premieres by a secret address, which can be replaced", async () => {
    const t = setup();
    t.store.docs.set(
      "users/user-1/library/movie-777",
      doc({ id: 777, type: "movie", title: "Прем'єра", status: "watchlist" }),
    );
    t.store.docs.set(
      "users/user-1/library/tv-1396",
      doc({ id: 1396, type: "tv", title: "Шоу", status: "watching" }),
    );
    expect(
      (await t.send("/calendar/link", { method: "POST" }, SITE)).status,
    ).toBe(401);
    const url = await link(t);
    expect(url).toMatch(/\/calendar\/user-1\/[a-f0-9]{32}\.ics\?region=UA$/);
    expect(await link(t)).toBe(url);
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    const file = await t.send(path);
    expect(file.headers.get("Content-Type")).toContain("text/calendar");
    const text = (await file.text()).replace(/\r\n /g, "");
    expect(text).toContain("SUMMARY:Прем'єра: прем'єра в кіно");
    expect(text).toContain("SUMMARY:Шоу: сезон 2\\, серія 5");
    expect(text).toContain("#/title/tv/1396");

    const next = await link(t, "&fresh=1");
    expect(next).not.toBe(url);
    expect((await t.send(path)).status).toBe(404);
    expect((await t.send(next.replace(/^https?:\/\/[^/]+/, ""))).status).toBe(
      200,
    );
  });

  it("stays within the Worker's limit and asks about the rest next time", async () => {
    const t = setup();
    for (let i = 0; i < 90; i++)
      t.store.docs.set(
        `users/user-1/library/movie-${5000 + i}`,
        doc({
          id: 5000 + i,
          type: "movie",
          title: `Ф${i}`,
          status: "watchlist",
        }),
      );
    const path = (await link(t)).replace(/^https?:\/\/[^/]+/, "");
    const seen: number[] = [];
    for (let visit = 0; visit < 4; visit++) {
      const before = t.counter.fetches;
      expect((await t.send(path)).status).toBe(200);
      seen.push(t.counter.fetches - before);
    }
    expect(Math.max(...seen)).toBeLessThanOrEqual(48);
    // Everything is known by then: only the account itself is read.
    expect(seen[3]).toBeLessThan(5);
  });
});
