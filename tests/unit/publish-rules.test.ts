import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain Node script of the CI
import { publishRules } from "../../scripts/publish-rules.mjs";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = {
  client_email: "ci@demo.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
};

/** The Rules API of one project. */
function google(live: string | null, denied = false) {
  const rulesets = new Map<string, string>();
  let release: string | null = null;
  if (live !== null) {
    rulesets.set("projects/p/rulesets/old", live);
    release = "projects/p/rulesets/old";
  }
  const calls: string[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    if (url.startsWith("https://oauth2."))
      return Response.json({ access_token: "t" });
    const path = url.replace("https://firebaserules.googleapis.com/v1/", "");
    const method = init.method ?? "GET";
    calls.push(`${method} ${path}`);
    if (denied)
      return Response.json(
        { error: { message: "The caller does not have permission" } },
        { status: 403 },
      );
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && path === "projects/p/releases/cloud.firestore")
      return release
        ? Response.json({ name: path, rulesetName: release })
        : Response.json({}, { status: 404 });
    if (method === "GET")
      return Response.json({
        source: { files: [{ content: rulesets.get(path) }] },
      });
    if (path === "projects/p/rulesets") {
      rulesets.set("projects/p/rulesets/new", body.source.files[0].content);
      return Response.json({ name: "projects/p/rulesets/new" });
    }
    release = method === "PATCH" ? body.release.rulesetName : body.rulesetName;
    return Response.json({});
  };
  return { fetcher, calls, live: () => release && rulesets.get(release) };
}

const run = (g: ReturnType<typeof google>) =>
  publishRules({
    account,
    project: "p",
    content: "new rules",
    fetcher: g.fetcher,
  });

describe("publishing the Firestore rules from CI", () => {
  it("releases changed rules, over the old ones or for the first time", async () => {
    for (const before of ["old rules", null]) {
      const g = google(before);
      expect(await run(g)).toBe("published");
      expect(g.live()).toBe("new rules");
    }
  });
  it("leaves the same rules alone", async () => {
    const g = google("new rules");
    expect(await run(g)).toBe("unchanged");
    expect(g.calls.every((c) => c.startsWith("GET"))).toBe(true);
  });
  it("fails out loud without the permission", async () => {
    await expect(run(google("old rules", true))).rejects.toThrow(" 403 ");
  });
});
