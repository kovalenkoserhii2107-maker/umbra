import type { PairingStore } from "./tvLogin";
import type { DeviceStore } from "./tvRemote";
import type { UsageStore } from "./usage";

/** Bindings from wrangler.toml [vars] and the secrets set by the deploy workflow. */
export type Env = {
  ALLOWED_ORIGINS?: string;
  TWITCH_CLIENT_ID?: string;
  TWITCH_CLIENT_SECRET?: string;
  ITAD_API_KEY?: string;
  OPENCRITIC_API_KEY?: string;
  STEAM_API_KEY?: string;
  /** TMDB key for link previews of films (the public TMDB_KEY variable). */
  TMDB_KEY?: string;
  /** OMDb key (the public OMDB_KEY variable), a fallback for IMDb scores. */
  OMDB_KEY?: string;
  /** Where share links send people, e.g. https://…github.io/umbra/ */
  SITE_URL?: string;
  /** Anthropic key for the AI picker (a repository secret). */
  ANTHROPIC_API_KEY?: string;
  /** MDBList key (a repository secret): ratings from many sources, lists. */
  MDBLIST_API_KEY?: string;
  /** Calls to MDBList per day; 900 when not set. */
  MDBLIST_DAILY_LIMIT?: string;
  /** A Jackett-compatible parser (Jackett, Jacred), https://… */
  JACKETT_URL?: string;
  /** The public parser of wrangler.toml, used when JACKETT_URL is not set. */
  TORRENT_PARSER_URL?: string;
  /** Its key, when it asks for one. */
  JACKETT_API_KEY?: string;
  /** Comma-separated emails that see releases; empty — nobody. */
  TORRENT_USERS?: string;
  /** Parser searches per day; 300 when not set. */
  TORRENTS_DAILY_LIMIT?: string;
  /** Firebase project whose sign-in tokens are accepted. */
  FIREBASE_PROJECT_ID?: string;
  /** AI requests per person and in total per day. */
  AI_DAILY_LIMIT?: string;
  AI_GLOBAL_LIMIT?: string;
  /** Comma-separated emails allowed to use the AI; empty means everyone signed in. */
  AI_USERS?: string;
  /** Service account JSON (a repository secret): signs TV sign-in tokens. */
  FIREBASE_SERVICE_ACCOUNT?: string;
  /** Durable Object namespace for TV sign-in codes (wrangler.toml). */
  TV_PAIRING?: {
    idFromName(name: string): unknown;
    get(id: unknown): {
      fetch(url: string, init: RequestInit): Promise<Response>;
    };
  };
  /** Durable Object namespace for the daily limits (usage.ts). */
  USAGE?: {
    idFromName(name: string): unknown;
    get(id: unknown): {
      fetch(url: string, init: RequestInit): Promise<Response>;
    };
  };
  /** Claude model for the evening picker; claude-opus-5-5 when not set. */
  AI_MODEL?: string;
  /** Durable Object namespace for each account's TVs (tvRemote.ts). */
  TV_REMOTE?: {
    idFromName(name: string): unknown;
    get(id: unknown): {
      fetch(url: string, init: RequestInit): Promise<Response>;
    };
  };
  /** Durable Object namespace of cached answers (cacheStore.ts). */
  SHARED_CACHE?: {
    idFromName(name: string): unknown;
    get(id: unknown): {
      fetch(url: string, init?: RequestInit): Promise<Response>;
    };
  };
  /**
   * Local development only (worker/.dev.vars): accept the Firebase Auth
   * emulator's unsigned tokens. Never set in wrangler.toml.
   */
  AUTH_EMULATOR?: string;
};

/** The subset of the Cache API the worker uses; tests pass an in-memory one. */
export type CacheLike = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, response: Response): Promise<void>;
  /** Only what this isolate remembers: for looking up many keys at once. */
  near?: CacheLike;
};

export type Deps = {
  env: Env;
  /** TV sign-in codes; missing when the namespace is not bound. */
  pairing?: PairingStore;
  /** Exact daily limits; without it the edge cache counts them roughly. */
  usage?: UsageStore;
  /** Each account's TVs for commands from the phone; missing when not bound. */
  devices?: DeviceStore;
  fetch: typeof fetch;
  cache: CacheLike | null;
  now: () => number;
  /** Lets cache writes finish after the response is sent. */
  waitUntil: (task: Promise<unknown>) => void;
};
