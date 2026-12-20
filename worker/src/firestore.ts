import type { Deps } from "./env";
import { ApiError } from "./http";
import { googleToken } from "./google";

/*
 * A small Firestore REST client for the worker, signed in as the service
 * account (it bypasses security rules, so every caller checks the account
 * itself). Values are plain JSON: numbers, strings, booleans, null, Date
 * (stored as a timestamp, read back as milliseconds), arrays and objects.
 */

const SCOPE = "https://www.googleapis.com/auth/datastore";

type Value =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { timestampValue: string }
  | { arrayValue: { values?: Value[] } }
  | { mapValue: { fields?: Record<string, Value> } };

export type Fields = Record<string, unknown>;
export type Doc = { id: string; fields: Fields; updateTime: string };

export function toValue(v: unknown): Value {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number")
    return Number.isInteger(v)
      ? { integerValue: String(v) }
      : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return {
    mapValue: {
      fields: Object.fromEntries(
        Object.entries(v as Fields).map(([k, x]) => [k, toValue(x)]),
      ),
    },
  };
}

export function fromValue(v: Value | undefined): unknown {
  if (!v) return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return Date.parse(v.timestampValue);
  if ("arrayValue" in v) return (v.arrayValue.values ?? []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue.fields);
  return null;
}

const fromFields = (fields?: Record<string, Value>): Fields =>
  Object.fromEntries(
    Object.entries(fields ?? {}).map(([k, x]) => [k, fromValue(x)]),
  );

const toFields = (data: Fields) =>
  Object.fromEntries(
    Object.entries(data)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => [k, toValue(x)]),
  );

type RawDoc = {
  name: string;
  fields?: Record<string, Value>;
  updateTime: string;
};

const parse = (raw: RawDoc): Doc => ({
  id: raw.name.split("/").pop() || "",
  fields: fromFields(raw.fields),
  updateTime: raw.updateTime,
});

/** A path segment safe for the REST address. */
const SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

export function firestore(deps: Deps) {
  const project = deps.env.FIREBASE_PROJECT_ID || "umbra-18ba8";
  const base = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents`;
  const url = (path: string[]) => {
    if (!path.every((p) => SEGMENT.test(p)))
      throw new ApiError(400, "bad_path", "Bad document path");
    return `${base}/${path.join("/")}`;
  };
  async function call(
    method: string,
    address: string,
    body?: unknown,
  ): Promise<Response> {
    const token = await googleToken(deps, SCOPE, "google/firestore-token");
    return deps.fetch(address, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  const fail = (r: Response, what: string) => {
    throw new ApiError(502, "store_error", `${what}: ${r.status}`);
  };

  return {
    async get(path: string[]): Promise<Doc | null> {
      const r = await call("GET", url(path));
      if (r.status === 404) return null;
      if (!r.ok) fail(r, "read");
      return parse((await r.json()) as RawDoc);
    },
    async list(path: string[]): Promise<Doc[]> {
      const out: Doc[] = [];
      let pageToken = "";
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ pageSize: "300" });
        if (pageToken) q.set("pageToken", pageToken);
        const r = await call("GET", `${url(path)}?${q}`);
        if (r.status === 404) break;
        if (!r.ok) fail(r, "list");
        const data = (await r.json()) as {
          documents?: RawDoc[];
          nextPageToken?: string;
        };
        out.push(...(data.documents ?? []).map(parse));
        if (!data.nextPageToken) break;
        pageToken = data.nextPageToken;
      }
      return out;
    },
    /**
     * Writes the whole document. `when`: "exists" — only over an existing one,
     * "missing" — only a new one, an update time — only if unchanged since.
     * Returns false when that condition does not hold.
     */
    async set(
      path: string[],
      data: Fields,
      when?: "exists" | "missing" | { updateTime: string },
    ): Promise<boolean> {
      const q = new URLSearchParams();
      if (when === "exists") q.set("currentDocument.exists", "true");
      else if (when === "missing") q.set("currentDocument.exists", "false");
      else if (when) q.set("currentDocument.updateTime", when.updateTime);
      const r = await call(
        "PATCH",
        `${url(path)}${q.toString() ? `?${q}` : ""}`,
        { fields: toFields(data) },
      );
      if (r.status === 400 || r.status === 404 || r.status === 409) {
        const text = await r.text();
        if (/FAILED_PRECONDITION|NOT_FOUND|ALREADY_EXISTS/.test(text))
          return false;
        throw new ApiError(502, "store_error", `write: ${r.status}`);
      }
      if (!r.ok) fail(r, "write");
      return true;
    },
    async remove(path: string[]): Promise<void> {
      const r = await call("DELETE", url(path));
      if (!r.ok && r.status !== 404) fail(r, "delete");
    },
  };
}

export type Store = ReturnType<typeof firestore>;
