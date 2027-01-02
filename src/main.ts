import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildApp, host } from "./app.ts";
import { openBriefings, type Briefings } from "./briefings.ts";
import { createGateway } from "./gateway.ts";
import { gatewayConfiguration } from "./gateway-configuration.ts";
import { startGatewayBilling } from "./gateway-billing.ts";
import { openModelUsage } from "./model-usage.ts";
import { openBraveSearch } from "./public-web.ts";
import { verifyRoutineWebSource } from "./routine-web.ts";
import { openPiSession } from "./pi-session.ts";
import { readStatusToken, revisionPattern, type StatusConfiguration } from "./status.ts";
import { openWatches, type Watches } from "./watches.ts";

function required(name: string, pattern: RegExp) {
  const value = process.env[name];
  if (!value || !pattern.test(value)) {
    throw new Error(`Missing or invalid ${name}. See .env.example.`);
  }
  return value;
}

const rawPort = process.env.PORT ?? "3066";
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer from 1 to 65535");
}

const rawHttpsOrigin = process.env.HTTPS_ORIGIN;
const httpsOrigin = rawHttpsOrigin ? URL.parse(rawHttpsOrigin) : undefined;
if (rawHttpsOrigin && (!httpsOrigin || httpsOrigin.protocol !== "https:" || httpsOrigin.origin !== rawHttpsOrigin)) {
  throw new Error("HTTPS_ORIGIN must be an HTTPS origin without a trailing slash");
}

const rawCatchUpMinutes = process.env.BRIEFING_CATCH_UP_MINUTES;
const catchUpMs = rawCatchUpMinutes === undefined ? undefined : Number(rawCatchUpMinutes) * 60_000;
if (rawCatchUpMinutes !== undefined && (!/^\d+$/.test(rawCatchUpMinutes) || !Number.isSafeInteger(catchUpMs) || catchUpMs! <= 0)) {
  throw new Error("BRIEFING_CATCH_UP_MINUTES must be a positive whole number of minutes");
}

const ownerToken = required("OWNER_TOKEN", /^[A-Za-z0-9_-]{32,}$/);
const google = process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_SECRET ? {
  clientId: required("GOOGLE_CLIENT_ID", /^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/),
  clientSecret: required("GOOGLE_CLIENT_SECRET", /^[A-Za-z0-9_-]+$/),
} : undefined;
const gatewaySettings = gatewayConfiguration(process.env);
const usageReadToken = process.env.CLOUDFLARE_AI_GATEWAY_READ_TOKEN
  ? required("CLOUDFLARE_AI_GATEWAY_READ_TOKEN", /^[\x21-\x7e]+$/) : undefined;

async function statusConfiguration(): Promise<StatusConfiguration | undefined> {
  const path = process.env.STATUS_TOKEN_FILE;
  if (!path) return;
  if (!httpsOrigin) throw new Error("STATUS_TOKEN_FILE requires HTTPS_ORIGIN");
  try {
    const token = readStatusToken(path);
    if (token === ownerToken) throw new Error("Status token matches owner token");
    const revision = (await readFile(new URL("./revision.txt", import.meta.url), "utf8")).trim();
    if (!revisionPattern.test(revision)) throw new Error("Invalid build revision");
    return { token, revision, modelId: gatewaySettings.modelId };
  } catch {
    throw new Error("Status needs a separate protected STATUS_TOKEN_FILE and a build revision from npm run build");
  }
}

const status = await statusConfiguration();
process.umask(0o077);
const stateDirectory = resolve(process.env.STATE_DIRECTORY ?? "data");
await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
const piPath = join(stateDirectory, "pi.sqlite");
const hostPath = `${piPath}.host.sqlite`;
const modelUsage = openModelUsage(hostPath);
let billing: ReturnType<typeof startGatewayBilling> | undefined;
let briefings: Briefings;
let watches: Watches;
const { models, model, draftReply } = createGateway(gatewaySettings, undefined,
  async (): Promise<string> => (await session.readOwnerProfile()).profile,
  { store: modelUsage, logReady: () => billing?.wakeLogs(), onError: () => app.log.error("Could not record model usage") },
  async (): Promise<string[]> => (await session.readMemories()).memories.map(({ text }) => text));
const search = openBraveSearch(process.env.BRAVE_SEARCH_API_KEY?.trim() || undefined);
const session = await openPiSession(piPath, models, model,
  (id, runId) => briefings.completedRun(id, runId), (wake) => briefings.checkSchedule(wake),
  () => briefings.settings().timeZone, { search, verify: verifyRoutineWebSource }, { search }, undefined,
  (request, signal) => briefings.readChatSource(request, signal), true, () => watches.resume());
const developmentOrigin = process.argv.includes("--web-dev") ? "http://127.0.0.1:5166" : undefined;
briefings = openBriefings({
  path: hostPath,
  keyPath: join(stateDirectory, "google-calendar.key"),
  redirectUri: `http://${host}:${port}`,
  google,
  github: process.env.GITHUB_APP_ID || process.env.GITHUB_APP_PRIVATE_KEY_PATH ? {
    appId: process.env.GITHUB_APP_ID ?? "",
    privateKeyPath: process.env.GITHUB_APP_PRIVATE_KEY_PATH ?? "",
  } : undefined,
  draftReply,
  summarize: session.summarizeBriefing,
  resolveRoutineThread: session.routineThread,
  armRoutineWake: session.armRoutineWake,
  catchUpMs,
  onScheduleError: () => app.log.error("Could not process the briefing schedule"),
  onError: () => app.log.error("Could not persist briefing result"),
});
watches = openWatches({
  path: hostPath, publish: session.publishWatchAlert, arm: session.armWatchWake,
  readPullRequest: briefings.readWatchPullRequest,
  onError: () => app.log.error("Could not process watch schedules"),
});
const app = buildApp(port, true, { session, ownerToken, developmentOrigin, briefings, watches, modelUsage, status,
  async closeUsage() {
    try { await billing?.close(); } finally { modelUsage.close(); }
  },
}, httpsOrigin ?? undefined);

async function shutdown() {
  try {
    await app.close();
  } catch {
    app.log.error("Service shutdown failed");
    process.exitCode = 1;
  }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
void session.closed.then((end) => {
  if (end.kind === "failed") {
    app.log.error("Pi storage failed");
    process.exitCode = 1;
    void shutdown();
  }
});

try {
  modelUsage.recoverInterrupted();
  if (usageReadToken) billing = startGatewayBilling(gatewaySettings, usageReadToken, modelUsage,
    () => briefings.settings().timeZone, () => app.log.warn("Could not refresh Cloudflare billing"));
  session.resume();
  briefings.resume();
  watches.resume();
  await app.listen({ host, port });
} catch {
  app.log.error("Service startup failed");
  process.exitCode = 1;
  await shutdown();
}
