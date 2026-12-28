import { expect } from "@playwright/test";
import { test } from "./chat-service.ts";
import { steerAnswer, steerCorrection, steerPrompt, truncatePrompt } from "../fixtures/conversation-controls.ts";

test("two authenticated clients see an in-flight correction applied once", async ({ page, service, browser }) => {
  await page.goto(service.url);
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill(steerPrompt);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Checking your calendar")).toBeVisible();
  const device = await browser.newPage({ storageState: await page.context().storageState() });
  try {
    await device.goto(page.url());
    await expect(device.getByText("Checking your calendar")).toBeVisible();
    await device.getByRole("textbox", { name: "Message", exact: true }).fill(steerCorrection);
    await device.getByRole("button", { name: "Send correction" }).click();
    await expect(page.getByText("Queued messages (1)")).toBeVisible();
    await expect(device.getByText("Queued messages (1)")).toBeVisible();
    service.releaseSteer();
    for (const client of [page, device]) {
      await expect(client.getByText("Correction applied", { exact: true })).toBeVisible();
      await expect(client.getByText(steerAnswer, { exact: true })).toHaveCount(1);
      await expect(client.getByText(steerCorrection, { exact: true })).toHaveCount(1);
      await expect(client.getByText("Finch, Lark and Kite are included in the uncorrected result.")).toHaveCount(0);
    }
    expect(service.questions.filter((question) => question === steerPrompt || question === steerCorrection))
      .toEqual([steerPrompt, steerCorrection]);
  } finally {
    await device.close();
  }
});

test("continues a length-limited reply without repeating text", async ({ page, service }) => {
  await page.goto(service.url);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(truncatePrompt);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Incomplete reply", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Continue reply", exact: true }).click();
  await expect(page.getByText("What comes next?", { exact: true })).toBeVisible();
  await expect(page.getByText("What are your priorities?", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Continue reply", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("What comes next?", { exact: true })).toBeVisible();
  await expect(page.getByText("What are your priorities?", { exact: true })).toHaveCount(1);
});
