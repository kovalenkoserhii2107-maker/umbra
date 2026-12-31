import { aiAllowed, aiTonight, checkAiLimits, parseAiRequest } from "./ai";
import type { CacheLike, Deps, Env } from "./env";
import { emailOf, verifyIdToken } from "./firebaseAuth";
import {
  ApiError,
  allowedOrigin,
  cached,
  corsHeaders,
  errorResponse,
  json,
  sha256,
} from "./http";
import { IGDB_ENDPOINTS, igdbQuery } from "./igdb";
import { gamePassList } from "./gamepass";
import { country, currentDeals, gamePrices } from "./itad";
import { openCritic } from "./opencritic";
import { batchScores, listItems, titleScores, topLists } from "./mdblist";
import { CALENDAR_PATH, calendarFile, calendarLink } from "./calendar";
import { mcp } from "./mcp";
import {
  approve,
  authorizationServer,
  authorize,
  describeRequest,
  protectedResource,
  register,
  token,
} from "./mcpAuth";
import { parserUrl, publicParser, torrentsFor } from "./torrents";
import { INVITE_UID, inviteResponse, shareResponse } from "./share";
import { verifySteamLogin } from "./steam";
import { steamApp } from "./steamStore";
import {
  STEAM_ID,
  steamAchievements,
  steamLibrary,
  steamProfile,
} from "./steamUser";
import { topGames } from "./twitch";
import { durableUsage } from "./usage";
import {
  durableDevices,
  listDevices,
  openOnTv,
  registerDevice,
  unregisterDevice,
} from "./tvRemote";
import { memoryStore, sharedCache } from "./cacheStore";
import { customToken, parseServiceAccount } from "./customToken";
import {
  answerCode,
  createCode,
  describeCode,
  durableStore,
  takeToken,
} from "./tvLogin";

export { TvPairing } from "./tvLogin";
export { TvRemote } from "./tvRemote";
export { UsageCounter } from "./usage";
export { SharedCache } from "./cacheStore";

function origins(env: Env) {
  return (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/** Which services have their keys; never the keys themselves. */
function health(env: Env) {
  const twitch = Boolean(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET);
  return {
    ok: true,
    services: {
      igdb: twitch,
      twitch,
      itad: Boolean(env.ITAD_API_KEY),
      opencritic: Boolean(env.OPENCRITIC_API_KEY),
      steam: Boolean(env.STEAM_API_KEY),
      ai: Boolean(env.ANTHROPIC_API_KEY),
      mdblist: Boolean(env.MDBLIST_API_KEY),
      mcp: Boolean(env.FIREBASE_SERVICE_ACCOUNT && env.TMDB_KEY),
      torrents: Boolean(parserUrl(env) && env.TORRENT_USERS),
    },
  };
}

function signedIn(request: Request, deps: Deps) {
  return verifyIdToken(
    deps,
    request.headers.get("Authorization"),
    deps.env.FIREBASE_PROJECT_ID || "umbra-18ba8",
  );
}

function tvSignInReady(deps: Deps) {
  const { env } = deps;
  if (!deps.pairing) return false;
  if (env.AUTH_EMULATOR === "true") return true;
  try {
    parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT);
    return true;
  } catch {
    return false;
  }
}

/** The TV's sign-in for `uid`: a custom token signed with the service account. */
async function mintToken(deps: Deps, uid: string) {
  const claims = { tv: true };
  if (deps.env.AUTH_EMULATOR === "true" && !deps.env.FIREBASE_SERVICE_ACCOUNT) {
    // The local Auth emulator takes unsigned custom tokens.
    const part = (v: unknown) =>
      btoa(JSON.stringify(v))
        .replace(/=+$/, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
    const iat = Math.floor(deps.now() / 1000);
    return `${part({ alg: "none", typ: "JWT" })}.${part({ aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit", iat, exp: iat + 3600, uid, claims })}.`;
  }
  const account = parseServiceAccount(deps.env.FIREBASE_SERVICE_ACCOUNT);
  return customToken(account, uid, deps.now(), claims);
}

/**
 * The MCP server and its OAuth sign-in (mcp.ts, mcpAuth.ts): called by AI
 * assistants' servers, with no Origin; open to any caller, as OAuth needs.
 */
async function assistantRoute(
  request: Request,
  deps: Deps,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const open = { "Access-Control-Allow-Origin": "*" };
  const get = request.method === "GET" || request.method === "HEAD";
  let response: Response | null = null;
  try {
    if (get && /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path))
      response = json(protectedResource(url.origin));
    else if (
      get &&
      /^\/\.well-known\/(oauth-authorization-server|openid-configuration)$/.test(
        path,
      )
    )
      response = json(authorizationServer(url.origin));
    else if (path === "/oauth/register" && request.method === "POST")
      response = await register(deps, request);
    else if (path === "/oauth/authorize" && get)
      response = await authorize(deps, url);
    else if (path === "/oauth/token" && request.method === "POST")
      response = await token(deps, request);
    else if (path === "/mcp") response = await mcp(deps, request, url.origin);
    else if (
      request.method === "OPTIONS" &&
      (path === "/mcp" ||
        path.startsWith("/oauth/") ||
        path.startsWith("/.well-known/"))
    )
      return new Response(null, {
        status: 204,
        headers: {
          ...open,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers":
            "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id",
        },
      });
  } catch (error) {
    response = errorResponse(error);
  }
  if (!response) return null;
  // A redirect is immutable in Workers; everything else gets the open CORS header.
  if (response.status >= 300 && response.status < 400) return response;
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(open)) out.headers.set(k, v);
  out.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  return out;
}

/** A JSON body as it is, cached by browsers for `maxAge` seconds. */
function jsonText(body: string, maxAge: number) {
  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${maxAge}`,
    },
  });
}

async function route(
  request: Request,
  deps: Deps,
  url: URL,
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (request.method === "GET" && path === "/health")
    return json(health(deps.env));

  // MDBList: ratings of a title, of many titles, and public lists.
  const mdbTitle = path.match(/^\/mdblist\/title\/(movie|tv)\/(\d{1,10})$/);
  if (mdbTitle && request.method === "GET")
    return jsonText(
      await titleScores(
        deps,
        mdbTitle[1] as "movie" | "tv",
        Number(mdbTitle[2]),
      ),
      3600,
    );
  if (path === "/mdblist/scores" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as {
      type?: string;
      ids?: unknown;
    } | null;
    const type = body?.type === "tv" ? "tv" : "movie";
    const ids = Array.isArray(body?.ids) ? body.ids.map(Number) : [];
    if (!ids.length) throw new ApiError(400, "bad_ids", "ids are required");
    return json(await batchScores(deps, type, ids));
  }
  // The calendar's address for the phone to subscribe to (calendar.ts).
  if (path === "/calendar/link" && request.method === "POST") {
    const user = await signedIn(request, deps);
    return json(
      await calendarLink(
        deps,
        user.uid,
        url.origin,
        url.searchParams.get("region"),
        url.searchParams.get("fresh") === "1",
      ),
    );
  }
  // Connecting an AI assistant: the consent screen on the Umbra site.
  if (path === "/oauth/request" && request.method === "GET")
    return json(await describeRequest(deps, url.searchParams.get("r")));
  if (path === "/oauth/approve" && request.method === "POST") {
    const user = await signedIn(request, deps);
    return json(
      await approve(deps, user.uid, await request.json().catch(() => null)),
    );
  }
  // Releases on the trackers: only for the accounts listed in TORRENT_USERS.
  const torrents = path.match(/^\/torrents\/(movie|tv)\/(\d{1,10})$/);
  if (request.method === "GET" && (torrents || path === "/torrents/parser")) {
    const user = await signedIn(request, deps);
    const allowed = (deps.env.TORRENT_USERS || "")
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    const email = allowed.length ? await emailOf(deps, user) : null;
    if (!email || !allowed.includes(email))
      throw new ApiError(403, "torrents_private", "Not for this account");
    if (!torrents) return json({ url: publicParser(deps.env) });
    const year = Number(url.searchParams.get("year")) || null;
    return new Response(
      await torrentsFor(deps, {
        type: torrents[1] as "movie" | "tv",
        id: Number(torrents[2]),
        title: (url.searchParams.get("title") || "").slice(0, 200),
        original: (url.searchParams.get("original") || "").slice(0, 200),
        year: year && year > 1880 && year < 2100 ? year : null,
      }),
      {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, max-age=1800",
        },
      },
    );
  }
  if (path === "/mdblist/lists/top" && request.method === "GET")
    return jsonText(await topLists(deps), 3600);
  const mdbList = path.match(/^\/mdblist\/list\/(\d{1,10})$/);
  if (mdbList && request.method === "GET") {
    const page = Math.min(
      50,
      Math.max(1, Number(url.searchParams.get("page")) || 1),
    );
    return jsonText(await listItems(deps, Number(mdbList[1]), page), 1800);
  }

  const igdb = path.match(/^\/igdb\/([a-z_]+)$/);
  if (igdb && request.method === "POST") {
    const endpoint = igdb[1];
    const query = await request.text();
    const key = `igdb/${endpoint}/${await sha256(query)}`;
    const ttl = IGDB_ENDPOINTS[endpoint] ?? 3600;
    const { body, hit } = await cached(deps, key, ttl, () =>
      igdbQuery(deps, endpoint, query),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${Math.min(ttl, 3600)}`,
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  if (path === "/twitch/top-games" && request.method === "GET") {
    const first = Math.min(
      100,
      Math.max(1, Number(url.searchParams.get("first")) || 20),
    );
    const { body, hit } = await cached(deps, `twitch/top/${first}`, 600, () =>
      topGames(deps, first),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  const pass = path.match(/^\/gamepass\/([a-z]+)$/);
  if (pass && request.method === "GET") {
    const { body, hit } = await cached(
      deps,
      `gamepass/${pass[1]}`,
      21600,
      async () => JSON.stringify(await gamePassList(deps, pass[1])),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  if (path === "/prices" && request.method === "GET") {
    const appId = Number(url.searchParams.get("steam")) || null;
    const title = (url.searchParams.get("title") || "").trim().slice(0, 200);
    if (!appId && !title)
      throw new ApiError(400, "bad_game", "Steam app id or title is required");
    const region = country(url.searchParams.get("country"));
    const key = `itad/prices/${region}/${appId ?? (await sha256(title.toLowerCase()))}`;
    // Prices move with sales; three hours keeps under the request limit.
    const { body, hit } = await cached(deps, key, 10800, async () =>
      JSON.stringify(await gamePrices(deps, appId, title, region)),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=1800",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  if (path === "/deals" && request.method === "GET") {
    const region = country(url.searchParams.get("country"));
    const { body, hit } = await cached(
      deps,
      `itad/deals/${region}`,
      10800,
      async () => JSON.stringify(await currentDeals(deps, region)),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=1800",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  if (path === "/opencritic" && request.method === "GET") {
    const name = (url.searchParams.get("name") || "").trim();
    if (!name || name.length > 200)
      throw new ApiError(400, "bad_name", "Game name is required");
    const year = Number(url.searchParams.get("year")) || null;
    // 200 requests a day on the free plan, so answers are kept for 3 days.
    const key = `opencritic/${await sha256(name.toLowerCase())}/${year ?? ""}`;
    const { body, hit } = await cached(deps, key, 259200, async () =>
      JSON.stringify(await openCritic(deps, name, year)),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  const app = path.match(/^\/steam\/app\/(\d{1,10})$/);
  if (app && request.method === "GET") {
    const appId = Number(app[1]);
    const { body, hit } = await cached(
      deps,
      `steam/app/${appId}`,
      21600,
      async () => JSON.stringify(await steamApp(deps, appId)),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=1800",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  const user = path.match(
    /^\/steam\/user\/(\d{17})\/(profile|library|achievements)(?:\/(\d{1,10}))?$/,
  );
  if (user && request.method === "GET" && STEAM_ID.test(user[1])) {
    // Only for people signed in to Umbra: Origin is easy to fake outside a
    // browser, and these calls spend the Steam key.
    await signedIn(request, deps);
    const [, steamId, part, app] = user;
    const load =
      part === "profile"
        ? { ttl: 3600, run: () => steamProfile(deps, steamId) }
        : part === "library"
          ? { ttl: 600, run: () => steamLibrary(deps, steamId) }
          : app
            ? {
                ttl: 1800,
                run: () => steamAchievements(deps, steamId, Number(app)),
              }
            : null;
    if (!load) throw new ApiError(404, "not_found", "No such route");
    const { body, hit } = await cached(
      deps,
      `steam/user/${steamId}/${part}/${app ?? ""}`,
      load.ttl,
      async () => JSON.stringify(await load.run()),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, max-age=300",
        "X-Cache": hit ? "HIT" : "MISS",
      },
    });
  }

  if (path === "/steam/verify" && request.method === "POST") {
    let payload: { params?: Record<string, unknown> };
    try {
      payload = (await request.json()) as typeof payload;
    } catch {
      throw new ApiError(400, "bad_json", "Body must be JSON");
    }
    return json(
      await verifySteamLogin(deps, payload.params || {}, origins(deps.env)),
    );
  }

  // Signing in on a TV with the phone (tvLogin.ts). Without the key that
  // signs the TV's token, no codes are given out: an approval would be lost.
  if (path.startsWith("/tv/") && !tvSignInReady(deps))
    throw new ApiError(503, "tv_not_configured", "TV sign-in is not set up");
  if (path === "/tv/code" && request.method === "POST")
    return json(
      await createCode(
        deps,
        await request.json().catch(() => null),
        request.headers.get("CF-Connecting-IP") || "local",
      ),
    );
  const tvCode = path.match(/^\/tv\/code\/([A-Za-z0-9-]{1,12})$/);
  if (tvCode && request.method === "GET") {
    await signedIn(request, deps);
    return json(await describeCode(deps, tvCode[1]));
  }
  if (path === "/tv/confirm" && request.method === "POST") {
    const user = await signedIn(request, deps);
    return json(
      await answerCode(deps, await request.json().catch(() => null), user.uid),
    );
  }
  if (path === "/tv/token" && request.method === "POST")
    return json(
      await takeToken(deps, await request.json().catch(() => null), (uid) =>
        mintToken(deps, uid),
      ),
    );

  // Commands from the phone to the account's TVs (tvRemote.ts).
  if (path === "/tv/device" && request.method === "POST") {
    const user = await signedIn(request, deps);
    return json(
      await registerDevice(
        deps,
        user.uid,
        await request.json().catch(() => null),
      ),
    );
  }
  if (path === "/tv/device/remove" && request.method === "POST") {
    const user = await signedIn(request, deps);
    return json(
      await unregisterDevice(
        deps,
        user.uid,
        await request.json().catch(() => null),
      ),
    );
  }
  if (path === "/tv/devices" && request.method === "GET") {
    const user = await signedIn(request, deps);
    return json(await listDevices(deps, user.uid));
  }
  if (path === "/tv/open" && request.method === "POST") {
    const user = await signedIn(request, deps);
    return json(
      await openOnTv(deps, user.uid, await request.json().catch(() => null)),
    );
  }

  if (path === "/ai/tonight" && request.method === "POST") {
    if (!deps.env.ANTHROPIC_API_KEY)
      throw new ApiError(503, "ai_not_configured", "No ANTHROPIC_API_KEY");
    const user = await verifyIdToken(
      deps,
      request.headers.get("Authorization"),
      deps.env.FIREBASE_PROJECT_ID || "umbra-18ba8",
    );
    if (
      !aiAllowed(
        deps.env.AI_USERS,
        deps.env.AI_USERS ? await emailOf(deps, user) : user.email,
      )
    )
      throw new ApiError(403, "ai_not_allowed", "AI is not enabled for you");
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new ApiError(400, "bad_json", "Body must be JSON");
    }
    const body = parseAiRequest(raw);
    await checkAiLimits(deps, user.uid);
    return json(await aiTonight(deps, body), 200, {
      "Cache-Control": "no-store",
    });
  }

  throw new ApiError(404, "not_found", "No such route");
}

/** The whole API: CORS, origin check and routing. Exported for tests. */
export async function handle(request: Request, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const origin = allowedOrigin(request, deps.env.ALLOWED_ORIGINS);
  const cors = corsHeaders(origin);

  if (request.method === "OPTIONS")
    return new Response(null, { status: origin ? 204 : 403, headers: cors });

  // Share links are opened by messengers and people, not by the app.
  const share = url.pathname.match(/^\/s\/(movie|tv|game)\/(\d{1,10})\/?$/);
  if (share && (request.method === "GET" || request.method === "HEAD"))
    return shareResponse(
      deps,
      share[1] as "movie" | "tv" | "game",
      Number(share[2]),
      url.toString(),
    );

  const invite = url.pathname.match(/^\/s\/invite\/([^/]+)\/?$/);
  if (
    invite &&
    INVITE_UID.test(invite[1]) &&
    (request.method === "GET" || request.method === "HEAD")
  )
    return inviteResponse(
      deps,
      invite[1],
      url.searchParams.get("n") || "",
      url.toString(),
      url.searchParams.get("t") || "",
    );

  // The phone's calendar asks by itself, with the key in the address.
  const calendar = url.pathname.match(CALENDAR_PATH);
  if (calendar && (request.method === "GET" || request.method === "HEAD")) {
    try {
      return await calendarFile(
        deps,
        calendar[1],
        calendar[2],
        url.searchParams.get("region"),
      );
    } catch (error) {
      return errorResponse(error);
    }
  }

  // AI assistants (Claude) connect from their own servers, without a site.
  const connector = await assistantRoute(request, deps, url);
  if (connector) return connector;

  // Only the health check answers other sites, so keys cannot be used from elsewhere.
  const isHealth = url.pathname.replace(/\/+$/, "") === "/health";
  if (!origin && !isHealth)
    return json({ error: "origin_not_allowed", message: "Unknown site" }, 403);

  let response: Response;
  try {
    response = await route(request, deps, url);
  } catch (error) {
    response = errorResponse(error);
  }
  for (const [name, value] of Object.entries(cors))
    response.headers.set(name, value);
  return response;
}

/** Kept while the isolate lives, across requests. */
const memory = memoryStore();

type ExecutionContext = { waitUntil(task: Promise<unknown>): void };

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const cache = (
      globalThis as unknown as { caches?: { default?: CacheLike } }
    ).caches?.default;
    return handle(request, {
      env,
      pairing: env.TV_PAIRING ? durableStore(env.TV_PAIRING) : undefined,
      devices: env.TV_REMOTE ? durableDevices(env.TV_REMOTE) : undefined,
      usage: env.USAGE ? durableUsage(env.USAGE) : undefined,
      fetch: (input, init) => fetch(input, init),
      // The Cache API only works on a custom domain (and in local tests).
      cache: env.SHARED_CACHE
        ? sharedCache(env.SHARED_CACHE, memory)
        : (cache ?? null),
      now: () => Date.now(),
      waitUntil: (task) => ctx.waitUntil(task),
    });
  },
};
