import { generateKeyPairSync } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { handle } from "../../worker/src/index";
import { matches, parseRelease, summarize } from "../../worker/src/torrents";
import type { CacheLike, Deps, Env } from "../../worker/src/env";

const SITE = "https://kovalenkoserhii2107-maker.github.io";
const PROJECT = "umbra-18ba8";
const NOW = Date.UTC(2026, 11, 11, 12);
const env: Env = {
  ALLOWED_ORIGINS: SITE,
  FIREBASE_PROJECT_ID: PROJECT,
  JACKETT_URL: "https://parser.example/",
  TORRENT_USERS: "me@example.com",
};

const b64url = (bytes: Uint8Array | string) =>
  btoa(
    typeof bytes === "string"
      ? bytes
      : String.fromCharCode(...new Uint8Array(bytes)),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

let keys: CryptoKeyPair;
let publicJwk: JsonWebKey;
beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  publicJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
});

async function token(email = "me@example.com") {
  const head = b64url(
    JSON.stringify({ alg: "RS256", kid: "key-1", typ: "JWT" }),
  );
  const body = b64url(
    JSON.stringify({
      aud: PROJECT,
      iss: `https://securetoken.google.com/${PROJECT}`,
      sub: "user-1",
      iat: NOW / 1000 - 60,
      exp: NOW / 1000 + 3000,
      email,
      email_verified: true,
    }),
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keys.privateKey,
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

const RESULTS = {
  Results: [
    {
      Title:
        "Дюна: Часть вторая / Dune: Part Two (2024) UHD BDRemux 2160p | 4K | HDR | Dolby Vision | D, P, A | Atmos, TrueHD 7.1",
      Tracker: "RuTracker",
      Size: 80 * 1024 ** 3,
      Seeders: 120,
      Peers: 40,
      PublishDate: "2024-05-20T10:00:00",
      MagnetUri: "magnet:?xt=urn:btih:SECRET",
      Link: "https://tracker.example/dl/1",
    },
    {
      Title:
        "Дюна: Часть вторая / Dune: Part Two (2024) WEB-DL 1080p | Дубляж | LostFilm",
      Tracker: "Kinozal",
      Size: 12 * 1024 ** 3,
      Seeders: 300,
      Peers: 12,
    },
    {
      Title: "Дюна / Dune (1984) BDRip 720p | MVO",
      Tracker: "NNM-Club",
      Size: 2 * 1024 ** 3,
      Seeders: 5,
    },
  ],
};

function setup(
  extra: Partial<Env> = {},
  /** The account as Firebase keeps it, for a token without an address. */
  account?: { email?: string; emailVerified?: boolean },
) {
  const calls: string[] = [];
  const pending: Promise<unknown>[] = [];
  const deps: Deps = {
    env: { ...env, ...extra },
    cache: memoryCache(),
    now: () => NOW,
    waitUntil: (task) => pending.push(task),
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("securetoken@system.gserviceaccount.com"))
        return Response.json({
          keys: [{ ...publicJwk, kid: "key-1", alg: "RS256", use: "sig" }],
        });
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "google" });
      if (url.endsWith("/accounts:lookup"))
        return account
          ? Response.json({ users: [account] })
          : new Response("{}", { status: 403 });
      calls.push(url);
      return Response.json(RESULTS);
    }) as typeof fetch,
  };
  const send = async (path: string, auth?: string) => {
    const headers = new Headers({ Origin: SITE });
    if (auth) headers.set("Authorization", `Bearer ${auth}`);
    const r = await handle(
      new Request(`https://umbra-api.example.workers.dev${path}`, { headers }),
      deps,
    );
    await Promise.all(pending);
    return r;
  };
  return { calls, send };
}

const DUNE =
  "/torrents/movie/693134?title=%D0%94%D1%8E%D0%BD%D0%B0%3A%20%D0%A7%D0%B0%D1%81%D1%82%D0%B8%D0%BD%D0%B0%20%D0%B4%D1%80%D1%83%D0%B3%D0%B0&original=Dune%3A%20Part%20Two&year=2024";

describe("releases on the trackers", () => {
  it("reads quality, HDR, source, voices and sound from a release name", () => {
    const r = parseRelease(RESULTS.Results[0]);
    expect(r).toMatchObject({
      quality: 2160,
      hdr: "dv",
      source: "remux",
      tracker: "RuTracker",
      seeders: 120,
      date: "2024-05-20",
    });
    expect(r.audio).toEqual(["Atmos", "TrueHD", "5.1+"]);
    const web = parseRelease(RESULTS.Results[1]);
    expect(web).toMatchObject({ quality: 1080, source: "web-dl", hdr: null });
    expect(web.voices).toEqual(["Дубляж", "LostFilm"]);
    expect(parseRelease({ Title: "Film 2026 TS Звук с TS" }).source).toBe(
      "cam",
    );
    // Jacred's own fields count too.
    expect(
      parseRelease({
        title: "X",
        info: { quality: 1080, voices: ["HDRezka"], videotype: "hdr" },
      }),
    ).toMatchObject({ quality: 1080, hdr: "hdr", voices: ["HDRezka"] });
  });

  it("leaves out namesakes of another year", () => {
    const want = {
      title: "Дюна",
      original: "Dune: Part Two",
      year: 2024,
      tv: false,
    };
    expect(matches(parseRelease(RESULTS.Results[0]), want)).toBe(true);
    expect(
      matches(parseRelease(RESULTS.Results[2]), { ...want, original: "Dune" }),
    ).toBe(false);
    expect(
      matches(parseRelease({ Title: "Совсем другое кино (2024) 1080p" }), want),
    ).toBe(false);
  });

  it("sums up the best quality, HDR, voices and seeders", () => {
    const s = summarize(RESULTS.Results.slice(0, 2).map(parseRelease));
    expect(s).toMatchObject({
      count: 2,
      best: 2160,
      hdr: true,
      dv: true,
      camOnly: false,
      maxSeeders: 300,
    });
    expect(s.voices[0]).toBe("Дубляж");
  });

  it("answers only the listed account, without links, kept six hours", async () => {
    const { send, calls } = setup();
    expect((await send(DUNE)).status).toBe(401);
    expect((await send(DUNE, await token("other@example.com"))).status).toBe(
      403,
    );
    expect(calls).toHaveLength(0);

    const r = await send(DUNE, await token());
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain("magnet");
    expect(text).not.toContain("tracker.example");
    const data = JSON.parse(text) as { count: number; best: number };
    expect(data.count).toBe(2);
    expect(data.best).toBe(2160);
    const url = new URL(calls[0]);
    expect(url.origin + url.pathname).toBe(
      "https://parser.example/api/v2.0/indexers/all/results",
    );
    expect(url.searchParams.get("Query")).toBe("Dune: Part Two 2024");
    expect(url.searchParams.get("apikey")).toBe("null");
    expect(url.searchParams.get("is_serial")).toBe("1");
    await send(DUNE, await token());
    expect(calls).toHaveLength(1);
  });

  it("gives the public parser's address to the allowed account only, never an own one", async () => {
    const env = {
      JACKETT_URL: "",
      TORRENT_PARSER_URL: "https://public.example/",
    };
    const ok = await setup(env).send("/torrents/parser", await token());
    expect(await ok.json()).toEqual({ url: "https://public.example" });
    const own = await setup().send("/torrents/parser", await token());
    expect(await own.json()).toEqual({ url: "" });
    const stranger = setup({ ...env, TORRENT_USERS: "other@example.com" });
    expect(
      (await stranger.send("/torrents/parser", await token())).status,
    ).toBe(403);
  });

  it("knows the account of a TV whose sign-in carries no address", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const FIREBASE_SERVICE_ACCOUNT = JSON.stringify({
      client_email: "sa@demo.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    });
    const as = async (account?: { email?: string; emailVerified?: boolean }) =>
      (
        await setup({ FIREBASE_SERVICE_ACCOUNT }, account).send(
          DUNE,
          await token(""),
        )
      ).status;
    expect(await as({ email: "Me@example.com", emailVerified: true })).toBe(
      200,
    );
    expect(await as({ email: "me@example.com", emailVerified: false })).toBe(
      403,
    );
    expect(await as({ email: "other@example.com", emailVerified: true })).toBe(
      403,
    );
    expect(await as()).toBe(403);
  });

  it("is off without an address or a list of accounts, and stops at the cap", async () => {
    const none = setup({ JACKETT_URL: "" });
    expect((await none.send(DUNE, await token())).status).toBe(503);
    // The public parser stands in for a missing address of one's own.
    const shared = setup({
      JACKETT_URL: "",
      TORRENT_PARSER_URL: "https://public.example",
    });
    expect((await shared.send(DUNE, await token())).status).toBe(200);
    const health = (await (
      await setup({ TORRENT_USERS: "" }).send("/health")
    ).json()) as {
      services: Record<string, boolean>;
    };
    expect(health.services.torrents).toBe(false);
    const nobody = setup({ TORRENT_USERS: "" });
    expect((await nobody.send(DUNE, await token())).status).toBe(403);

    const capped = setup({ TORRENTS_DAILY_LIMIT: "1" });
    expect((await capped.send(DUNE, await token())).status).toBe(200);
    const other = await capped.send(DUNE.replace("693134", "1"), await token());
    expect(other.status).toBe(429);
  });
});
