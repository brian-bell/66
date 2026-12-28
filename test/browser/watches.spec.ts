import { expect } from "@playwright/test";
import type { WatchDraft } from "../../shared/contracts/watch.ts";
import { watchPrompt, watchUrl } from "../fixtures/watch.ts";
import { test, testKey } from "./chat-service.ts";

test("reviews a shared watch, preserves coverage gaps, and delivers one alert after restart", async ({ context, page, service }) => {
  await page.goto(`${service.url}/chat/new`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(watchPrompt);
  await page.getByRole("button", { name: "Send message" }).click();
  const card = page.getByRole("region", { name: "Watch draft" });
  await expect(card.getByRole("heading", { name: "Release page" })).toBeVisible();
  await expect(card.getByRole("link", { name: watchUrl, exact: true })).toBeVisible();
  await expect(card).toContainText("Version changes");
  await expect(card.getByRole("button", { name: "Start watch" })).toHaveCount(0);
  const firstPreview = page.waitForResponse((response) => response.url().endsWith("/preview") && response.request().method() === "POST");
  await card.getByRole("button", { name: "Preview watch", exact: true }).click();
  const response = await firstPreview;
  expect(response.ok()).toBe(true);
  const initial = await response.json() as WatchDraft;
  expect(initial.preview?.baseline?.value).toBe("v4");
  const draftPath = response.url().replace(/\/preview$/, "");
  const chatUrl = page.url();
  const headers = { Authorization: `Bearer ${testKey}`, Origin: service.url };
  expect(await (await page.request.get(`${service.url}/api/watches`, { headers })).json()).toEqual({ watches: [] });

  const other = await context.newPage();
  await other.goto(chatUrl);
  const otherCard = other.getByRole("region", { name: "Watch draft" });
  await expect(otherCard).toContainText("Baseline v4");
  await otherCard.getByRole("button", { name: "Edit watch draft" }).click();
  await otherCard.getByLabel("Check time").fill("09:15");
  await otherCard.getByLabel("Public URL").fill(`${watchUrl}?track=lts`);
  await otherCard.getByLabel("Set quiet hours").check();
  await otherCard.getByRole("button", { name: "Save watch draft" }).click();
  await expect(otherCard).toContainText("09:15");
  await expect(otherCard).toContainText("22:00–07:00");
  await expect(otherCard).toContainText("America/New_York");
  await expect(otherCard).toContainText("Expires");
  const stale = await other.request.post(`${draftPath}/start`, {
    headers, data: { revision: initial.revision, previewId: initial.preview!.id },
  });
  expect(stale.status()).toBe(409);

  await page.bringToFront();
  await expect(card.getByRole("link", { name: `${watchUrl}?track=lts`, exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Preview watch", exact: true }).click();
  await expect(card).toContainText("Baseline v4");
  await expect(card).toContainText("Example alert");
  const activating = page.waitForRequest((request) => request.url() === `${draftPath}/start` && request.method() === "POST");
  await card.getByRole("button", { name: "Start watch" }).click();
  const approval = await activating;
  await expect(card.getByRole("link", { name: "Open watch" })).toBeVisible();
  const replay = await page.request.post(approval.url(), { headers, data: approval.postDataJSON() });
  expect(replay.ok()).toBe(true);
  expect((await (await page.request.get(`${service.url}/api/watches`, { headers })).json()).watches).toHaveLength(1);

  await other.bringToFront();
  await expect(otherCard.getByRole("link", { name: "Open watch" })).toBeVisible();
  await otherCard.getByRole("link", { name: "Open watch" }).click();
  const settings = other.getByRole("region", { name: "Watch settings" });
  await expect(settings).toBeVisible();
  await other.reload();
  await expect(settings).toBeVisible();
  const history = other.getByRole("region", { name: "Check history" });
  const alerts = other.getByRole("region", { name: "Alerts" });
  await service.checkWatch("2031-05-05T13:15:00.000Z", "v4");
  await service.checkWatch("2031-05-05T13:15:00.000Z", "v4");
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await expect(history).toContainText("Unchanged");
  await service.checkWatch("2031-05-06T13:15:00.000Z", "unavailable");
  await expect(settings).toContainText("Coverage gap");
  await expect(settings).toContainText("Baseline v4");
  await expect(history).toContainText("Unavailable");
  await expect(alerts).toContainText("No alerts yet.");

  await service.restart();
  await service.checkWatch("2031-05-07T13:15:00.000Z", "v5");
  await service.checkWatch("2031-05-07T13:15:00.000Z", "v5");
  await service.checkWatch("2031-05-08T13:15:00.000Z", "v5");
  await expect(settings).toContainText("Baseline v5");
  await expect(settings.getByText("Coverage gap")).toHaveCount(0);
  await expect(history.getByRole("listitem")).toHaveCount(4);
  const notification = "Release page: version changed from v4 to v5.";
  await expect(alerts.getByText(notification, { exact: true })).toHaveCount(1);

  await page.bringToFront();
  await page.reload();
  const delivered = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ hasText: notification });
  await expect(delivered).toHaveCount(1);
  await expect(delivered.getByRole("link", { name: "Source" })).toHaveAttribute("href", `${watchUrl}?track=lts`);
  await expect(delivered.getByRole("button", { name: "Save to memories" })).toHaveCount(0);
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await expect(page.getByRole("list", { name: "Watch alerts" }).getByText(notification, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Watch checks" })).toContainText("Unavailable");
  await other.getByRole("button", { name: "Cancel watch", exact: true }).click();
  await other.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(settings).toContainText("Cancelled");
});
