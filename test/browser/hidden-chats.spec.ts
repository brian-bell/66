import { expect } from "@playwright/test";
import { test, testKey } from "./chat-service.ts";

test("hides a chat from recents and brings its messages back", async ({ page, request, service }) => {
  const title = "Example smoke test chat";
  const auth = { Authorization: `Bearer ${testKey}`, Origin: service.url };
  const created = await request.post(`${service.url}/api/conversations`, { headers: auth, data: { requestId: crypto.randomUUID() } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  await page.goto(`${service.url}/chat/${id}`);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(title);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("list", { name: "Conversation" }).getByText(title, { exact: true })).toBeVisible();
  const chatUrl = page.url();
  service.releaseReply();
  await page.getByRole("button", { name: "Conversation options" }).click();
  await page.getByRole("button", { name: "Hide chat" }).click();
  await expect(page).not.toHaveURL(chatUrl, { timeout: 2000 });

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


test("a selected hidden chat can be removed from project scope", async ({ page, request, service }) => {
  const headers = { Authorization: `Bearer ${testKey}`, Origin: service.url };
  const base = `${service.url}/api`;
  const chat = await request.post(`${base}/conversations`, { headers, data: { requestId: crypto.randomUUID() } });
  expect(chat.ok()).toBe(true);
  const { id } = await chat.json();
  const project = await request.post(`${base}/chat/projects`, { headers, data: {
    name: "Example release project", conversationIds: [id], memoryIds: [], fileIds: [],
  } });
  expect(project.ok()).toBe(true);
  const hide = await request.patch(`${base}/conversations/${id}/visibility`, { headers, data: { hidden: true } });
  expect(hide.ok()).toBe(true);

  await page.goto(`${service.url}/settings/profile`);
  await page.getByRole("button", { name: "Edit scope" }).click();
  await page.getByText("Chats (1 selected)", { exact: true }).click();
  const hidden = page.getByRole("checkbox", { name: "Hidden chat", exact: true });
  await expect(hidden).toBeChecked({ timeout: 2000 });
  await hidden.click();
  await expect(hidden).toHaveCount(0);
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByText("0 chats", { exact: false })).toBeVisible();
});
