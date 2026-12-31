import { join } from "node:path";
import { expect } from "@playwright/test";
import { test, testKey } from "./chat-service.ts";

const owner = { Authorization: `Bearer ${testKey}` };

test("starts a temporary chat and keeps its unsent text out of browser storage", async ({ page, service }) => {
  await page.goto(`${service.url}/chat/new`);
  await page.getByLabel("Chat scope").selectOption("temporary");
  await expect(page.getByRole("heading", { name: "Temporary chat" })).toBeVisible();
  await expect(page.getByText(/excluded from future retrieval/)).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const draft = "Temporary unsent offer";
  await composer.fill(draft);
  expect(await page.evaluate(() => Object.values(sessionStorage))).not.toContainEqual(expect.stringContaining(draft));
  await page.reload();
  await expect(composer).toHaveValue("");
  await composer.fill("What was the offer again?");
  const request = page.waitForRequest((candidate) => candidate.url().endsWith("/api/conversations/first-turn"));
  await page.getByRole("button", { name: "Send message" }).click();
  expect((await request).postDataJSON()).toMatchObject({ mode: "temporary", text: "What was the offer again?" });
  await expect(page.getByText("Completed reply")).toBeVisible();
  await expect(page.getByText(/excluded from future retrieval/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save to memories" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0);
  await expect(page.getByText("Why did 66 remember this?")).toHaveCount(0);
});

// Approved editor review: accept the saved memory or keep a correction after another edit.
test("opens a memory source, resolves a stale correction, and scopes a project chat", async ({ page, request, service }, info) => {
  await page.goto(service.url);
  const sourceText = "Use short notes when planning Sable.";
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill(sourceText);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Completed reply")).toBeVisible();
  const conversationId = Number(new URL(page.url()).pathname.split("/").at(-1));
  const source = page.locator(".message.user").filter({ hasText: sourceText });
  const entryId = Number(await source.getAttribute("data-entry-id"));
  await source.click();
  await source.getByRole("button", { name: "Save to memories" }).click();
  const dialog = page.getByRole("dialog", { name: "Save to memories" });
  await dialog.getByLabel("Topic (optional)").fill("Sable");
  await dialog.getByRole("button", { name: "Save memory" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();

  await composer.fill("Help with the Sable plan.");
  await page.getByRole("button", { name: "Send message" }).click();
  const replies = page.locator(".message.assistant");
  await expect(replies).toHaveCount(2);
  await replies.last().getByLabel("Reply actions").click();
  const inspected = page.waitForResponse((response) => response.url().includes("/context?entryId="));
  await replies.last().getByText("Why did 66 remember this?").click();
  const context = await inspected;
  expect(context.ok(), `${context.status()} ${await context.text()}`).toBeTruthy();
  await expect(replies.last().getByText("Topic matches this turn")).toBeVisible();
  const sourceLink = replies.last().getByRole("link", { name: "Source message" });
  await expect(sourceLink).toHaveAttribute("href", `/chat/${conversationId}?entry=${entryId}`);
  await sourceLink.click();
  await expect(source).toBeFocused();

  await page.getByRole("button", { name: "Conversation options" }).click();
  await page.getByRole("link", { name: "Saved memories" }).click();
  const memory = page.getByRole("region", { name: "Saved memories" }).getByRole("listitem")
    .filter({ has: page.getByText("Sable", { exact: true }) });
  await expect(memory.getByText("Personal", { exact: true })).toBeVisible();
  await expect(memory.locator("time")).toBeVisible();
  await memory.getByRole("button", { name: "Correct" }).click();
  await memory.getByRole("textbox", { name: "Corrected memory" }).fill("Make Sable notes short and action-oriented.");
  const current = await request.get(`${service.url}/api/chat/memories`, { headers: owner });
  const saved = (await current.json()).memories[0];
  const competing = await request.patch(`${service.url}/api/chat/memories/${saved.id}`, {
    headers: { ...owner, Origin: service.url }, data: { text: "Use bullet points for Sable.", baseRevision: saved.revision },
  });
  expect(competing.ok()).toBeTruthy();
  await memory.getByRole("button", { name: "Save correction" }).click();
  await expect(page.getByText(/The saved memory changed/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Corrected memory" })).toHaveValue("Make Sable notes short and action-oriented.");
  if (process.env.EDITOR_EVIDENCE) {
    await memory.getByRole("alert").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(process.env.EDITOR_EVIDENCE, `memory-${info.project.name}-${process.env.EDITOR_PHASE}.png`) });
  }
  const latestMemory = (await competing.json()).memories[0];
  await memory.getByRole("button", { name: "Load the saved copy" }).click();
  const corrected = memory.getByRole("textbox", { name: "Corrected memory" });
  await expect(corrected).toHaveValue("Use bullet points for Sable.");
  await corrected.fill("Make Sable notes short and action-oriented.");
  const secondChange = await request.patch(`${service.url}/api/chat/memories/${saved.id}`, {
    headers: { ...owner, Origin: service.url }, data: { text: "Use dated headings for Sable.", baseRevision: latestMemory.revision },
  });
  expect(secondChange.ok()).toBe(true);
  await memory.getByRole("button", { name: "Save correction" }).click();
  await memory.getByRole("button", { name: "Keep mine", exact: true }).click();
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(page.getByText("Memory corrected.")).toBeVisible();

  const file = await request.post(`${service.url}/api/chat/files`, {
    headers: { ...owner, Origin: service.url },
    data: { name: "Sable notes.txt", mimeType: "text/plain", data: Buffer.from("Use the review checklist as the agenda.").toString("base64") },
  });
  expect(file.ok()).toBeTruthy();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sable project");
  await page.getByText("Chats (0 selected)", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Conversation", exact: true }).check();
  await page.getByText("Memories (0 selected)", { exact: true }).click();
  await page.getByRole("checkbox", { name: /Make Sable notes short/ }).check();
  await page.getByText("Files (0 selected)", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Sable notes.txt", exact: true }).check();
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByText("Project saved.")).toBeVisible();
  await expect(page.getByText("1 chats · 1 memories · 1 files")).toBeVisible();
  await page.getByRole("link", { name: "Start chat" }).click();
  await expect(page.getByRole("heading", { name: "Chat in Sable project" })).toBeVisible();
  await composer.fill("What writing style should I use for Sable?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Completed reply")).toBeVisible();
  await page.getByLabel("Reply actions").click();
  await page.getByText("Why did 66 remember this?").click();
  await expect(page.getByText("Selected in this project")).toBeVisible();
  await expect(page.getByText("Make Sable notes short and action-oriented.", { exact: true })).toBeVisible();
});
