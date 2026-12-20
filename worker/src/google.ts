import type { Deps } from "./env";
import { ApiError, cached } from "./http";
import { parseServiceAccount, signJwt } from "./customToken";

/** An access token of the service account for one Google API (kept 50 minutes). */
export async function googleToken(deps: Deps, scope: string, cacheKey: string) {
  const account = parseServiceAccount(deps.env.FIREBASE_SERVICE_ACCOUNT);
  const TOKEN_URL = "https://oauth2.googleapis.com/token";
  const { body } = await cached(deps, cacheKey, 3000, async () => {
    const iat = Math.floor(deps.now() / 1000);
    const assertion = await signJwt(account, {
      iss: account.client_email,
      scope,
      aud: TOKEN_URL,
      iat,
      exp: iat + 3600,
    });
    const r = await deps.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    const data = (await r.json().catch(() => null)) as {
      access_token?: string;
    } | null;
    if (!r.ok || !data?.access_token)
      throw new ApiError(502, "google_auth", "Cannot sign in to Google");
    return data.access_token;
  });
  return body;
}
