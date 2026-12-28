import { expect } from "@playwright/test";
import { test, testKey } from "./chat-service.ts";
import { setTimeout } from "node:timers/promises";
import type { Turn } from "../../shared/contracts/chat.ts";
import { gmailFixtureReply } from "../fixtures/gmail.ts";
import { nflQuestion, refusedPages } from "../fixtures/nfl-research.ts";
import { releasesUrl, researchFollowup, researchNote, researchQuestion, scheduleExcerpt, scheduleUrl } from "../fixtures/research.ts";
import { changeResearch, disableResearch, enableResearch, makeNodeSkill, matchNodeSkill, nodeSkill, nodeSkillName, removeResearch } from "../fixtures/skill-draft.ts";


test("renders the shell, streams Markdown, and exports the durable conversation", async ({ page, service }, testInfo) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("Content Security Policy")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(service.url);
  await expect(page).toHaveURL(/\/chat\/\d+$/);
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Pittsburgh skyline/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("chat-empty.png");

  const phone = testInfo.project.name === "phone";
  if (phone) {
    const trigger = page.getByRole("button", { name: "Open navigation" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer.getByRole("button", { name: "Close navigation" })).toBeFocused();
    await expect(drawer.getByRole("link", { name: "Routines" })).toHaveAttribute("href", "/routines");
    await expect(drawer.getByRole("link", { name: "New chat" })).toHaveAttribute("href", "/chat/new");
    await expect(drawer.getByRole("link", { name: "Connections" })).toHaveAttribute("href", "/settings/connections");
    const thread = drawer.getByRole("link", { name: "Conversation" });
    await expect(thread).toHaveAttribute("aria-current", "page");
    await expect(drawer).toHaveScreenshot("navigation-drawer.png");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await thread.click();
    await expect(drawer).toBeHidden();
  } else {
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const collapse = sidebar.getByRole("button", { name: "Collapse sidebar" });
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    await expect(sidebar.getByRole("link", { name: "Conversation" })).toHaveAttribute("aria-current", "page");
    await sidebar.getByRole("link", { name: "Connections" }).click();
    await expect(sidebar.getByRole("link", { name: "Connections" })).toHaveAttribute("aria-current", "page");
    await sidebar.getByRole("link", { name: "Conversation" }).click();
    await collapse.focus();
    await page.keyboard.press("Enter");
    await expect(sidebar).toBeHidden();
    await expect(expand).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(collapse).toBeFocused();
  }

  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  const chatMenu = page.getByRole("button", { name: "Chat", exact: true });
  await expect(chatMenu).toHaveAccessibleDescription("Conversation");
  if (phone) await expect(chatMenu.getByText("Conversation", { exact: true })).toBeVisible();
  await expect(send).toBeDisabled();
  const inputHeight = () => input.evaluate((element) => element.getBoundingClientRect().height);
  const oneLineHeight = await inputHeight();
  await input.fill("First draft line\nSecond draft line\nThird draft line");
  await expect.poll(inputHeight).toBeGreaterThan(oneLineHeight);
  await expect(send).toBeEnabled();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect(input).toBeFocused();
  await expect(input).toBeEmpty();
  await expect.poll(inputHeight).toBe(oneLineHeight);
  await expect(send).toBeDisabled();

  await input.fill("Show streamed reply");
  await send.click();
  await expect(page.locator(".markdown strong")).toHaveText("Markdown");
  await expect(page.getByRole("button", { name: "Stop reply" })).toBeEnabled();
  service.releaseReply();
  await expect(page.locator(".markdown strong")).toHaveText("Markdown");
  await expect(page.locator(".markdown code")).toHaveText("example()");
  await expect(page.locator(".markdown script")).toHaveCount(0);
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  await expect(input).toBeEmpty();
  await expect(page).toHaveScreenshot("chat-complete.png");

  await page.getByRole("button", { name: "Conversation options" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export chat" }).click();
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
  await page.route("**/api/conversations/*/turns", async (route) => {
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
  await expect(page.getByRole("status").filter({ hasText: "Delivery is uncertain" })).toBeVisible();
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
  await expect(page.getByRole("button", { name: "Stop reply" })).toBeEnabled();
  let offline = true;
  await page.route("**/api/conversations/*/events", (route) => offline ? route.abort("internetdisconnected") : route.continue());
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting" })).toBeVisible();
  await expect(input).toHaveValue("Unsent draft");
  offline = false;
  await expect(messages.getByText("Partial reply")).toBeVisible();

  await setTimeout(1_200);
  await service.restart();
  await expect(page.getByRole("status").filter({ hasText: "interrupted by a restart" })).toBeVisible();
  await expect(messages.getByText("Partial reply")).toHaveCount(1);
  await expect(messages.getByText("Failed reply")).toBeVisible();
  await expect(input).toHaveValue("Unsent draft");
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page.reload();
  await expect(input).toBeEmpty();
  await input.fill("Continue after restart");
  await send.click();
  await expect(messages.getByText("Completed reply")).toHaveCount(2);
});

const starterQuestion = "Could you explain how sourdough starter works?";

// 66-16, item 4: retry the interrupted input without resending the question or the draft.
test("retries an interrupted reply without adding a user message", async ({ page, service }) => {
  await page.goto(service.url);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const messages = page.getByRole("list", { name: "Conversation" });
  await input.fill(starterQuestion);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(messages.getByText("Starter ferments flour and water.")).toBeVisible();
  await input.fill("What temperature should I keep it at?");
  await service.restart();

  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeEnabled();
  expect(service.questions).toEqual([starterQuestion]);
  await retry.click();
  await expect(messages.getByText("Wild yeast and bacteria feed on flour, producing bubbles and acidity.")).toBeVisible();
  await expect(messages.getByText(starterQuestion, { exact: true })).toHaveCount(1);
  await expect(input).toHaveValue("What temperature should I keep it at?");
  await expect(retry).toHaveCount(0);
  expect(service.questions).toEqual([starterQuestion, starterQuestion]);
});

// 66-16, item 4: the host accepts at most one continue even when requests race and the retry is interrupted.
test("rejects repeated retry requests across a second process kill", async ({ page, service }) => {
  await page.goto(service.url);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const original = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/turns"));
  await input.fill(starterQuestion);
  await page.getByRole("button", { name: "Send message" }).click();
  const { submissionId } = await (await original).json();
  const endpoint = `${page.url().replace("/chat/", "/api/conversations/")}/turns/retry`;
  const attempt = (id = submissionId) => page.request.post(endpoint, {
    headers: { authorization: `Bearer ${testKey}`, origin: service.url }, data: { submissionId: id },
  });
  await expect.poll(() => service.questions.slice()).toEqual([starterQuestion]);
  await service.restart(true);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
  const repeats = await Promise.all([attempt(), attempt()]);
  const [accepted, rejected] = repeats.sort((a, b) => a.status() - b.status());
  expect(accepted.status()).toBe(202);
  expect(rejected.status()).toBe(409);
  const { submissionId: continuationId } = await accepted.json();
  await expect.poll(() => service.questions.slice()).toEqual([starterQuestion, starterQuestion]);

  await service.restart();
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "interrupted by a restart" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  expect((await attempt()).status()).toBe(409);
  expect((await attempt(continuationId)).status()).toBe(409);
  expect(service.questions).toEqual([starterQuestion, starterQuestion]);
});

test("keeps the reader’s place during a reply and returns to the latest message", async ({ page, service }) => {
  await page.goto(service.url);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await input.fill(Array.from({ length: 100 }, (_, index) => `Line ${index + 1}`).join("\n"));
  await send.click();
  await expect(page.getByText("Completed reply", { exact: true })).toBeInViewport();
  await input.fill("Show streamed reply");
  await send.click();
  await expect(page.locator(".markdown strong")).toBeInViewport();

  const pane = page.getByRole("main");
  await pane.evaluate((element) => { element.scrollTop = 0; });
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toBeVisible();
  service.releaseReply();
  await expect(page.locator(".markdown strong")).toHaveText("Markdown");
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBe(0);
  await jump.focus();
  await page.keyboard.press("Enter");
  await expect(jump).toBeHidden();
  await expect(pane).toBeFocused();
  await expect(page.locator(".markdown strong")).toBeInViewport();
});

test("serves the sign-in shell and protects private APIs on direct routes", async ({ page, service }) => {
  expect((await fetch(service.url + "/chat")).status).toBe(200);
  expect((await fetch(service.url + "/api/conversations")).status).toBe(401);
  const response = await page.goto(service.url + "/chat");
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-security-policy"]).toContain("img-src 'self' data:; font-src 'self'");
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();

  const headers = { authorization: "Bearer " + testKey };
  for (const path of ["/api/unknown", "/assets/missing.js", "/chat/unknown/path"]) {
    const missing = await fetch(service.url + path, { headers });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
  }
  const health = await fetch(service.url + "/healthz");
  expect(await health.json()).toEqual({ status: "ok" });

  const newChat = await page.goto(service.url + "/chat/new");
  expect(newChat?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await page.goto(service.url + "/chat/9007199254740991");
  await expect(page.getByRole("heading", { name: "Page unavailable" })).toBeVisible();
});

test("switches addressable conversations with independent drafts, streams, and exports", async ({ page, service }, testInfo) => {
  await page.goto(service.url);
  await expect(page).toHaveURL(/\/chat\/\d+$/);
  const rootUrl = page.url();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const messages = page.getByRole("list", { name: "Conversation" });
  const send = page.getByRole("button", { name: "Send message" });
  const history = page.getByRole("dialog", { name: "Conversations" });

  async function openHistory() {
    await page.getByRole("button", { name: "Chat", exact: true }).click();
  }

  await input.fill("Show streamed reply");
  await send.click();
  await expect(messages.locator(".markdown strong")).toBeVisible();
  await input.fill("Root draft");
  if (testInfo.project.name === "phone") {
    await page.getByRole("banner").getByRole("link", { name: "New chat" }).click();
  } else {
    await openHistory();
    await history.getByRole("link", { name: "New chat" }).click();
  }
  await expect(page).toHaveURL(service.url + "/chat/new");
  await expect(input).toBeEmpty();
  await input.fill("Second conversation");
  await send.click();
  await expect(page).toHaveURL(/\/chat\/\d+$/);
  const secondUrl = page.url();
  expect(secondUrl).not.toBe(rootUrl);
  await expect(messages.getByText("Completed reply")).toBeVisible();
  await expect(messages.getByText("Show streamed reply")).toHaveCount(0);
  await input.fill("Second draft");

  service.releaseReply();
  await openHistory();
  await history.getByRole("link", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(rootUrl);
  await expect(input).toHaveValue("Root draft");
  await expect(messages.locator(".markdown strong")).toHaveText("Markdown");
  await expect(messages.getByText("Second conversation")).toHaveCount(0);

  await openHistory();
  await history.getByRole("link", { name: "Second conversation" }).click();
  await expect(page).toHaveURL(secondUrl);
  await expect(input).toHaveValue("Second draft");
  await page.getByRole("button", { name: "Conversation options" }).click();
  const secondId = secondUrl.split("/").at(-1);
  const exportRequest = page.waitForRequest(`**/api/conversations/${secondId}/export`);
  const exported = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export chat" }).click();
  expect((await exportRequest).headers().authorization).toBe("Bearer " + testKey);
  expect((await exported).suggestedFilename()).toBe("66-chat.json");

  await service.restart();
  await page.goto(secondUrl);
  await expect(messages.getByText("Second conversation")).toBeVisible();
  await expect(input).toHaveValue("Second draft");
  await page.goto(service.url);
  await expect(page).toHaveURL(secondUrl);
});

test.describe("API key sign-in", () => {
  test.use({ saveTestKey: false });

  test("persists a valid key, rejects invalid keys, and removes the key on sign-out", async ({ page, service }) => {
    await page.goto(service.url + "/chat/new");
    const field = page.getByLabel("API key");
    const signIn = page.getByRole("button", { name: "Sign in" });
    await field.fill("incorrect-key");
    await signIn.click();
    await expect(page.getByRole("alert")).toHaveText("The API key was rejected.");
    expect(await page.evaluate(() => localStorage.getItem("66:api-key"))).toBeNull();

    await field.fill(testKey);
    await signIn.click();
    await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
    await expect(page).toHaveURL(service.url + "/chat/new");
    expect(await page.evaluate(() => localStorage.getItem("66:api-key"))).toBe(testKey);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();

    await page.getByRole("button", { name: "Chat", exact: true }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(field).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("66:api-key"))).toBeNull();
    await page.reload();
    await expect(field).toBeVisible();

    await page.evaluate(() => localStorage.setItem("66:api-key", "expired-key"));
    await page.reload();
    await expect(field).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("66:api-key"))).toBeNull();
  });
});

test("connects Google and keeps the Calendar briefing through reload and restart", async ({ page, service }) => {
  await page.goto(service.url);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("dialog", { name: "Conversations" }).getByRole("link", { name: "Connections" }).click();
  await expect(page.getByRole("heading", { name: "Google Calendar" })).toBeVisible();
  const ids = page.getByLabel("Calendar IDs");
  const zone = page.getByLabel("Briefing time zone");
  await ids.fill("slow\nmissing");
  await zone.fill("America/New_York");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status")).toHaveText("Settings saved.");

  await page.route("https://accounts.google.com/o/oauth2/v2/auth?**", async (route) => {
    const consent = new URL(route.request().url()).searchParams;
    expect(consent.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events.readonly");
    expect(consent.get("code_challenge_method")).toBe("S256");
    expect(consent.get("redirect_uri")).toBe(service.url);
    const callback = new URL(consent.get("redirect_uri")!);
    callback.search = new URLSearchParams({ state: consent.get("state")!, code: "fixture-code" }).toString();
    await route.fulfill({ status: 302, headers: { Location: callback.href } });
  });
  await page.getByRole("button", { name: "Connect Google" }).click();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(ids).toHaveValue("slow\nmissing");
  await page.getByRole("button", { name: "66", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Conversations" });
  const issued = page.waitForRequest("**/api/briefings");
  await history.getByRole("button", { name: "Run briefing" }).click();
  const body = (await issued).postDataJSON();
  await expect(page.getByRole("heading", { name: "Morning briefing" })).toBeVisible();
  const threadUrl = page.url();
  await expect(page.getByText("Checking Calendar…")).toBeVisible();
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  const running = page.getByRole("region", { name: "Briefing runs" }).getByRole("listitem");
  await expect(running).toHaveText(/Running/);
  await page.reload();
  await expect(running).toHaveText(/Running/);
  await service.restart();
  await expect(running.getByRole("status")).toContainText(/Partial\s*Calendar incomplete/);
  await running.getByRole("link", { name: /Open result for briefing from/ }).click();
  await expect(page).toHaveURL(`${threadUrl}?briefing=${body.requestId}`);
  await expect(page.getByText("Some calendars couldn’t be checked")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Good morning." })).toBeVisible();
  await expect(page.getByText("Team offsite")).toBeHidden();
  await page.locator(".briefing-source > summary").filter({ hasText: /^Calendar/ }).click();
  await expect(page.getByText("Team offsite")).toBeVisible();
  await expect(page.getByText("All day")).toBeVisible();
  await expect(page.getByText("Next ·", { exact: false })).toContainText("Daily sync");
  await expect(page.getByText("Overlaps another event")).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Daily sync" })).toHaveAttribute(
    "href", "https://calendar.google.com/calendar/event?eid=fixture",
  );
  await expect(page.getByRole("link", { name: "Design review" })).toHaveCount(0);
  await expect(page.getByText("missing · Unavailable")).toBeVisible();

  const retry = await page.request.post(service.url + "/api/briefings", {
    data: body,
    headers: { Authorization: "Bearer " + testKey, Origin: service.url },
  });
  expect(retry.status()).toBe(202);
  const retried = await retry.json();
  expect(retried.status).toBe("completed");
  expect(retried.requestId).toBe(body.requestId);
  expect(threadUrl).toBe(`${service.url}/chat/${retried.conversationId}`);

  await page.goto(service.url + "/settings/connections");
  await ids.fill("empty");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status")).toHaveText("Settings saved.");
  await page.goto(threadUrl);
  await page.getByRole("button", { name: "Run briefing" }).click();
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
  await expect(page.getByText("Earlier briefings", { exact: true })).toBeVisible();
  await expect(page.getByText("Saved summary for 0 calendar events.")).toBeVisible();
  expect(service.questions).toEqual([]);

  const messages = page.getByRole("list", { name: "Conversation" });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await input.fill("What is on the latest calendar?");
  await send.click();
  await expect(messages.getByText("This saved briefing has 0 calendar events.")).toBeVisible();

  await page.getByText("Earlier briefings", { exact: true }).click();
  const earlier = page.locator(".briefing-history > details");
  await earlier.locator("summary").first().click();
  await expect(earlier.getByText("Saved summary for 3 calendar events.")).toBeVisible();
  expect((await page.request.get(service.url + "/api/activity")).status()).toBe(401);
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  const activity = page.getByRole("region", { name: "Briefing runs" }).getByRole("listitem");
  await expect(activity).toHaveCount(2);
  await expect(activity.nth(0)).toContainText("Manual");
  await expect(activity.nth(0)).toContainText(/Partial\s*Gmail unavailable/);
  await expect(activity.nth(1)).toContainText(/Partial\s*Calendar incomplete/);
  await activity.nth(1).getByRole("link", { name: /Open result for briefing from/ }).click();
  await expect(page).toHaveURL(`${threadUrl}?briefing=${body.requestId}`);
  await page.reload();
  await expect(page.locator("article.briefing-result")).toContainText("Saved summary for 3 calendar events.");
  await input.fill("What is on the calendar in this briefing?");
  await send.click();
  await expect(messages.getByText("This saved briefing has 3 calendar events.")).toBeVisible();
  await input.fill("Do those events overlap?");
  await send.click();
  await expect(messages.getByText("Daily sync overlaps Design review.")).toBeVisible();
  await expect(messages.getByText("What is on the calendar in this briefing?", { exact: true })).toBeVisible();
  await expect(messages.getByText("savedBriefing", { exact: false })).toHaveCount(0);
  await expect(messages.getByText("Briefing ·", { exact: false })).toHaveCount(3);
  await page.reload();
  await expect(messages.getByText("Daily sync overlaps Design review.")).toBeVisible();
});

test("briefs Calendar, Gmail, and GitHub and generates an editable reply only on request", async ({ page, service }) => {
  await page.goto(service.url + "/settings/connections");
  const calendar = page.getByRole("region", { name: "Google Calendar" });
  const gmail = page.getByRole("region", { name: "Gmail" });
  await page.getByLabel("Briefing time zone").fill("America/New_York");
  await calendar.getByRole("button", { name: "Save settings" }).click();
  await expect(calendar.getByRole("status")).toHaveText("Settings saved.");

  await page.route("https://accounts.google.com/o/oauth2/v2/auth?**", async (route) => {
    const consent = new URL(route.request().url()).searchParams;
    const isGmail = consent.get("scope") === "https://www.googleapis.com/auth/gmail.readonly";
    if (!isGmail) expect(consent.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events.readonly");
    const target = new URL(consent.get("redirect_uri")!);
    target.search = new URLSearchParams({
      state: consent.get("state")!, code: isGmail ? "fixture-gmail-code" : "fixture-code",
    }).toString();
    await route.fulfill({ status: 302, headers: { Location: target.href } });
  });
  await calendar.getByRole("button", { name: "Connect Google" }).click();
  await expect(calendar.getByText("Connected", { exact: true })).toBeVisible();
  await gmail.getByRole("button", { name: "Connect Gmail" }).click();
  await expect(gmail.getByText("Connected", { exact: true })).toBeVisible();
  await expect(calendar.getByText("Connected", { exact: true })).toBeVisible();

  await gmail.getByLabel("Gmail search query").fill("in:inbox is:unread");
  await gmail.getByRole("button", { name: "Save Gmail search" }).click();
  await expect(gmail.getByRole("status")).toHaveText("Gmail search saved.");
  const github = page.getByRole("region", { name: "GitHub" });
  await github.getByLabel("GitHub username").fill("owner");
  await github.getByLabel("Review teams (optional)").fill("owner/front-end");
  await github.getByRole("button", { name: "Save GitHub settings" }).click();
  await expect(github.getByRole("status")).toHaveText("GitHub settings saved.");
  await page.getByRole("button", { name: "66", exact: true }).click();
  await page.getByRole("dialog", { name: "Conversations" }).getByRole("button", { name: "Run briefing" }).click();
  await expect(page.getByRole("heading", { name: "Morning briefing" })).toBeVisible();
  const sources = page.locator("article.briefing-result .briefing-source");
  await expect(sources).toHaveCount(3);
  await expect(page.locator("article.briefing-result .briefing-source[open]")).toHaveCount(0);
  await expect(page.getByText("Saved summary for 3 calendar events.")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("chat-briefing.png");
  for (const source of ["Calendar", "Gmail", "GitHub"]) {
    await sources.locator("> summary").filter({ hasText: new RegExp(`^${source}`) }).click();
  }
  await expect(page.getByRole("link", { name: "Daily sync" })).toBeVisible();
  const candidate = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Walkthrough planning" }) });
  await expect(candidate.getByRole("link")).toHaveAttribute("href", "https://mail.google.com/mail/u/reviewer%40example.test/#all/thread001");
  await expect(page.getByText("2 candidates", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review the navigation update" })).toHaveAttribute("href", "https://github.com/owner/app/pull/7");
  await expect(page.getByText("Requested from you", { exact: true })).toBeVisible();
  await expect(page.getByText("Team request · owner/front-end", { exact: true })).toBeVisible();
  await expect(page.getByText("owner/missing · Unavailable · Repository access unavailable")).toBeVisible();
  await expect(page.getByText("1 of 2 discovered repositories fully checked")).toBeVisible();
  await expect(page.getByText("Requested from another person", { exact: true })).toHaveCount(0);
  expect(service.questions).toEqual([]);

  await candidate.getByText("Reply suggestion", { exact: true }).click();
  await expect(candidate.getByText(/full profile and saved memories/)).toBeVisible();
  await candidate.getByRole("button", { name: "Generate reply suggestion" }).click();
  const suggestion = candidate.getByLabel("Suggested reply");
  await expect(suggestion).toHaveValue(gmailFixtureReply);
  await suggestion.fill("Thanks. Tuesday works for me.");
  await expect(suggestion).toHaveValue("Thanks. Tuesday works for me.");
  expect(service.questions).toHaveLength(1);

  await page.getByRole("banner").getByRole("link", { name: "New chat" }).click();
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Check my calendar for today.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("link", { name: "Daily sync" })).toHaveAttribute(
    "href", "https://calendar.google.com/calendar/event?eid=fixture",
  );
});

test("previews, saves, enables and pauses the morning briefing schedule", async ({ page, service }) => {
  await page.goto(service.url + "/activity");
  await page.getByRole("link", { name: "Routines", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: /Morning briefing/ }).click();
  await expect(page.getByRole("heading", { name: "Morning briefing" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Monday" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Sunday" })).not.toBeChecked();
  await page.getByRole("button", { name: "Run once" }).click();
  await expect(page.getByRole("heading", { name: "Morning briefing" })).toBeVisible();
  await expect(page.getByText("Saved summary for 0 calendar events.")).toBeVisible();

  await page.getByRole("link", { name: "Routines", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: /Morning briefing/ }).click();
  const enable = page.getByRole("button", { name: "Enable schedule" });
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText("Schedule saved.")).toBeVisible();
  await expect(enable).toBeDisabled();
  await page.getByRole("link", { name: "Edit connections and time zone" }).click();
  await page.getByLabel("Briefing time zone").fill("America/New_York");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.", { exact: true })).toBeVisible();
  await page.getByLabel("GitHub username").fill("owner");
  await page.getByRole("button", { name: "Save GitHub settings" }).click();
  await expect(page.getByText("GitHub settings saved.")).toBeVisible();

  await page.getByRole("link", { name: "Routines", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: /Morning briefing/ }).click();
  const upcoming = page.getByRole("region", { name: "Upcoming dates" });
  await expect(upcoming.locator("time").first()).toHaveAttribute("datetime", "2026-03-09T12:00:00Z");
  await enable.click();
  await expect(page.getByText("Schedule enabled.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open conversation" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Current schedule" }).locator("time"))
    .toHaveAttribute("datetime", "2026-03-09T12:00:00Z");

  await page.getByLabel(/Local time/).fill("09:30");
  await expect(upcoming.locator("time").first()).toHaveAttribute("datetime", "2026-03-09T13:30:00Z");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("region", { name: "Current schedule" }).locator("time"))
    .toHaveAttribute("datetime", "2026-03-09T13:30:00Z");
  await page.getByRole("button", { name: "Pause schedule" }).click();
  await expect(page.getByText("Schedule paused.")).toBeVisible();
  await service.restart();
  await page.reload();
  await expect(page.getByRole("region", { name: "Current schedule" })).toContainText("No scheduled run");
  await expect(page.getByRole("link", { name: "Open conversation" })).toBeVisible();
  await page.getByRole("button", { name: "Resume schedule" }).click();
  await expect(page.getByText("Schedule enabled.")).toBeVisible();

  await page.getByRole("link", { name: "Activity", exact: true }).click();
  service.setBriefingTime("2026-03-10T14:00:00Z");
  const activity = page.getByRole("region", { name: "Briefing runs" }).getByRole("listitem");
  await expect(activity).toHaveCount(3);
  await expect(activity.nth(0)).toContainText("Scheduled");
  await expect(activity.nth(0)).toContainText("Started");
  await expect(activity.nth(1)).toContainText(/Skipped\s*Outside catch-up window/);
  await expect(activity.nth(1).getByRole("link")).toHaveCount(0);
  await expect(activity.nth(2)).toContainText("Manual");
  await activity.nth(0).getByRole("link", { name: /Open result/ }).click();
  await expect(page.locator("article.briefing-result")).toContainText("Saved summary for 0 calendar events.");
});

test("creates and enables multiple routines that deliver separately after restart", async ({ page, service }) => {
  await page.goto(service.url + "/settings/connections");
  await page.getByLabel("GitHub username").fill("owner");
  await page.getByRole("button", { name: "Save GitHub settings" }).click();
  await expect(page.getByText("GitHub settings saved.")).toBeVisible();
  await page.getByRole("link", { name: "Routines", exact: true }).click();
  for (const name of ["Calendar review", "Weekend agenda"]) {
    await page.getByRole("button", { name: "New routine" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Time zone", { exact: true }).fill("Europe/London");
    await page.getByRole("checkbox", { name: "Gmail" }).uncheck();
    if (name === "Calendar review") await page.getByRole("checkbox", { name: "Calendar" }).uncheck();
    await page.getByRole("button", { name: "Save routine" }).click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Current schedule" })).toContainText("Europe/London");
    await page.getByRole("button", { name: "Resume schedule" }).click();
    await expect(page.getByText("Schedule enabled.")).toBeVisible();
    await page.getByRole("button", { name: "Run once" }).click();
    await expect(page).toHaveURL(/\/chat\/\d+$/);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.getByText("Saved summary for 0 calendar events.")).toBeVisible();
    await expect(page.locator(".briefing-source")).toHaveCount(name === "Calendar review" ? 1 : 2);
    await page.getByRole("link", { name: "Routines", exact: true }).click();
  }
  const cards = page.getByRole("main").getByRole("link");
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toContainText("Morning briefing");
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await service.restart();
  service.setBriefingTime("2026-03-09T08:15:00Z");
  const rows = page.getByRole("region", { name: "Briefing runs" }).getByRole("listitem");
  await expect(rows).toHaveCount(4);
  const scheduled = rows.filter({ hasText: "Scheduled" });
  await expect(scheduled).toHaveCount(2);
  const calendarRun = scheduled.filter({ hasText: "Calendar review" }).getByRole("link");
  const weekendRun = scheduled.filter({ hasText: "Weekend agenda" }).getByRole("link");
  const calendarLink = await calendarRun.getAttribute("href");
  const weekendLink = await weekendRun.getAttribute("href");
  expect(calendarLink?.split("?")[0]).not.toEqual(weekendLink?.split("?")[0]);
  await calendarRun.click();
  await expect(page.getByRole("heading", { name: "Calendar review", exact: true })).toBeVisible();
});

test("drafts a routine in Chat and restores the edited preview after a restart", async ({ page, service }) => {
  await page.goto(service.url + "/chat/new");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Draft a weekday briefing called Review queue at 8 AM with GitHub only.");
  await page.getByRole("button", { name: "Send message" }).click();

  const card = page.getByRole("region", { name: "Routine draft" });
  await expect(card.getByRole("heading", { name: "Review queue" })).toBeVisible();
  await expect(card).toContainText("08:00");
  await expect(card.getByText("GitHub", { exact: true })).toBeVisible();
  await expect(card.locator("time")).toHaveCount(3);

  await card.getByRole("button", { name: "Edit draft" }).click();
  await card.getByLabel("Name", { exact: true }).fill("Weekly reviews");
  await card.getByLabel("Local time").fill("09:30");
  await card.getByLabel("Time zone").fill("Europe/Nowhere");
  await card.getByRole("button", { name: "Update preview" }).click();
  await expect(card.getByRole("alert")).toContainText("valid time zone");
  await card.getByLabel("Time zone").fill("Europe/London");
  await card.getByRole("checkbox", { name: "Tuesday" }).uncheck();
  await card.getByRole("checkbox", { name: "Calendar" }).check();
  const saving = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("/routine-drafts/"));
  await card.getByRole("button", { name: "Update preview" }).click();
  const request = await saving;
  await expect(card.getByRole("heading", { name: "Weekly reviews" })).toBeVisible();
  await expect(card).toContainText("Mon, Wed, Thu, Fri");
  await expect(card).toContainText("Calendar, GitHub");
  await expect(card.locator("time").first()).toHaveAttribute("datetime", "2026-03-09T09:30:00Z");

  const headers = { Authorization: "Bearer " + testKey, Origin: service.url };
  const stale = await page.request.post(request.url(), { headers, data: request.postDataJSON() });
  expect(stale.status()).toBe(409);
  const ids = await (await page.request.get(service.url + "/api/conversations", { headers })).json();
  const otherThread = request.url().replace(/conversations\/\d+\//, `conversations/${ids.rootId}/`);
  expect((await page.request.get(otherThread, { headers })).status()).toBe(404);
  await service.restart();
  await page.reload();
  await expect(card.getByRole("heading", { name: "Weekly reviews" })).toBeVisible();
  await expect(card.locator("time").first()).toHaveAttribute("datetime", "2026-03-09T09:30:00Z");
  await page.getByRole("link", { name: "Routines", exact: true }).click();
  await expect(page.getByRole("main").getByRole("link")).toHaveCount(1);
  await expect(page.getByRole("main").getByRole("link", { name: /Morning briefing/ })).toBeVisible();
});


test("discovers official web sources and persists the edited list in a web-only draft", async ({ page, service }) => {
  await page.goto(service.url + "/chat/new");
  await page.getByRole("textbox", { name: "Message", exact: true })
    .fill("Find official Node.js release notes for a Friday briefing at 8 AM.");
  await page.getByRole("button", { name: "Send message" }).click();

  const card = page.getByRole("region", { name: "Routine draft" });
  await expect(card.getByRole("heading", { name: "Node releases" })).toBeVisible();
  await expect(card).toContainText("Summarize new Node.js releases.");
  await expect(card.getByRole("link", { name: "https://nodejs.org/en/blog/release" })).toBeVisible();
  await expect(card.getByText("Readable", { exact: true })).toBeVisible();

  await card.getByRole("button", { name: "Edit draft" }).click();
  await card.getByRole("button", { name: "Add web source" }).click();
  await card.getByLabel("Web source 2", { exact: true }).fill("https://nodejs.org/en/about/releases.pdf");
  await card.getByRole("button", { name: "Remove web source 1" }).click();
  await card.getByRole("button", { name: "Update preview" }).click();
  await expect(card.getByRole("link", { name: "https://nodejs.org/en/about/releases.pdf" })).toBeVisible();
  await expect(card.getByText("Unsupported content")).toBeVisible();
  await expect(card.getByRole("button", { name: "Create and enable" })).toBeDisabled();
  await expect(card.getByRole("link", { name: "https://nodejs.org/en/blog/release" })).toHaveCount(0);

  await service.restart();
  await page.reload();
  await expect(card.getByRole("link", { name: "https://nodejs.org/en/about/releases.pdf" })).toBeVisible();
  await expect(card.getByText("Unsupported content")).toBeVisible();
  await expect(card.getByRole("button", { name: "Create and enable" })).toBeDisabled();
  await card.getByRole("button", { name: "Save paused" }).click();
  await expect(card.getByText("Routine saved.", { exact: true })).toBeVisible();
  await page.reload();
  await card.getByRole("link", { name: "Open routine" }).click();
  await expect(page.getByRole("region", { name: "Current schedule" })).toContainText("Paused");
  service.setBriefingTime("2026-03-13T08:20:00Z");
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No briefing runs yet" })).toBeVisible();
});

test("confirms one Chat draft and schedules only its approved web sources after restart", async ({ page, service }) => {
  await page.goto(service.url + "/chat/new");
  await page.getByRole("textbox", { name: "Message", exact: true })
    .fill("Find official Node.js release notes for a Friday briefing at 8 AM.");
  await page.getByRole("button", { name: "Send message" }).click();

  const card = page.getByRole("region", { name: "Routine draft" });
  await expect(card.getByRole("heading", { name: "Node releases" })).toBeVisible();
  await card.getByRole("button", { name: "Edit draft" }).click();
  await card.getByLabel("Time zone").fill("UTC");
  await card.getByLabel("What to report").fill("Report changes to the release timetable.");
  await card.getByLabel("Web source 1", { exact: true }).fill("https://nodejs.org/en/about/previous-releases");
  await card.getByRole("button", { name: "Add web source" }).click();
  await card.getByLabel("Web source 2", { exact: true }).fill("https://nodejs.org/en/about/releases");
  const updating = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("/routine-drafts/"));
  await card.getByRole("button", { name: "Update preview" }).click();
  const draftUrl = (await updating).url();
  await expect(card.getByText("Readable", { exact: true })).toHaveCount(1);
  await expect(card.getByText("Couldn’t reach", { exact: true })).toHaveCount(1);

  const headers = { Authorization: "Bearer " + testKey, Origin: service.url };
  const stale = await page.request.post(draftUrl + "/confirm", {
    headers, data: { revision: 0, version: "0".repeat(64), enable: true },
  });
  expect(stale.status()).toBe(409);
  const savedBeforeConfirm = await (await page.request.get(service.url + "/api/routines", { headers })).json();
  expect(savedBeforeConfirm).toHaveLength(1);
  const threadsBeforeConfirm = await (await page.request.get(service.url + "/api/conversations", { headers })).json();
  expect(threadsBeforeConfirm.conversations).not.toContainEqual(expect.objectContaining({ title: "Node releases" }));

  const confirming = page.waitForRequest((request) => request.url().endsWith("/confirm") && request.method() === "POST");
  await card.getByRole("button", { name: "Create and enable" }).click();
  const request = await confirming;
  await expect(card.getByText("Routine enabled.", { exact: true })).toBeVisible();
  const duplicate = await page.request.post(request.url(), { headers, data: request.postDataJSON() });
  expect(duplicate.ok()).toBe(true);
  const saved = await duplicate.json();
  expect(saved.webSources.map(({ url }: { url: string }) => url)).toEqual([
    "https://nodejs.org/en/about/previous-releases", "https://nodejs.org/en/about/releases",
  ]);

  await service.restart();
  service.setBriefingTime("2026-03-13T08:20:00Z");
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  const rows = page.getByRole("region", { name: "Briefing runs" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Node releases");
  await expect(rows).toContainText("Scheduled");
  await expect(rows).toContainText(/Partial\s*Web sources incomplete/);
  await rows.getByRole("link", { name: /Open result/ }).click();
  await expect(page.getByText(/Web report: Report changes to the release timetable\. Approved release timetable/)).toBeVisible();
  await expect(page.getByText(/Content from the original source/)).toHaveCount(0);
  await page.locator(".briefing-source > summary").filter({ hasText: "Web sources" }).click();
  await expect(page.getByRole("link", { name: "https://nodejs.org/en/about/previous-releases" })).toBeVisible();
  await expect(page.getByText("Couldn’t reach this source")).toBeVisible();
});


test("approved skills plan: offer, start, and follow up on public research from chat", async ({ page, service }, testInfo) => {
  const phone = testInfo.project.name === "phone";
  await page.goto(service.url);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await input.fill(researchQuestion);
  await send.click();
  const card = page.getByRole("region", { name: "Deep research" });
  await expect(card.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await expect(card.getByText(researchQuestion, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: `Deep research: ${researchQuestion}` })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath("offer.png") });
  await card.getByRole("button", { name: "Start", exact: true }).click();
  await expect(card.getByRole("status")).toHaveText("Reading for usable source 1 of 12");
  await expect(card.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
  await input.fill("While that runs, what did I ask you to research?");
  await expect(send).toBeEnabled();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page.reload();
  await expect(card.getByRole("status")).toHaveText("Reading for usable source 1 of 12");
  await expect(card.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath("running.png") });
  if (phone) await page.getByRole("button", { name: "Open navigation" }).click();
  const recent = phone ? page.getByRole("dialog", { name: "Navigation" }).getByRole("navigation", { name: "Recent chats" })
    : page.getByRole("complementary", { name: "Sidebar" }).getByRole("navigation", { name: "Recent chats" });
  await expect(recent.getByRole("link", { name: `Deep research: ${researchQuestion}` })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("recent.png") });
  if (phone) await page.getByRole("button", { name: "Close navigation" }).click();
  service.releaseResearch();
  await expect(card).toContainText("Node.js 24 is an LTS release supported through April 30, 2028.");
  await card.getByText("Research scope", { exact: true }).click();
  await expect(card.getByText("Node.js 24’s support schedule", { exact: true })).toBeVisible();
  await expect(card.getByText(researchNote, { exact: true })).toBeVisible();
  await expect(card.getByText(scheduleExcerpt, { exact: true })).toHaveCount(0);
  const passageRequest = page.waitForRequest((request) => request.url().includes("/evidence/"));
  await card.getByText(/Read passage · Node.js release schedule/).click();
  expect((await passageRequest).method()).toBe("GET");
  await expect(card.getByText(scheduleExcerpt, { exact: true })).toBeVisible();
  await card.getByText(/Read passage · Node.js release schedule/).click();
  await page.screenshot({ path: testInfo.outputPath("result.png") });
  await card.getByText("Read here").click();
  await expect(card.getByRole("link", { name: "Node.js release schedule" })).toHaveAttribute("href", scheduleUrl);
  await card.getByText("Read here").click();
  await input.fill("How long is it supported?");
  await send.click();
  await expect(page.getByRole("link", { name: "April 30, 2028" })).toHaveAttribute("href", scheduleUrl);
  await card.getByRole("link", { name: "Open report" }).click();
  const report = page.getByRole("region", { name: "Research report", exact: true });
  await expect(report.getByRole("link", { name: "1", exact: true })).toHaveAttribute("href", scheduleUrl);
  await expect(report.getByRole("link", { name: "Node.js release schedule" })).toHaveAttribute("href", scheduleUrl);
  await expect(page.getByRole("list", { name: "Conversation", exact: true }).getByRole("listitem").filter({ hasText: researchQuestion })).toHaveCount(1);
  await expect(page.getByText(/Look for replacement sources|Coverage: /)).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Conversation", exact: true }).locator(":scope > li")).toHaveCount(2);
  await expect(report.getByText(releasesUrl)).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("report-folded.png") });
  await report.getByText("1 unread page across 1 site", { exact: true }).click();
  await expect(report.getByText(releasesUrl)).toBeVisible();
  await expect(report.getByText("Could not reach the page", { exact: true })).toBeVisible();
  await expect(report.locator(`a[href="${releasesUrl}"]`)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("report.png") });
  await input.fill(researchFollowup);
  await send.click();
  const answer = page.getByRole("region", { name: "Research follow-up", exact: true });
  await expect(answer).toContainText("Maintenance support begins on October 20, 2026.");
  await expect(answer.getByRole("link", { name: "1", exact: true })).toHaveAttribute("href", scheduleUrl);
  await page.screenshot({ path: testInfo.outputPath("follow-up.png") });
});

test("66-14: NFL rankings render as three tables with titled sources and one folded list by site", async ({ page, service }, testInfo) => {
  await page.goto(service.url);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(nflQuestion);
  await page.getByRole("button", { name: "Send message" }).click();
  const card = page.getByRole("region", { name: "Deep research" });
  await card.getByRole("button", { name: "Start", exact: true }).click();
  await card.getByRole("link", { name: "Open report" }).click();
  const report = page.getByRole("region", { name: "Research report", exact: true });
  await expect(report.getByText(/2026 NFL regular season, ranked by season yards as of December 27/)).toBeVisible();
  await expect(report.getByRole("table")).toHaveCount(3);
  await expect(report.getByRole("row", { name: /Jordan Love 4,147/ })).toBeVisible();
  await expect(report.getByRole("row", { name: /Jaxon Smith-Njigba 1,734/ })).toBeVisible();
  await expect(report.getByRole("row", { name: /James Cook 1,497/ })).toBeVisible();
  await expect(report.getByRole("heading", { name: "Gaps and limits" })).toBeVisible();
  await expect(report.getByRole("link", { name: "2026 NFL passing stats - Players | NFL.com" })).toBeVisible();
  const coverage = report.getByRole("region", { name: "What 66 couldn’t cover" });
  await expect(coverage.getByText(refusedPages[0]!, { exact: false })).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  await report.getByRole("heading", { name: "Research report", exact: true }).evaluate((heading) => heading.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: testInfo.outputPath("nfl-report.png") });
  await report.getByRole("heading", { name: "Running backs", exact: true }).evaluate((heading) => heading.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: testInfo.outputPath("nfl-rushing-and-sources.png") });
  await coverage.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("nfl-unread-folded.png") });
  await coverage.getByText("5 unread pages across 2 sites", { exact: true }).click();
  await expect(coverage.getByText("pro-football-reference.com", { exact: true })).toBeVisible();
  await expect(coverage.getByText("apnews.com", { exact: true })).toBeVisible();
  await expect(coverage.getByText("Site blocks automated reading", { exact: true })).toHaveCount(2);
  await coverage.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("nfl-unread.png") });
  await coverage.getByText("5 unread pages across 2 sites", { exact: true }).click();
  await expect(coverage.getByText(refusedPages[0]!, { exact: false })).toBeHidden();
});

test("research previews preserve a stale editor and reject legacy or stale approvals", async ({ page, context, request, service }) => {
  await page.goto(service.url);
  const response = page.waitForResponse((response) => /\/skill-offers\/\d+$/.test(response.url()) && response.request().method() === "GET");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(researchQuestion);
  await page.getByRole("button", { name: "Send message" }).click();
  const offer = (await response).url();
  const headers = { Authorization: `Bearer ${testKey}`, Origin: service.url };
  const old = await request.post(`${offer}/start`, { headers });
  expect(old.status()).toBe(409);
  const card = page.getByRole("region", { name: "Deep research" });
  await card.getByRole("button", { name: "Edit preview" }).click();
  await card.getByRole("textbox", { name: "Public brief" }).fill("My unsaved research scope");
  const other = await context.newPage();
  try {
    await other.goto(page.url());
    const second = other.getByRole("region", { name: "Deep research" });
    await second.getByRole("button", { name: "Edit preview" }).click();
    await second.getByRole("textbox", { name: "Public searches, one per line" }).fill("Node.js 24 release schedule and dates");
    await second.getByRole("button", { name: "Save preview" }).click();
    await expect(second.getByText("Node.js 24 release schedule and dates", { exact: true })).toBeVisible();
    const stale = await request.post(`${offer}/start`, { headers, data: { revision: 1 } });
    expect(stale.status()).toBe(409);
    await page.bringToFront();
    await expect(card.getByText("Node.js 24 release schedule and dates", { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(card.getByRole("button", { name: "Save preview" })).toBeDisabled();
    await expect(card.getByRole("textbox", { name: "Public brief" })).toHaveValue("My unsaved research scope");
  } finally { await other.close(); }
});

test("Settings saves About you across reloads and leaves Connections one click away", async ({ page, service }, testInfo) => {
  const phone = testInfo.project.name === "phone";
  const navigation = phone ? page.getByRole("dialog", { name: "Navigation" }) : page.getByRole("complementary", { name: "Sidebar" });
  const openNavigation = page.getByRole("button", { name: "Open navigation" });
  await page.goto(service.url);
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  if (phone) await openNavigation.click();
  const settings = navigation.getByRole("link", { name: "Settings" });
  await expect(settings).toHaveAttribute("href", "/settings");
  await settings.click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await expect(page.getByRole("heading", { name: "About you" })).toBeVisible();
  const profile = page.getByRole("textbox", { name: "Your profile" });
  await expect(profile).toHaveValue("");
  await expect(page.getByText("0 / 4,000 characters")).toBeVisible();
  await profile.fill("Write short notes.");
  await expect(page.getByText("18 / 4,000 characters")).toBeVisible();
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Profile saved." })).toBeVisible();
  await page.reload();
  await expect(profile).toHaveValue("Write short notes.");
  if (phone) await openNavigation.click();
  await expect(settings).toHaveAttribute("aria-current", "page");
  await navigation.getByRole("link", { name: "Connections" }).click();
  await expect(page).toHaveURL(/\/settings\/connections$/);
  await expect(page.getByRole("heading", { name: "Connections" })).toBeVisible();
});

test("approved skills plan: edit and save a chat draft, then get an offer on the next message", async ({ page, service }, testInfo) => {
  await page.goto(service.url);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await input.fill(makeNodeSkill);
  await send.click();
  const card = page.getByRole("region", { name: "Skill draft", exact: true });
  await expect(card.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(nodeSkill.name);
  await expect(card.getByRole("textbox", { name: "Instructions", exact: true })).toHaveValue(nodeSkill.instructions);
  await card.getByRole("textbox", { name: "Name", exact: true }).fill(nodeSkillName);
  await card.getByRole("textbox", { name: "When to offer it" }).fill("When I ask for breaking changes in Node.js releases.");
  await card.getByText("Abilities and limits", { exact: true }).click();
  await expect(card.getByRole("checkbox", { name: "Read public pages" })).toBeChecked();
  await card.getByRole("checkbox", { name: "Search the public web" }).check();
  const pages = card.getByRole("spinbutton", { name: /^Usable pages/ });
  await card.getByText("Limits per run", { exact: true }).evaluate((legend) => legend.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: testInfo.outputPath("skill-limits.png") });
  const save = card.getByRole("button", { name: "Save", exact: true });
  await pages.fill("13");
  await expect(card.getByRole("alert")).toHaveText("Usable pages can’t exceed 12 per run.");
  await expect(save).toBeDisabled();
  await pages.fill("5");
  await save.click();
  await expect(card.getByRole("status")).toHaveText("Saved and available in chat.");
  await expect(save).toHaveCount(0);
  await input.fill(matchNodeSkill);
  await send.click();
  const offer = page.getByRole("region", { name: nodeSkillName, exact: true });
  await expect(offer.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await page.reload();
  await expect(card.getByRole("status")).toHaveText("Saved and available in chat.");
  await expect(offer.getByRole("button", { name: "Start", exact: true })).toBeVisible();
});

test("approved skills plan: a stale chat draft reloads without overwriting a newer change", async ({ page, service }) => {
  await page.goto(service.url);
  const ask = async (question: string) => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(question);
    await page.getByRole("button", { name: "Send message" }).click();
  };
  const cards = page.getByRole("region", { name: "Skill draft", exact: true });
  await ask(disableResearch);
  const old = cards.filter({ has: page.getByRole("heading", { name: "Turn off skill" }) });
  await expect(old.getByText("Deep research", { exact: true })).toBeVisible();
  await ask(changeResearch);
  const update = cards.filter({ has: page.getByRole("heading", { name: "Change skill" }) });
  await update.getByText("Abilities and limits", { exact: true }).click();
  await expect(update.getByRole("spinbutton", { name: /^Usable pages/ })).toHaveValue("5");
  await update.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cards.getByText("Changes saved.")).toBeVisible();
  await old.getByRole("button", { name: "Save", exact: true }).click();
  await expect(old.getByRole("alert")).toHaveText("This skill changed. Reload the draft before continuing.");
  await old.getByRole("button", { name: "Reload draft" }).click();
  await expect(old.getByRole("status")).toContainText("Ask 66 for a fresh draft");
  await expect(old.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await ask(disableResearch);
  await cards.last().getByRole("button", { name: "Save", exact: true }).click();
  await expect(cards.last().getByRole("status")).toHaveText("Turned off. 66 won’t offer it in chat.");
  await ask(enableResearch);
  await cards.last().getByRole("button", { name: "Save", exact: true }).click();
  await expect(cards.last().getByRole("status")).toHaveText("Turned on. 66 can offer it in chat.");
  await ask(removeResearch);
  await cards.last().getByRole("button", { name: "Save", exact: true }).click();
  await expect(cards.last().getByRole("status")).toHaveText("Removed from your skills.");
});

test("stops a live reply and keeps a correction ready to send", async ({ page, service }) => {
  await page.goto(service.url);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Second question");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Partial reply")).toBeVisible();
  await expect(page.getByText("Writing reply")).toBeVisible();
  await input.fill("Only the short version");
  await page.getByRole("button", { name: "Stop reply" }).click();
  await expect(page.getByText("Reply stopped.")).toBeVisible();
  await expect(page.getByText("Writing reply")).toHaveCount(0);
  await expect(input).toHaveValue("Only the short version");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Completed reply")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Completed reply")).toBeVisible();
  expect(service.questions).toEqual(["Second question", "Only the short version"]);
});

test("saves a memory across reloads and forgets it after confirmation", async ({ page, service }) => {
  await page.goto(service.url);
  await page.getByRole("button", { name: "Conversation options" }).click();
  await page.getByRole("link", { name: "Saved memories" }).click();
  const memory = "Use local time in meeting invitations.";
  await page.getByRole("textbox", { name: "New memory" }).fill(memory);
  await page.getByRole("button", { name: "Save memory" }).click();
  await expect(page.getByText("Memory saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(memory, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Forget", exact: true }).click();
  await page.getByRole("button", { name: "Confirm forget" }).click();
  await expect(page.getByText("Memory forgotten.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "New memory" })).toBeVisible();
  await expect(page.getByText(memory, { exact: true })).toHaveCount(0);
});

test.describe("Multimodal chat", () => {
  test.use({ multimodal: true });
  test("uses high effort for one reply and resumes automatic reasoning after reload", async ({ page, service }) => {
    await page.goto(service.url);
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const send = page.getByRole("button", { name: "Send message" });
    const effort = page.getByRole("button", { name: "Think harder" });
    await effort.click();
    await input.fill("Show streamed reply");
    await send.click();
    await expect(page.getByRole("status").getByText("Deep", { exact: true })).toBeVisible();
    await expect(effort).toHaveText("Auto");
    await page.reload();
    await expect(page.getByRole("status").getByText("Deep", { exact: true })).toBeVisible();
    service.releaseReply();
    await expect(page.locator(".markdown code")).toHaveText("example()");
    await input.fill("Second question");
    await send.click();
    await expect(page.getByText("Standard", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Stop reply" }).click();
    await expect(page.getByText("Standard", { exact: true })).toHaveCount(0);
  });

  test("shows live source and effort changes separately from the next draft", async ({ page, service }, testInfo) => {
    await page.addInitScript(() => {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).endsWith("/events")) return original(url, options);
        const stream = new ReadableStream({
          start(controller) {
            const send = (event: string, data: unknown) =>
              controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            send("transcript", { messages: [{ id: 1, role: "user", text: "Check my day", incomplete: false }], earlier: false });
            send("progress", { status: "running", activeSubmissionId: 7, partial: "", effort: "medium" });
            window.addEventListener("test-progress", (event) => send("progress", (event as CustomEvent).detail),
              { signal: options?.signal ?? undefined });
          },
        });
        return Promise.resolve(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
      };
    });
    if (testInfo.project.name === "phone") await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(service.url);
    const status = page.getByRole("status").filter({ hasText: "Standard" });
    await expect(status).toContainText("Thinking");
    const effort = page.getByRole("button", { name: "Think harder" });
    await effort.click();
    await expect(effort).toHaveText("Deep");
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("test-progress", {
      detail: { status: "running", activeSubmissionId: 7, partial: "", activity: "Checking your calendar", effort: "medium" },
    })));
    await expect(status).toContainText("Checking your calendar");
    await expect(status).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("reply-activity.png") });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("test-progress", {
      detail: { status: "idle", partial: "" },
    })));
    await expect(page.getByText("Checking your calendar")).toHaveCount(0);
    await expect(effort).toHaveText("Deep");
  });

  test("previews a legacy image, requests high effort, and echoes exactly one pending message", async ({ page, service }, testInfo) => {
    await page.route("**/api/chat/capabilities", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), files: false } });
    });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xw1sAAAAASUVORK5CYII=";
    if (testInfo.project.name === "phone") await page.setViewportSize({ width: 320, height: 640 });
    const hold = Promise.withResolvers<void>();
    await page.route("**/api/conversations/*/turns", async (route) => {
      await hold.promise;
      await route.fulfill({ status: 400, json: { error: "Image rejected" } });
    });
    await page.goto(service.url);
    const file = page.locator('input[type="file"]');
    await file.setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await expect(page.getByRole("img", { name: "Image preview" })).toBeVisible();
    const effort = page.getByRole("button", { name: "Think harder" });
    await expect(effort).toHaveText("Auto");
    await effort.click();
    await expect(effort).toHaveText("Deep");
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("What do you see?");
    await page.screenshot({ path: testInfo.outputPath("attachment.png") });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    const request = page.waitForRequest("**/api/conversations/*/turns");
    await page.getByRole("button", { name: "Send message" }).click();
    expect((await request).postDataJSON()).toMatchObject({ image: { data: png, mimeType: "image/png" }, effort: "high" });
    await expect(page.getByRole("img", { name: "Attached image" })).toHaveCount(1);
    await expect(page.getByText("Sending message…")).toBeInViewport();
    hold.resolve();
    await expect(page.getByText("Couldn’t send the message. Try again.")).toBeVisible();
    await expect(page.getByRole("img", { name: "Attached image" })).toHaveCount(0);
    await page.getByRole("button", { name: "Remove image" }).click();
    await expect(page.getByRole("img", { name: "Image preview" })).toHaveCount(0);
    await page.unroute("**/api/conversations/*/turns");
    const send = page.getByRole("button", { name: "Send message" });
    await send.click();
    await expect(page.getByText("High effort received")).toBeVisible();
    await expect(effort).toHaveAttribute("aria-pressed", "false");
    await expect(effort).toHaveText("Auto");
    await file.setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await expect(page.getByRole("img", { name: "Image preview" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("img", { name: "Image preview" })).toBeVisible();
    await send.click();
    await expect(page.getByText("Image received")).toBeVisible();
    await expect(page.getByText("Describe this image", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("img", { name: "Attached image" })).toHaveCount(1);
  });
});

test("appends UTF-16 deltas and keeps the reader anchored after loading history", async ({ page, service }) => {
  const line = "Start 🌇";
  const messages = Array.from({ length: 30 }, (_, index) => ({
    id: 100 + index, role: "user", text: "Current " + index, incomplete: false,
  }));
  await page.route("**/api/conversations/*/events", async (route) => {
    expect(route.request().headers()["x-66-deltas"]).toBe("1");
    await route.fulfill({
      contentType: "text/event-stream",
      body: [
        ["transcript", { messages, earlier: true }],
        ["progress", { status: "running", partial: line, activeSubmissionId: 90 }],
        ["delta", { offset: line.length, text: " **here**" }],
      ].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(""),
    });
  });
  await page.route("**/api/conversations/*/messages?before=100", (route) => route.fulfill({
    json: { messages: [{ id: 10, role: "user", text: "Older\n".repeat(15), incomplete: false }], earlier: false },
  }));
  await page.goto(service.url);
  await expect(page.locator(".markdown strong")).toHaveText("here");
  await page.getByRole("main").evaluate((element) => { element.scrollTop = 0; });
  const first = page.getByText("Current 0", { exact: true });
  await expect(first).toBeInViewport();
  const top = await first.evaluate((element) => element.getBoundingClientRect().top);
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByText(/Older/)).toHaveCount(1);
  await expect.poll(() => first.evaluate((element) => element.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  await expect(page.getByRole("button", { name: "Load earlier messages" })).toHaveCount(0);
});

test("saves an edited memory directly from a message", async ({ page, service }, testInfo) => {
  await page.goto(service.url);
  const text = "For this project, always send short notes. This is a test.";
  const edited = "Send short project notes.";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Completed reply")).toBeVisible();
  const message = page.locator(".message.user");
  const save = message.getByRole("button", { name: "Save to memories" });
  const dialog = page.getByRole("dialog", { name: "Save to memories" });
  if (testInfo.project.name === "phone") {
    await message.tap();
    await expect(save).toHaveCSS("opacity", "1");
    await save.tap();
  } else {
    await save.focus();
    await expect(save).toHaveCSS("opacity", "1");
    await page.keyboard.press("Enter");
  }
  const editor = dialog.getByRole("textbox", { name: "Memory" });
  await expect(editor).toHaveValue(text);
  await expect(editor).toHaveAccessibleDescription(/Remove secrets/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await message.click();
  await save.click();
  await editor.fill(edited);
  await page.screenshot({ path: testInfo.outputPath("save-memory.png") });
  await dialog.getByRole("button", { name: "Save memory" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Conversation options" }).click();
  await page.getByRole("link", { name: "Saved memories" }).click();
  await expect(page.getByText(edited, { exact: true })).toBeVisible();
  await expect(page.getByText(text, { exact: true })).toHaveCount(0);
});

test("checks a public source in ordinary chat without starting a skill", async ({ page, service }) => {
  await page.goto(service.url);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Look up Node.js 24 LTS release schedule");
  await page.getByRole("button", { name: "Send message" }).click();
  const source = page.getByRole("link", { name: "April 30, 2028" });
  await expect(source).toHaveAttribute("href", scheduleUrl);
  await expect(source).toHaveAttribute("rel", "noreferrer");
  await expect(page.getByRole("region", { name: "Deep research" })).toHaveCount(0);
});
