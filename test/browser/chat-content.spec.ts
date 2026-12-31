import { join } from "node:path";
import { expect } from "@playwright/test";
import { test, testKey } from "./chat-service.ts";

test("previews two files and submits a new chat in one write", async ({ page, service }) => {
  await page.goto(service.url + "/chat/new");
  await expect(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  await page.getByLabel("Choose files").setInputFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Owner-approved text for the preview.") },
    { name: "figures.csv", mimeType: "text/csv", buffer: Buffer.from("name,value\nFinch,189") },
  ]);
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await page.getByRole("button", { name: "Prepare model preview" }).click();
  await page.getByText("notes.txt · Model preview").click();
  await expect(page.getByText("Owner-approved text for the preview.")).toBeVisible();
  await page.getByText("figures.csv · Model preview").click();
  await expect(page.getByText("name,value Finch,189")).toBeVisible();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/conversations")) {
      requests.push(new URL(request.url()).pathname);
    }
  });
  const submission = page.waitForRequest("**/api/conversations/first-turn");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Review my file previews");
  await page.getByRole("button", { name: "Send message" }).click();
  const sent = (await submission).postDataJSON();
  expect(sent.parts.items).toHaveLength(2);
  expect(JSON.stringify(sent)).not.toContain("Owner-approved text");
  await expect(page).toHaveURL(/\/chat\/\d+$/);
  await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();
  await expect(page.getByText("Completed reply", { exact: true })).toBeVisible();
  expect(requests).toEqual(["/api/conversations/first-turn"]);

  await page.reload();
  await page.getByText("notes.txt", { exact: true }).click();
  const download = page.waitForEvent("download");
  const attachment = page.locator(".sent-attachment").filter({ hasText: "notes.txt" });
  await attachment.getByRole("button", { name: "Download file" }).click();
  expect((await download).suggestedFilename()).toBe("notes.txt");
  const unauthorized = await page.request.get(`${service.url}/api/chat/files/${sent.parts.items[0].id}`);
  expect(unauthorized.status()).toBe(401);
  page.once("dialog", (dialog) => dialog.accept());
  await attachment.getByRole("button", { name: "Delete file" }).click();
  await expect(attachment.getByText("File deleted")).toBeVisible();
});

// Approved editor review: keep unsaved output when another device saves or restores.
test("syncs output revisions and restores while protecting unsaved edits", async ({ page, context, service }, info) => {
  await page.goto(service.url);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Make a local draft");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Completed reply", { exact: true })).toBeVisible();
  const reply = page.locator(".message.assistant");
  await reply.getByLabel("Reply actions").click();
  await reply.getByRole("button", { name: "Save as draft" }).click();
  const editor = page.getByRole("dialog", { name: "Draft reply" });
  await expect(editor.getByRole("textbox", { name: "Output text" })).toHaveValue("Completed reply");
  await editor.getByRole("textbox", { name: "Output text" }).fill("Stale first-device edit");
  const second = await context.newPage();
  await second.goto(page.url());
  await second.getByText("Editable outputs", { exact: true }).click();
  await second.getByRole("button", { name: "Draft reply" }).click();
  const secondEditor = second.getByRole("dialog", { name: "Draft reply" });
  await secondEditor.getByRole("textbox", { name: "Output text" }).fill("Second device revision");
  await secondEditor.getByRole("button", { name: "Save revision" }).click();
  await expect(secondEditor.getByRole("status")).toHaveText("Revision 2 saved.");

  await expect(editor.getByText("Current saved revision 2", { exact: true })).toBeVisible();
  await expect(editor.locator("section").getByText("Second device revision", { exact: true })).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "Output text" })).toHaveValue("Stale first-device edit");
  await expect(editor.getByRole("button", { name: "Save revision" })).toBeDisabled();
  if (process.env.EDITOR_EVIDENCE) {
    await editor.getByText("Current saved revision 2", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(process.env.EDITOR_EVIDENCE, `output-${info.project.name}-${process.env.EDITOR_PHASE}.png`) });
  }
  await editor.getByRole("button", { name: "Keep mine", exact: true }).click();
  await editor.getByRole("button", { name: "Save revision" }).click();
  await expect(editor.getByRole("status")).toHaveText("Revision 3 saved.");

  const secondText = secondEditor.getByRole("textbox", { name: "Output text" });
  await expect(secondText).toHaveValue("Stale first-device edit");
  await expect(secondEditor.getByRole("button", { name: "Save revision" })).toBeDisabled();
  await editor.getByText("Revision history", { exact: true }).click();
  await editor.getByText(/^Revision 2 ·/).click();
  await editor.getByRole("button", { name: "Restore this revision" }).click();
  await expect(editor.getByRole("status")).toHaveText("Revision 4 saved.");
  await expect(secondText).toHaveValue("Second device revision");

  await secondText.fill("Unsaved while the other device restores");
  await editor.getByText(/^Revision 2 ·/).click();
  await editor.getByText(/^Revision 1 ·/).click();
  await editor.getByRole("button", { name: "Restore this revision" }).click();
  await expect(editor.getByRole("status")).toHaveText("Revision 5 saved.");
  await expect(secondEditor.getByText("Current saved revision 5", { exact: true })).toBeVisible();
  await expect(secondText).toHaveValue("Unsaved while the other device restores");
  await secondEditor.getByRole("button", { name: "Load the saved copy" }).click();
  await expect(secondText).toHaveValue("Completed reply");

  const id = page.url().split("/").at(-1);
  const headers = { Authorization: `Bearer ${testKey}` };
  const transcript = await (await page.request.get(`${service.url}/api/conversations/${id}/export`, { headers })).text();
  expect(transcript).not.toContain("Stale first-device edit");
  expect(transcript).toContain("Completed reply");
});
