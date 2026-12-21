/*
 * Publishes firestore.rules with the service account, through the Firebase
 * Rules API itself. The Firebase CLI first asks Service Usage whether
 * Firestore is enabled, which the account is not allowed to do.
 *
 * Needs FIREBASE_SERVICE_ACCOUNT (the key as JSON). Prints no secrets.
 */
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://firebaserules.googleapis.com/v1";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

const part = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

async function accessToken(account, fetcher) {
  const iat = Math.floor(Date.now() / 1000);
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase",
    aud: TOKEN_URL,
    iat,
    exp: iat + 3600,
  })}`;
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(account.private_key, "base64url");
  const r = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data?.access_token)
    throw new Error(`Google sign-in failed: ${r.status}`);
  return data.access_token;
}

/** "unchanged" or "published". */
export async function publishRules({
  account,
  project,
  content,
  fetcher = fetch,
}) {
  const token = await accessToken(account, fetcher);
  const call = async (method, path, body) => {
    const r = await fetcher(`${API}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => null);
    if (r.status === 404 && method === "GET") return null;
    if (!r.ok)
      throw new Error(
        `${method} ${path}: ${r.status} ${data?.error?.message ?? ""}`,
      );
    return data;
  };
  const name = `projects/${project}/releases/cloud.firestore`;
  const current = await call("GET", name);
  if (current?.rulesetName) {
    const live = await call("GET", current.rulesetName);
    if (live?.source?.files?.[0]?.content === content) return "unchanged";
  }
  // The rules are compiled here: with a mistake in them nothing is released.
  const ruleset = await call("POST", `projects/${project}/rulesets`, {
    source: { files: [{ name: "firestore.rules", content }] },
  });
  const release = { name, rulesetName: ruleset.name };
  if (current) await call("PATCH", name, { release });
  else await call("POST", `projects/${project}/releases`, release);
  const now = await call("GET", name);
  if (now?.rulesetName !== ruleset.name)
    throw new Error("The release does not point to the new rules");
  return "published";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT ?? "");
    const result = await publishRules({
      account,
      project: "umbra-18ba8",
      content: readFileSync("firestore.rules", "utf8"),
    });
    console.log(`::notice::Firestore rules: ${result}.`);
  } catch (error) {
    const denied = / 403 /.test(String(error?.message));
    console.log(
      `::error::Firestore rules were not published. ${
        error instanceof SyntaxError
          ? "FIREBASE_SERVICE_ACCOUNT is not valid JSON."
          : error.message
      }${
        denied
          ? " Give the service account the role «Firebase Rules Admin» in Google Cloud → IAM."
          : ""
      }`,
    );
    process.exit(1);
  }
}
