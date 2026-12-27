import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import type { LiveState } from "@earendil-works/pi-durable";
import { expect, test } from "@playwright/test";
import { buildApp } from "../../src/app.ts";
import { openPiSession } from "../../src/pi-session.ts";
import { freePort } from "../fixtures/free-port.ts";

test("a chat answers on the next send after its history summary hits the token limit", async ({ page }) => {
  // Chat recovery acceptance: sending the next message is the recovery action, without a separate confirmation.
  const excerpts = (await readFile(new URL("../fixtures/nfl-research-pages.json", import.meta.url), "utf8")).repeat(3);
  const opening = "Here are the NFL stat excerpts, batch 1:";
  const review = "Please compare the passing and receiving leaders from these excerpts.";
  const prompts = [
    `${opening}\n${excerpts.slice(0, 15_600)}`,
    `Here is the second batch:\n${excerpts.slice(1_000, 16_600)}`,
    `${review}\n${excerpts.slice(2_000, 20_800)}`,
  ];
  const next = "Which teams should I compare first?";
  const answer = "Start with the Seattle Seahawks and the Los Angeles Rams.";
  const faux = fauxProvider({ models: [{ id: "faux-1", contextWindow: 16_384, maxTokens: 4_096 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  let stoppedSummaries = 0;
  let recoveryPrompt = "";
  faux.setResponses(Array.from({ length: 8 }, () => ({ messages }) => {
    if (messages.some((message) => message.role === "system" && typeof message.content === "string"
      && message.content.startsWith("You are a context summarization assistant"))) {
      stoppedSummaries++;
      return fauxAssistantMessage("The comparison covered", { stopReason: "length" });
    }
    const userText = messages.flatMap((message) => message.role !== "user" ? []
      : typeof message.content === "string" ? [message.content]
        : message.content.map((block) => block.type === "text" ? block.text : ""));
    if (userText.at(-1) === next) {
      recoveryPrompt = userText.join("\n");
      return fauxAssistantMessage(answer);
    }
    return fauxAssistantMessage("I’ve noted the statistics for the comparison.");
  }));
  const directory = await mkdtemp(join(tmpdir(), "66-chat-compaction-"));
  try {
    const port = await freePort();
    const key = "synthetic-owner-token";
    const session = await openPiSession(join(directory, "pi.sqlite"), models, {
      provider: faux.provider.id, modelId: faux.getModel().id,
    });
    const app = buildApp(port, false, { session, ownerToken: key });
    async function live() {
      const watch = await session.watch();
      try { return watch.value.docs["pi.live"] as LiveState; }
      finally { await watch.stop(); }
    }
    try {
      for (const [index, prompt] of prompts.entries()) {
        const submission = await session.submit(prompt, `nfl-excerpt-${index}`);
        expect((await submission.wait(BACKGROUND_CONTEXT)).status).toBe(index === 2 ? "unanswered" : "done");
      }
      expect(stoppedSummaries).toBe(1);
      expect((await live()).compactionFailure?.error).toContain("hit the token limit");

      const origin = await app.listen({ host: "127.0.0.1", port });
      const chat = `${origin}/chat/${session.conversationId}`;
      const exportUrl = `${origin}/api/conversations/${session.conversationId}/export`;
      const headers = { authorization: `Bearer ${key}` };
      const before = await (await page.request.get(exportUrl, { headers })).json();
      await page.addInitScript((token) => localStorage.setItem("66:api-key", token), key);
      await page.goto(chat);
      const message = page.getByRole("textbox", { name: "Message" });
      const status = page.locator("form").filter({ has: message }).getByRole("status");
      await expect(status).toContainText(/couldn’t (finish|summarize)/);
      const failureNotice = await status.innerText();
      await message.fill(next);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page.getByText(answer, { exact: true })).toBeVisible();
      await expect(page).toHaveURL(chat);
      await expect(status).toBeEmpty();
      expect(failureNotice).toBe("66 couldn’t summarize this chat. Send a message to continue. Your history stays, but 66 may use less of it.");
      expect(stoppedSummaries).toBe(1);
      expect(recoveryPrompt).toContain(opening);
      expect(recoveryPrompt).toContain(review);
      const recovered = await live();
      expect(recovered.compactionFailure).toBeUndefined();
      expect(recovered.runFailure).toBeUndefined();
      const after = await (await page.request.get(exportUrl, { headers })).json();
      expect(after.conversationId).toBe(before.conversationId);
      expect(after.entries.slice(0, before.entries.length)).toEqual(before.entries);
    } finally {
      await app.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
