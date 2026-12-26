import { expect, test as base } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Turn } from "../../shared/contracts/chat.ts";
import { freePort } from "../fixtures/free-port.ts";

type ChatService = {
  url: string;
  questions: string[];
  releaseReply: () => void;
  restart: () => Promise<void>;
};

const test = base.extend<{ service: ChatService }>({
  service: async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), "66-browser-"));
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const questions: string[] = [];
    let child: ChildProcess | undefined;

    async function start(hold: boolean) {
      const worker = spawn(process.execPath, [
        "test/fixtures/chat-worker.ts", join(directory, "pi.sqlite"), String(port), String(hold),
      ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
      child = worker;
      worker.on("message", (message: { question?: string }) => {
        if (message.question) questions.push(message.question);
      });
      await Promise.race([
        once(worker, "message", { signal: AbortSignal.timeout(10_000) }),
        once(worker, "exit").then(([code]) => { throw new Error(`Chat service exited with status ${code}`); }),
      ]);
    }

    async function stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }

    try {
      await start(true);
      await use({
        url,
        questions,
        releaseReply: () => child?.send({ finish: true }),
        restart: async () => {
          await stop();
          await start(false);
        },
      });
    } finally {
      await stop();
      await rm(directory, { recursive: true, force: true });
    }
  },
});

test("renders the shell, streams Markdown, and exports the durable conversation", async ({ page, service }, testInfo) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("Content Security Policy")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(service.url);
  await expect(page).toHaveURL(service.url + "/chat");
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Pittsburgh skyline/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("chat-empty.png");

  const phone = testInfo.project.name === "phone";
  if (phone) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer.getByRole("button", { name: "Routines" })).toBeDisabled();
    await drawer.getByRole("link", { name: "Conversation" }).click();
    await expect(drawer).toBeHidden();
  } else {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeHidden();
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
  }

  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await input.fill("Show streamed reply");
  await send.click();
  await expect(page.getByText("Streaming **Markdown**", { exact: true })).toBeVisible();
  await expect(send).toBeDisabled();
  service.releaseReply();
  await expect(page.locator(".markdown strong")).toHaveText("Markdown");
  await expect(page.locator(".markdown code")).toHaveText("example()");
  await expect(page.locator(".markdown script")).toHaveCount(0);
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  await expect(input).toBeEmpty();
  await expect(page).toHaveScreenshot("chat-complete.png");

  await page.getByRole("button", { name: "Conversation options" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export chat" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("66-chat.json");
  const body = await download.createReadStream();
  let exported = "";
  for await (const chunk of body) exported += chunk;
  expect(JSON.parse(exported).entries.some((entry: { kind: string }) => entry.kind === "pi.user")).toBe(true);
  expect(errors).toEqual([]);
});

test("restores drafts, reconciles an uncertain delivery, and reconnects after restart", async ({ page, service }) => {
  await page.goto(service.url + "/chat");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  const messages = page.getByRole("list", { name: "Conversation" });
  await input.fill("First question");
  await page.reload();
  await expect(input).toHaveValue("First question");

  const attempts: Turn[] = [];
  await page.route("**/api/chat", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    attempts.push(route.request().postDataJSON() as Turn);
    if (attempts.length === 1) {
      const accepted = await route.fetch();
      expect(accepted.status()).toBe(202);
      return route.abort("connectionreset");
    }
    await route.continue();
  });
  await send.click();
  await expect(messages.getByText("Completed reply")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Delivery is uncertain");
  await page.reload();
  await expect(input).toHaveValue("First question");
  await send.click();
  await expect(input).toBeEmpty();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]?.requestId).toBe(attempts[0]?.requestId);
  await expect(messages.getByText("First question")).toHaveCount(1);
  expect(service.questions).toEqual(["First question"]);

  await input.fill("Second question");
  await send.click();
  await expect(messages.getByText("Partial reply")).toBeVisible();
  await input.fill("Unsent draft");
  await expect(send).toBeDisabled();
  let offline = true;
  await page.route("**/api/chat/events", (route) => offline ? route.abort("internetdisconnected") : route.continue());
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Reconnecting");
  await expect(input).toHaveValue("Unsent draft");
  offline = false;
  await expect(messages.getByText("Partial reply")).toBeVisible();

  await setTimeout(1_200);
  await service.restart();
  await expect(page.getByRole("status")).toContainText("interrupted by a restart");
  await expect(messages.getByText("Partial reply")).toHaveCount(1);
  await expect(messages.getByText("Incomplete reply")).toBeVisible();
  await expect(input).toHaveValue("Unsent draft");
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page.reload();
  await expect(input).toBeEmpty();
  await input.fill("Continue after restart");
  await send.click();
  await expect(messages.getByText("Completed reply")).toHaveCount(2);
});

test("protects the shell and serves direct routes without falling back for API and assets", async ({ page, service }) => {
  expect((await fetch(service.url + "/chat")).status).toBe(401);
  const response = await page.goto(service.url + "/chat");
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-security-policy"]).toContain("img-src 'self'; font-src 'self'");
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();

  const headers = { authorization: "Basic " + Buffer.from("owner:synthetic-owner-token").toString("base64") };
  for (const path of ["/api/unknown", "/assets/missing.js", "/chat/new"]) {
    const missing = await fetch(service.url + path, { headers });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
  }
  const health = await fetch(service.url + "/healthz");
  expect(await health.json()).toEqual({ status: "ok" });
});
