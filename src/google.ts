import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { GoogleStatus } from "../shared/contracts/briefing.ts";

const services = {
  calendar: {
    scope: "https://www.googleapis.com/auth/calendar.events.readonly",
    origin: "https://www.googleapis.com",
    table: "google_calendar_connection",
  },
  gmail: {
    scope: "https://www.googleapis.com/auth/gmail.readonly",
    origin: "https://gmail.googleapis.com",
    table: "google_gmail_connection",
  },
} as const;
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const oauthLifetimeMs = 10 * 60_000;

type Credentials = { clientId: string; clientSecret: string };
type Access = { value: string; expiresAt: number };
type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
type Attempt = { state: string; verifier: string; returnOrigin: string; expiresAt: number; claimed: boolean };

export class GoogleConnectionRequired extends Error {
  readonly reason: "unconfigured" | "connect";
  constructor(reason: "unconfigured" | "connect") {
    super("Google connection required");
    this.reason = reason;
  }
}

function loadKey(path: string, create = false) {
  try {
    const key = readFileSync(path);
    if (key.length !== 32) throw new Error("Invalid Google token encryption key");
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) throw error;
    const key = randomBytes(32);
    writeFileSync(path, key, { mode: 0o600, flag: "wx" });
    return key;
  }
}

function encrypt(key: Buffer, value: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

function decrypt(key: Buffer, value: Uint8Array) {
  const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
  decipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString("utf8");
}

function openGoogleReader(service: keyof typeof services, database: DatabaseSync, keyPath: string, redirectUri: string,
  credentials?: Credentials, request = globalThis.fetch) {
  const { scope, origin, table } = services[service];
  database.exec(`
    CREATE TABLE IF NOT EXISTS ${table} (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      client_id TEXT NOT NULL,
      refresh_token BLOB NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      grant_id TEXT
    )
  `);
  if (!database.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === "grant_id")) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN grant_id TEXT`);
  }
  const read = database.prepare(`SELECT * FROM ${table} WHERE singleton = 1 AND client_id = ?`);
  const save = database.prepare(`
    INSERT INTO ${table} (singleton, client_id, refresh_token, grant_id)
    VALUES (1, ?, ?, ?) ON CONFLICT (singleton) DO UPDATE
    SET client_id = excluded.client_id, refresh_token = excluded.refresh_token, grant_id = excluded.grant_id, revoked = 0
  `);
  const markRevoked = database.prepare(`UPDATE ${table} SET revoked = 1 WHERE singleton = 1 AND client_id = ?`);
  const shutdown = new AbortController();
  let attempt: Attempt | undefined;
  let access: Access | undefined;
  let refreshing: Promise<Access> | undefined;
  let connectionVersion = 0;

  function status(): GoogleStatus {
    if (!credentials) return "unconfigured";
    const row = read.get(credentials.clientId);
    if (!row) return "disconnected";
    return row.revoked ? "reconnect" : "connected";
  }

  async function tokenRequest(parameters: Record<string, string>) {
    if (!credentials) throw new GoogleConnectionRequired("unconfigured");
    const response = await request(tokenEndpoint, {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        ...parameters,
      }),
      signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(10_000)]),
    });
    const token = await response.json() as TokenResponse;
    if (!response.ok) {
      if (token.error === "invalid_grant") throw new GoogleConnectionRequired("connect");
      throw new Error("Google token request failed");
    }
    if (token.scope && !token.scope.split(/\s+/).includes(scope)) throw new GoogleConnectionRequired("connect");
    if (typeof token.access_token !== "string" || typeof token.expires_in !== "number" || token.expires_in <= 0) {
      throw new Error("Google did not return an access token");
    }
    return { token, access: { value: token.access_token, expiresAt: Date.now() + token.expires_in * 1000 } };
  }

  async function refresh(version: number) {
    if (!credentials) throw new GoogleConnectionRequired("unconfigured");
    const row = read.get(credentials.clientId);
    if (!row || row.revoked || !(row.refresh_token instanceof Uint8Array)) throw new GoogleConnectionRequired("connect");
    let key: Buffer;
    let refreshToken: string;
    try {
      key = loadKey(keyPath);
      refreshToken = decrypt(key, row.refresh_token);
    } catch {
      markRevoked.run(credentials.clientId);
      throw new GoogleConnectionRequired("connect");
    }
    try {
      const { token, access: renewed } = await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
      if (version !== connectionVersion) throw new Error("Google connection changed during refresh");
      if (token.refresh_token) save.run(credentials.clientId, encrypt(key, token.refresh_token), row.grant_id ?? null);
      return access = renewed;
    } catch (error) {
      if (version === connectionVersion && error instanceof GoogleConnectionRequired) {
        markRevoked.run(credentials.clientId);
        access = undefined;
      }
      throw error;
    }
  }

  async function accessToken(signal: AbortSignal, rejected?: string) {
    signal.throwIfAborted();
    if (access && access.value !== rejected && access.expiresAt > Date.now() + 30_000) return access.value;
    if (!refreshing) {
      const pending = refresh(connectionVersion);
      refreshing = pending;
      const clear = () => { if (refreshing === pending) refreshing = undefined; };
      void pending.then(clear, clear);
    }
    const aborted = Promise.withResolvers<never>();
    const listener = addAbortListener(signal, () => aborted.reject(signal.reason));
    try {
      return (await Promise.race([refreshing, aborted.promise])).value;
    } finally {
      listener[Symbol.dispose]();
    }
  }

  return {
    status,
    grantId() {
      const row = credentials && read.get(credentials.clientId);
      return row && !row.revoked && typeof row.grant_id === "string" ? row.grant_id : undefined;
    },
    connect(returnOrigin: string) {
      if (!credentials) throw new GoogleConnectionRequired("unconfigured");
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      attempt = { state, verifier, returnOrigin, expiresAt: Date.now() + oauthLifetimeMs, claimed: false };
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: credentials.clientId, redirect_uri: redirectUri, scope, response_type: "code",
        access_type: "offline", prompt: "consent", state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      return url.href;
    },
    async callback(state: unknown, code: unknown, error: unknown) {
      const pending = attempt;
      if (!credentials || !pending || pending.claimed || pending.expiresAt <= Date.now() || pending.state !== state) return;
      pending.claimed = true;
      let outcome = "failed";
      try {
        if (typeof code === "string" && code.length && !error) {
          const result = await tokenRequest({
            grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: pending.verifier,
          });
          if (attempt === pending && typeof result.token.refresh_token === "string" && result.token.refresh_token) {
            save.run(credentials.clientId, encrypt(loadKey(keyPath, true), result.token.refresh_token), randomUUID());
            connectionVersion++;
            refreshing = undefined;
            access = result.access;
            outcome = "connected";
          }
        } else if (error === "access_denied") {
          outcome = "cancelled";
        }
      } catch {
        outcome = "failed";
      } finally {
        if (attempt === pending) attempt = undefined;
      }
      const destination = new URL(`/settings/connections?google=${outcome}`, pending.returnOrigin);
      if (service === "gmail") destination.searchParams.set("service", "gmail");
      return destination.href;
    },
    async get(url: URL, signal: AbortSignal) {
      if (url.origin !== origin) throw new Error("Unexpected Google API origin");
      const get = (token: string) => request(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.any([shutdown.signal, signal, AbortSignal.timeout(8_000)]),
      });
      const token = await accessToken(signal);
      const response = await get(token);
      if (response.status !== 401) return response;
      await response.body?.cancel();
      const renewed = await accessToken(signal, token);
      const retry = await get(renewed);
      if (retry.status !== 401) return retry;
      await retry.body?.cancel();
      if (credentials && access?.value === renewed) {
        markRevoked.run(credentials.clientId);
        access = undefined;
      }
      throw new GoogleConnectionRequired("connect");
    },
    async close() {
      shutdown.abort();
      await refreshing?.catch(() => {});
    },
  };
}

export function openGoogle(database: DatabaseSync, keyPath: string, redirectUri: string,
  credentials?: Credentials, request = globalThis.fetch) {
  const calendar = openGoogleReader("calendar", database, keyPath, redirectUri, credentials, request);
  const gmail = openGoogleReader("gmail", database, keyPath, redirectUri, credentials, request);
  return {
    calendar,
    gmail,
    async callback(state: unknown, code: unknown, error: unknown) {
      return (await calendar.callback(state, code, error)) ?? gmail.callback(state, code, error);
    },
    async close() {
      await Promise.all([calendar.close(), gmail.close()]);
    },
  };
}

export type GoogleReader = ReturnType<typeof openGoogleReader>;
