import { buildApp, host } from "./app.ts";

const rawPort = process.env.PORT ?? "3066";
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer from 1 to 65535");
}

const app = buildApp(port, true);
await app.listen({ host, port });

async function shutdown() {
  try {
    await app.close();
  } catch {
    app.log.error("HTTP server shutdown failed");
    process.exitCode = 1;
  }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
