import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { join } from "node:path";
import { researchQuestion } from "../fixtures/research.ts";
import { watchPrompt } from "../fixtures/watch.ts";
import { test, testKey } from "./chat-service.ts";

async function capture(page: Page, anchor: Locator, info: TestInfo, editor: string) {
  const folder = process.env.EDITOR_EVIDENCE;
  if (!folder) return;
  await anchor.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(folder, `${editor}-${info.project.name}-${process.env.EDITOR_PHASE}.png`) });
}

// Approved editor review: keeping a draft advances the base, not the saved copy.
for (const fixture of [
  { title: "Routine draft", endpoint: "routine-drafts", prompt: "Draft a weekday briefing called Review queue at 8 AM with GitHub only.",
    edit: "Edit draft", save: "Update preview", field: "Name", method: "POST", key: "draft", property: "name",
    mine: "Review urgent pull requests", first: "Review the daily queue", second: "Review the weekly queue", before: "Cancel" },
  { title: "Watch draft", endpoint: "watch-drafts", prompt: watchPrompt, edit: "Edit watch draft", save: "Save watch draft",
    field: "Name", method: "PUT", key: "configuration", property: "name", mine: "Monitor the release candidate",
    first: "Monitor stable releases", second: "Monitor security releases", before: "Cancel editing" },
  { title: "Deep research", endpoint: "skill-offers", prompt: researchQuestion, edit: "Edit preview", save: "Save preview",
    field: "Public brief", method: "PUT", key: "preview", property: "question", mine: "Compare LTS support for the release plan",
    first: "Confirm the Node.js 24 support dates", second: "Check Node.js 24 maintenance milestones", before: "Cancel" },
] as const) {
  test(`${fixture.title} resolves repeated edits without silently overwriting`, async ({ page, request, service }, info) => {
    const headers = { Authorization: `Bearer ${testKey}`, Origin: service.url };
    await page.goto(`${service.url}/chat/new`);
    const read = page.waitForResponse((response) => new RegExp(`/${fixture.endpoint}/\\d+$`).test(response.url()) && response.request().method() === "GET");
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(fixture.prompt);
    await page.getByRole("button", { name: "Send message" }).click();
    const url = (await read).url();
    const card = page.getByRole("region", { name: fixture.title });
    const field = card.getByRole("textbox", { name: fixture.field, exact: true });
    const save = card.getByRole("button", { name: fixture.save, exact: true });
    const keep = card.getByRole("button", { name: "Keep mine" });
    const load = card.getByRole("button", { name: "Load the saved copy" });
    const edit = card.getByRole("button", { name: fixture.edit });
    const current = async () => {
      const response = await request.get(url, { headers });
      expect(response.ok()).toBe(true);
      const body = await response.json();
      return fixture.key === "preview" ? body.offer.preview : body;
    };
    const value = (body: Awaited<ReturnType<typeof current>>) => (fixture.key === "preview" ? body : body[fixture.key])[fixture.property];
    async function remoteWrite(text: string) {
      const saved = await current();
      const data = fixture.key === "preview" ? { ...saved, question: text }
        : { revision: saved.revision, [fixture.key]: { ...saved[fixture.key], name: text } };
      const result = await request.fetch(url, { method: fixture.method, headers, data });
      expect(result.ok(), await result.text()).toBe(true);
    }
    async function conflict(text: string) {
      await remoteWrite(text);
      if (fixture.key === "draft") {
        const stale = page.waitForResponse((response) => response.url() === url && response.request().method() === "POST");
        await save.click();
        expect((await stale).status()).toBe(409);
      }
      await expect(keep).toBeVisible();
      await expect(save).toBeDisabled();
      await expect(field).toHaveValue(fixture.mine);
    }

    await edit.click();
    await field.fill(fixture.mine);
    await conflict(fixture.first);
    const anchor = card.getByRole("button", { name: fixture.before, exact: true });
    await capture(page, anchor, info, fixture.endpoint);
    await keep.click();
    await expect(field).toHaveValue(fixture.mine);
    expect(value(await current())).toBe(fixture.first);
    await conflict(fixture.second);
    await load.click();
    await expect(field).toHaveValue(fixture.second);

    await field.fill(fixture.mine);
    await conflict(fixture.first);
    await keep.click();
    await save.click();
    await expect(edit).toBeVisible();
    expect(value(await current())).toBe(fixture.mine);
  });
}

test("a project keeps its typed name when a memory is forgotten on the same page", async ({ page, request, service }, info) => {
  const headers = { Authorization: `Bearer ${testKey}`, Origin: service.url };
  const memories = `${service.url}/api/chat/memories`;
  const projects = `${service.url}/api/chat/projects`;
  const memoryText = "Use the spring checklist for Sable.";
  const memory = await request.post(memories, { headers, data: { text: memoryText, kind: "decision", topic: "Sable launch" } });
  expect(memory.ok()).toBe(true);
  const { id } = (await memory.json()).memories[0];
  const project = await request.post(projects, { headers, data: { name: "Sable", memoryIds: [id], conversationIds: [], fileIds: [] } });
  expect(project.ok()).toBe(true);
  await page.goto(`${service.url}/settings/profile`);
  await page.getByRole("button", { name: "Edit scope" }).click();
  const name = page.getByRole("textbox", { name: "Project name" });
  await name.fill("Sable launch plan, spring");
  await page.getByRole("button", { name: "Forget", exact: true }).click();
  await page.getByRole("button", { name: "Confirm forget" }).click();
  await expect(page.getByText(/This project changed/)).toBeVisible();
  await capture(page, page.getByRole("alert").filter({ hasText: "This project changed" }), info, "project");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect(name).toHaveValue("Sable launch plan, spring");
  const afterForget = (await (await request.get(projects, { headers })).json()).projects[0];
  const other = await request.patch(`${projects}/${afterForget.id}`, { headers, data: {
    name: "Sable release plan", memoryIds: [], conversationIds: [], fileIds: [], baseRevision: afterForget.revision,
  } });
  expect(other.ok()).toBe(true);
  await page.getByRole("button", { name: "Save project" }).click();
  await page.getByRole("button", { name: "Load the saved copy" }).click();
  await expect(name).toHaveValue("Sable release plan");
  await name.fill("Sable launch plan, spring");
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByText("Project saved.")).toBeVisible();
  const latest = await request.get(projects, { headers });
  expect((await latest.json()).projects).toMatchObject([{ name: "Sable launch plan, spring", memoryIds: [] }]);
});
