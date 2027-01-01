import { expect } from "@playwright/test";
import { test } from "./chat-service.ts";

test("hides a chat from recents and brings its messages back", async ({ page, service }) => {
  const title = "Example smoke test chat";
  await page.goto(`${service.url}/chat/new`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(title);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/chat\/\d+$/);
  const chatUrl = page.url();
  service.releaseReply();
  await page.getByRole("button", { name: "Conversation options" }).click();
  await page.getByRole("button", { name: "Hide chat" }).click();
  await expect(page).not.toHaveURL(chatUrl);

  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "Conversations", exact: true });
  await expect(menu.getByRole("link", { name: title })).toHaveCount(0);
  await menu.getByRole("button", { name: "Hidden chats" }).click();
  const hidden = page.getByRole("dialog", { name: "Hidden chats" });
  await expect(hidden.getByText(title, { exact: true })).toBeVisible();
  await hidden.getByRole("button", { name: `Bring back ${title}` }).click();
  await expect(hidden.getByText(title, { exact: true })).toHaveCount(0);
  await hidden.getByRole("button", { name: "Close hidden chats" }).click();
  await menu.getByRole("link", { name: title }).click();
  await expect(page).toHaveURL(chatUrl);
  await expect(page.getByRole("list", { name: "Conversation" }).getByText(title, { exact: true })).toBeVisible();
});
