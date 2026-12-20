import type { Deps } from "./env";
import { ApiError, json } from "./http";
import { parseServiceAccount } from "./customToken";
import { firestore } from "./firestore";

/*
 * Sign-in for AI assistants (Claude and others) that connect to Umbra's MCP
 * server (mcp.ts). An OAuth 2.1 authorization server, as Claude's
 * connectors expect it:
 *
 * - discovery: /.well-known/oauth-protected-resource and
 *   /.well-known/oauth-authorization-server;
 * - dynamic client registration (/oauth/register) without storage: the
 *   client id itself carries its signed redirect addresses, and only
 *   Claude's own callbacks are accepted;
 * - /oauth/authorize sends the person to the Umbra site (#/connect), where
 *   they sign in (Google or email) and press «Дозволити»; the site asks
 *   /oauth/approve with the person's Firebase sign-in;
 * - /oauth/token: PKCE S256, one-time codes, rotating refresh tokens.
 *
 * Each connection is a document users/{uid}/connections/{id}: the person
 * sees it in the settings and can disconnect it, which stops its tokens.
 * Tokens are signed with a key derived from the service account.
 */

export const SCOPE = "umbra";
const ACCESS_TTL = 3600;
const REFRESH_TTL = 90 * 86400;
const CODE_TTL = 300;
const REQUEST_TTL = 900;

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/;

/** Only Claude's apps: claude.ai's callback and Claude Code's loopback. */
export function allowedRedirect(uri: string) {
  return uri === CLAUDE_CALLBACK || LOOPBACK.test(uri);
}

/** A loopback address matches whatever port it comes back on (RFC 8252). */
function sameRedirect(registered: string, given: string) {
  if (registered === given) return true;
  const strip = (u: string) => u.replace(/:\d{1,5}\/callback$/, "/callback");
  return (
    LOOPBACK.test(registered) &&
    LOOPBACK.test(given) &&
    strip(registered) === strip(given)
  );
}

// ---- signed tokens ----

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (s: string) => {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
};

const keys = new Map<string, Promise<CryptoKey>>();
function hmacKey(deps: Deps) {
  const secret = parseServiceAccount(
    deps.env.FIREBASE_SERVICE_ACCOUNT,
  ).private_key;
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", enc.encode(`umbra-mcp-v1:${secret}`))
      .then((raw) =>
        crypto.subtle.importKey(
          "raw",
          raw,
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign", "verify"],
        ),
      );
    keys.set(secret, key);
  }
  return key;
}

type Kind = "c" | "r" | "a" | "t" | "f";

export async function seal(
  deps: Deps,
  kind: Kind,
  payload: Record<string, unknown>,
) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(deps),
    enc.encode(`${kind}.${body}`),
  );
  return `${kind}.${body}.${b64url(new Uint8Array(sig))}`;
}

export async function open<T extends Record<string, unknown>>(
  deps: Deps,
  kind: Kind,
  token: unknown,
): Promise<T | null> {
  if (typeof token !== "string" || token.length > 4096) return null;
  const [k, body, sig] = token.split(".");
  if (k !== kind || !body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(deps),
      fromB64url(sig),
      enc.encode(`${k}.${body}`),
    );
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body))) as T;
    const exp = data.exp;
    if (typeof exp === "number" && exp * 1000 < deps.now()) return null;
    return data;
  } catch {
    return null;
  }
}

const randomId = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
const now = (deps: Deps) => Math.floor(deps.now() / 1000);

// ---- discovery ----

export const mcpResource = (origin: string) => `${origin}/mcp`;
export const resourceMetadataUrl = (origin: string) =>
  `${origin}/.well-known/oauth-protected-resource`;

export function protectedResource(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Umbra",
  };
}

export function authorizationServer(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status, {
    "Cache-Control": "no-store",
  });

// ---- registration ----

export async function register(deps: Deps, request: Request) {
  const body = (await request.json().catch(() => null)) as {
    redirect_uris?: unknown;
    client_name?: unknown;
  } | null;
  const uris = Array.isArray(body?.redirect_uris)
    ? body.redirect_uris.filter((u): u is string => typeof u === "string")
    : [];
  if (!uris.length || uris.length > 5 || !uris.every(allowedRedirect))
    return oauthError(
      "invalid_redirect_uri",
      "Only Claude's callback addresses are accepted",
    );
  const name =
    typeof body?.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 80)
      : "Claude";
  const client_id = await seal(deps, "c", { n: name, r: uris, iat: now(deps) });
  return json(
    {
      client_id,
      client_id_issued_at: now(deps),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
    { "Cache-Control": "no-store" },
  );
}

type Client = { n: string; r: string[] };

// ---- authorization ----

/** GET /oauth/authorize: checks the request, then sends the person to the site. */
export async function authorize(deps: Deps, url: URL) {
  const p = url.searchParams;
  const client = await open<Client>(deps, "c", p.get("client_id"));
  const redirect = p.get("redirect_uri") || "";
  if (!client)
    return oauthError(
      "invalid_client",
      "Unknown client: connect again from Claude",
    );
  const registered = client.r.find((r) => sameRedirect(r, redirect));
  if (!registered)
    return oauthError(
      "invalid_request",
      "This redirect address is not registered",
    );
  const back = (error: string, description: string) => {
    const to = new URL(redirect);
    to.searchParams.set("error", error);
    to.searchParams.set("error_description", description);
    if (p.get("state")) to.searchParams.set("state", p.get("state")!);
    to.searchParams.set("iss", url.origin);
    return Response.redirect(to.toString(), 302);
  };
  if (p.get("response_type") !== "code")
    return back("unsupported_response_type", "Only the code flow");
  const challenge = p.get("code_challenge") || "";
  if (
    p.get("code_challenge_method") !== "S256" ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)
  )
    return back("invalid_request", "PKCE with S256 is required");
  const resource = p.get("resource");
  if (resource && resource !== mcpResource(url.origin))
    return back("invalid_target", "Unknown resource");
  const req = await seal(deps, "r", {
    c: p.get("client_id"),
    n: client.n,
    u: redirect,
    s: p.get("state") || "",
    ch: challenge,
    o: url.origin,
    exp: now(deps) + REQUEST_TTL,
  });
  const site = (
    deps.env.SITE_URL || "https://kovalenkoserhii2107-maker.github.io/umbra/"
  ).replace(/\/?$/, "/");
  return Response.redirect(
    `${site}#/connect?r=${encodeURIComponent(req)}`,
    302,
  );
}

type AuthRequest = {
  c: string;
  n: string;
  u: string;
  s: string;
  ch: string;
  o: string;
  exp: number;
};

/** What the consent screen shows: who asks and where the answer goes. */
export async function describeRequest(deps: Deps, r: unknown) {
  const req = await open<AuthRequest>(deps, "r", r);
  if (!req)
    throw new ApiError(400, "connect_expired", "Start connecting again");
  return {
    client: req.n,
    host: new URL(req.u).host,
    expiresAt: req.exp * 1000,
  };
}

/**
 * POST /oauth/approve, from the Umbra site with the person's sign-in:
 * {r, allow}. Answers where to send the browser next.
 */
export async function approve(deps: Deps, uid: string, body: unknown) {
  const b = (body ?? {}) as { r?: unknown; allow?: unknown };
  const req = await open<AuthRequest>(deps, "r", b.r);
  if (!req)
    throw new ApiError(400, "connect_expired", "Start connecting again");
  const to = new URL(req.u);
  if (req.s) to.searchParams.set("state", req.s);
  to.searchParams.set("iss", req.o);
  if (b.allow !== true) {
    to.searchParams.set("error", "access_denied");
    to.searchParams.set("error_description", "The person declined");
    return { redirect: to.toString() };
  }
  const cid = randomId();
  const jti = randomId();
  await firestore(deps).set(
    ["users", uid, "connections", cid],
    {
      client: req.n,
      host: to.host,
      createdAt: new Date(deps.now()),
      usedAt: new Date(deps.now()),
      code: jti,
      refresh: "",
    },
    "missing",
  );
  const code = await seal(deps, "a", {
    u: uid,
    cid,
    c: req.c,
    ru: req.u,
    ch: req.ch,
    j: jti,
    exp: now(deps) + CODE_TTL,
  });
  to.searchParams.set("code", code);
  return { redirect: to.toString() };
}

// ---- tokens ----

type Code = {
  u: string;
  cid: string;
  c: string;
  ru: string;
  ch: string;
  j: string;
};
type Refresh = { u: string; cid: string; j: string; exp: number };
export type Access = { u: string; cid: string; exp: number };

async function s256(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
  return b64url(new Uint8Array(digest));
}

async function issue(deps: Deps, uid: string, cid: string) {
  const jti = randomId();
  const access_token = await seal(deps, "t", {
    u: uid,
    cid,
    exp: now(deps) + ACCESS_TTL,
  });
  const refresh_token = await seal(deps, "f", {
    u: uid,
    cid,
    j: jti,
    exp: now(deps) + REFRESH_TTL,
  });
  return { jti, access_token, refresh_token };
}

/** POST /oauth/token (form-urlencoded): codes and refresh tokens. */
export async function token(deps: Deps, request: Request) {
  const type = request.headers.get("Content-Type") || "";
  const form = type.includes("application/x-www-form-urlencoded")
    ? new URLSearchParams(await request.text())
    : type.includes("application/json")
      ? new URLSearchParams(
          Object.entries(
            ((await request.json().catch(() => ({}))) ?? {}) as Record<
              string,
              string
            >,
          ),
        )
      : new URLSearchParams(await request.text());
  const grant = form.get("grant_type");
  const store = firestore(deps);

  if (grant === "authorization_code") {
    const code = await open<Code & { exp: number }>(
      deps,
      "a",
      form.get("code"),
    );
    if (!code)
      return oauthError("invalid_grant", "The code is wrong or expired");
    if (form.get("client_id") && form.get("client_id") !== code.c)
      return oauthError("invalid_grant", "The code belongs to another client");
    if (!sameRedirect(code.ru, form.get("redirect_uri") || ""))
      return oauthError("invalid_grant", "The redirect address does not match");
    const verifier = form.get("code_verifier") || "";
    if (
      !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
      (await s256(verifier)) !== code.ch
    )
      return oauthError("invalid_grant", "PKCE check failed");
    const path = ["users", code.u, "connections", code.cid];
    const doc = await store.get(path);
    if (!doc || doc.fields.code !== code.j)
      return oauthError("invalid_grant", "The code was already used");
    const t = await issue(deps, code.u, code.cid);
    const saved = await store.set(
      path,
      { ...doc.fields, code: "", refresh: t.jti, usedAt: new Date(deps.now()) },
      { updateTime: doc.updateTime },
    );
    if (!saved) return oauthError("invalid_grant", "The code was already used");
    return tokens(t);
  }

  if (grant === "refresh_token") {
    const r = await open<Refresh>(deps, "f", form.get("refresh_token"));
    if (!r) return oauthError("invalid_grant", "Sign in again");
    const path = ["users", r.u, "connections", r.cid];
    const doc = await store.get(path);
    if (!doc || doc.fields.refresh !== r.j)
      return oauthError("invalid_grant", "Sign in again");
    const t = await issue(deps, r.u, r.cid);
    const saved = await store.set(
      path,
      { ...doc.fields, refresh: t.jti, usedAt: new Date(deps.now()) },
      { updateTime: doc.updateTime },
    );
    if (!saved) return oauthError("invalid_grant", "Sign in again");
    return tokens(t);
  }

  return oauthError(
    "unsupported_grant_type",
    "authorization_code or refresh_token",
  );
}

const tokens = (t: { access_token: string; refresh_token: string }) =>
  json(
    {
      access_token: t.access_token,
      token_type: "Bearer",
      expires_in: ACCESS_TTL,
      refresh_token: t.refresh_token,
      scope: SCOPE,
    },
    200,
    { "Cache-Control": "no-store", Pragma: "no-cache" },
  );

/** Connections checked recently, per worker instance. */
const alive = new Map<string, number>();

/** The account behind a bearer token, or null when it is not (or no longer) valid. */
export async function checkAccess(
  deps: Deps,
  header: string | null,
): Promise<Access | null> {
  const raw = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const t = await open<Access>(deps, "t", raw);
  if (!t) return null;
  const key = `${t.u}/${t.cid}`;
  const seen = alive.get(key);
  if (seen && deps.now() - seen < 60_000) return t;
  const doc = await firestore(deps).get(["users", t.u, "connections", t.cid]);
  if (!doc) {
    alive.delete(key);
    return null;
  }
  alive.set(key, deps.now());
  return t;
}

/** For tests: forget which connections were checked. */
export function resetAccessCache() {
  alive.clear();
}
