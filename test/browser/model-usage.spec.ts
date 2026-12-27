import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { meteredModel, meteredQuestion, meteredUsage } from "../fixtures/cloudflare-stream.ts";
import { freePort } from "../fixtures/free-port.ts";

// The approved shared-account plan places 66's observed requests above briefing history without attributing the account bill to them.
test("Activity separates 66’s requests from shared charges and switches usage periods", async ({ page }, info) => {
  const directory = await mkdtemp(join(tmpdir(), "66-usage-browser-"));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const launch = () => spawn(process.execPath, ["test/fixtures/chat-worker.ts", join(directory, "pi.sqlite"), String(port), "true", "", "usage-replay"],
    { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  let worker = launch();
  const ready = () => Promise.race([once(worker, "message", { signal: AbortSignal.timeout(10_000) }),
    once(worker, "exit").then(([code]) => { throw new Error(`Chat fixture exited: ${code}`); })]);
  async function stop() {
    if (worker.exitCode !== null || worker.signalCode !== null) return;
    const exited = once(worker, "exit");
    worker.kill("SIGKILL");
    await exited;
  }
  try {
    await ready();
    const endpoint = `${origin}/api/model-usage`;
    expect((await page.request.get(endpoint)).status()).toBe(401);
    await page.addInitScript(() => localStorage.setItem("66:api-key", "synthetic-owner-token"));
    if (process.env.USAGE_EVIDENCE && info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/activity`);
    const usage = page.getByRole("region", { name: "Model usage" });
    await expect(usage.getByText("No model requests recorded for this period.")).toBeVisible();
    const evidence = process.env.USAGE_EVIDENCE;
    if (evidence) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(evidence, `activity-after-${info.project.name}.png`) });
    }

    await page.getByRole("link", { name: "Chat", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill(meteredQuestion);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("2, 3, 5", { exact: true })).toBeVisible();
    await composer.fill("Second question");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Partial reply", { exact: true })).toBeVisible();
    const returnUrl = page.url();
    await stop();
    worker = launch();
    await ready();
    await page.goto(returnUrl);
    await page.getByRole("link", { name: "Activity", exact: true }).click();
    const model = usage.getByRole("row").filter({ has: page.getByRole("rowheader", { name: meteredModel }) });
    await expect(model.getByRole("cell").first()).toHaveText("2");
    await expect(model.getByRole("cell").nth(1)).toHaveText(String(meteredUsage.prompt_tokens));
    await expect(model.getByRole("cell").nth(2)).toHaveText(String(meteredUsage.completion_tokens));
    await expect(model.getByRole("cell").nth(3)).toHaveText("<$0.0001");
    await expect(usage.getByText("1 without a token count (1 cut off).", { exact: false })).toBeVisible();
    await expect(usage.getByText("Every app on the Cloudflare account")).toBeVisible();
    await expect(usage.getByText("Unavailable", { exact: true })).toBeVisible();
    const interval = new URLSearchParams({ from: "2020-01-01T00:00:00Z", to: "2100-01-01T00:00:00Z" });
    const response = await page.request.get(`${endpoint}?${interval}`, { headers: { Authorization: "Bearer synthetic-owner-token" } });
    expect(response.ok()).toBe(true);
    const reading = await response.json();
    expect(reading.total.requests).toBe(2);
    expect(reading.actual.scope).toBe("cloudflare-account");
    if (evidence) {
      if (info.project.name === "desktop") await writeFile(join(evidence, "activity-api.json"), JSON.stringify(reading, null, 2));
      await page.screenshot({ path: join(evidence, `activity-requests-${info.project.name}.png`) });
      if (info.project.name === "phone") {
        await usage.getByText("Every app on the Cloudflare account").scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(evidence, "activity-actual-phone.png") });
      }
    }

    const rangeResponse = page.waitForResponse((response) => response.url() === `${endpoint}?period=last-month`);
    await usage.getByRole("button", { name: "Last month" }).click();
    expect((await rangeResponse).ok()).toBe(true);
    await expect(usage.getByRole("button", { name: "Last month" })).toHaveAttribute("aria-pressed", "true");
    await expect(usage.getByText("No model requests recorded for this period.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "No briefing runs yet" })).toBeVisible();
  } finally {
    await stop();
    await rm(directory, { recursive: true, force: true });
  }
});
