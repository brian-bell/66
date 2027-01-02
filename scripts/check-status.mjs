import { readStatusToken, revisionPattern, statusPath, statusSample } from "../src/status.ts";

async function json(response) {
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("application/json")) {
    await response.body?.cancel();
    throw new Error("Unexpected status response");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return JSON.parse(text + decoder.decode());
      size += part.value.length;
      if (size > 4096) throw new Error("Status response is too large");
      text += decoder.decode(part.value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

let failure = "Status check configuration is missing or invalid.";
try {
  const revision = process.argv[2];
  const raw = process.env.HTTPS_ORIGIN;
  const origin = raw && URL.parse(raw);
  if (!revision || !revisionPattern.test(revision) || !origin || origin.protocol !== "https:" || origin.origin !== raw ||
    !process.env.STATUS_TOKEN_FILE) throw new Error("Missing status configuration");
  const token = readStatusToken(process.env.STATUS_TOKEN_FILE);
  const options = { redirect: "error", signal: AbortSignal.timeout(5000) };
  failure = "66 liveness did not pass over private HTTPS.";
  const health = await json(await fetch(new URL("/healthz", origin), options));
  if (health?.status !== "ok") throw new Error("Liveness did not pass");
  failure = "66 is live, but the authenticated status read failed.";
  const sample = await json(await fetch(new URL(statusPath, origin), { ...options, headers: { Authorization: `Bearer ${token}` } }));
  failure = "66 is live, but the status sample is invalid.";
  if (!statusSample(sample, sample?.revision) || typeof sample?.revision !== "string" || !revisionPattern.test(sample.revision)) {
    throw new Error("Invalid status sample");
  }
  failure = "66 is live, but its serving build does not match the expected revision.";
  if (sample.revision !== revision) throw new Error("Invalid status sample or running revision mismatch");
  console.log(`66 is current and live (${sample.revision}); authenticated status v${sample.schemaVersion} received.`);
  for (const [name, row] of Object.entries(sample.functions)) console.log(`${name}: ${row.outcome} (${row.reason})`);
} catch {
  console.error(failure);
  process.exitCode = 1;
}
