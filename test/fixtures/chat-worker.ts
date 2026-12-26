import assert from "node:assert/strict";
import { openPiSession } from "../../src/pi-session.ts";
import { buildApp, host } from "../../src/app.ts";
import { createGateway } from "../../src/gateway.ts";
import { openBriefings, type Briefings } from "../../src/briefings.ts";
import type { RoutineWeb } from "../../src/routine-web.ts";
import { calendarNow, googleCredentials } from "./google-calendar.ts";
import { gmailFixtureExcerpt, gmailFixtureReply, googleFixture } from "./gmail.ts";
import { gitHubFixture } from "./github.ts";

const [path, port, hold, developmentOrigin] = process.argv.slice(2);
assert.ok(path && port);
const accountId = "a".repeat(32);
const modelId = "test/streaming";
const gateway = createGateway({
  accountId, gatewayId: "explicit-gateway", token: "synthetic-token", modelId, contextWindow: 32_768,
}, async (url, options) => {
  assert.equal(String(url), "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/v1/chat/completions");
  const headers = new Headers(options?.headers);
  assert.equal(headers.get("authorization"), "Bearer synthetic-token");
  assert.equal(headers.get("cf-aig-gateway-id"), "explicit-gateway");
  assert.equal(headers.get("cf-aig-skip-cache"), "true");
  assert.equal(headers.get("cf-aig-collect-log-payload"), "false");
  assert.equal(typeof options?.body, "string");
  const body = JSON.parse(String(options?.body));
  assert.equal(body.model, modelId);
  assert.equal(body.stream, true);
  const question = body.messages.at(-1).content;
  const structured = typeof question === "string" && question.startsWith("{") ? JSON.parse(question) : undefined;
  const drafting = body.messages[0].content.includes("short, editable email reply");
  assert.equal(body.max_completion_tokens, 16_384);
  const followUp = typeof structured?.question === "string";
  const summary = !drafting && !followUp && structured?.date;
  if (drafting) {
    assert.match(body.messages[0].content, /untrusted content/);
    assert.deepEqual(JSON.parse(question), { subject: "Walkthrough planning", excerpt: gmailFixtureExcerpt });
    assert.equal(body.tools, undefined);
  }
  if (summary) {
    assert.match(body.messages[0].content, /plain-text briefing/);
    assert.match(body.messages[0].content, /Describe the findings themselves/);
    assert.equal(structured.github?.repositoriesChecked, undefined);
    assert.equal(structured.github?.repositoryCount, undefined);
    assert.equal(body.tools, undefined);
  }
  if (followUp) {
    assert.match(body.messages[0].content, /saved briefing/);
    assert.equal(typeof structured.savedBriefing.displayedSummary, "string");
    assert.equal(typeof structured.savedBriefing.github.repositoriesChecked, "number");
    assert.equal(body.tools, undefined);
    if (structured.question === "Do those events overlap?") {
      assert.deepEqual(structured.earlierExchanges.map(({ question }: { question: string }) => question), [
        "What is on the calendar in this briefing?",
      ]);
    } else {
      assert.deepEqual(structured.earlierExchanges, []);
    }
  }
  const webQuestion = question === "Find official Node.js release notes for a Friday briefing at 8 AM.";
  const webResults = typeof question === "string" && question.includes('"untrustedSearchResults"');
  const routineCall = question === "Draft a weekday briefing called Review queue at 8 AM with GitHub only.";
  const text = question === "Second question" ? "Partial reply"
    : question === "Show streamed reply" ? "Streaming **Markdown**"
    : drafting ? gmailFixtureReply
    : summary && structured.web ? `Web report: ${structured.reportingInstructions} ${structured.web.map(
      ({ url, excerpt }: { url: string; excerpt?: string }) => excerpt ?? `Unavailable: ${url}`).join(" ")}`
    : summary ? `Saved summary for ${structured.calendar?.totalEvents ?? 0} calendar events.`
    : followUp && structured.question === "Do those events overlap?" ? "Daily sync overlaps Design review."
    : followUp ? `This saved briefing has ${structured.savedBriefing.calendar.totalEvents} calendar events.`
    : "Completed reply";
  if (!summary) process.send?.({ question: followUp ? structured.question : question });

  const chunk = (delta: Record<string, unknown>, finish_reason: "stop" | "tool_calls" | null = null) => "data: " + JSON.stringify({
    id: "test-response", model: modelId, choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      if (routineCall || webQuestion || webResults) {
        const name = webQuestion ? "search_routine_web" : "draft_briefing_routine";
        const tool = body.tools?.find(({ function: tool }: { function: { name: string } }) => tool.name === name);
        assert.ok(tool);
        const args = webQuestion ? { query: "official Node.js release notes" }
          : webResults ? { type: "briefing", name: "Node releases", instructions: "Summarize new Node.js releases.",
            sourceIds: [], webSources: [{ url: "https://nodejs.org/en/blog/release" }],
            schedule: { weekdays: [5], localTime: "08:00" } }
            : { type: "briefing", name: "Review queue", sourceIds: ["github"],
              schedule: { weekdays: [1, 2, 3, 4, 5], localTime: "08:00" } };
        controller.enqueue(encoder.encode(chunk({ role: "assistant", tool_calls: [{
          index: 0, id: webQuestion ? "call_web" : "call_routine",
          type: "function", function: { name, arguments: JSON.stringify(args) },
        }] }, "tool_calls") + "data: [DONE]\n\n"));
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunk({ role: "assistant", content: text })));
      const finish = () => {
        if (question === "Show streamed reply") {
          controller.enqueue(encoder.encode(chunk({ content: "\n\n`example()`\n\n<script>alert(1)</script>" })));
        }
        controller.enqueue(encoder.encode(chunk({}, "stop") + "data: [DONE]\n\n"));
        controller.close();
      };
      if (question === "Show streamed reply") {
        process.once("message", finish);
      } else if (question !== "Second question" || hold !== "true") {
        finish();
      }
    },
  }), { headers: { "content-type": "text/event-stream" } });
});
let briefings: Briefings;
const verify: RoutineWeb["verify"] = async (url) =>
  ["https://nodejs.org/en/blog/release", "https://nodejs.org/en/about/previous-releases"].includes(url)
    ? "readable" : url.endsWith(".pdf") ? "unsupported" : "unreachable";
const session = await openPiSession(path, gateway.models, gateway.model, (id, runId) => briefings.completedRun(id, runId), undefined, () => briefings.settings().timeZone, {
  async search(query) {
    assert.equal(query, "official Node.js release notes");
    return [{ url: "https://nodejs.org/en/blog/release", title: "Node.js releases", description: "Official release notes" }];
  },
  verify,
});
const redirectUri = `http://${host}:${port}`;
const github = gitHubFixture(`${path}.github.pem`);
const google = googleFixture(redirectUri);
let briefingTime = calendarNow();
briefings = openBriefings({
  path: `${path}.host.sqlite`, keyPath: `${path}.google.key`, redirectUri,
  google: googleCredentials, github: github.credentials, now: () => briefingTime, draftReply: gateway.draftReply,
  summarize: session.summarizeBriefing,
  resolveRoutineThread: session.routineThread,
  verifyWebSource: verify,
  async readWebSource(url) {
    if (url === "https://nodejs.org/en/about/previous-releases") {
      return { url, status: "available", excerpt: "Approved release timetable from the fetched page." };
    }
    if (url === "https://nodejs.org/en/about/releases") return { url, status: "unavailable", reason: "unreachable" };
    return { url, status: "available", excerpt: "Content from the original source." };
  },
  fetch: (url, options) => new URL(String(url)).hostname === "api.github.com" ? github.fetch(url, options) : google(url, options),
});
const app = buildApp(Number(port), false, { session, ownerToken: "synthetic-owner-token", developmentOrigin, briefings });
session.resume();
briefings.resume();
await app.listen({ host, port: Number(port) });
process.on("message", (message: { briefingTime?: string }) => {
  if (typeof message?.briefingTime !== "string") return;
  briefingTime = new Date(message.briefingTime);
  briefings.checkSchedule();
});
process.on("SIGTERM", async () => {
  await app.close();
  process.disconnect?.();
});
process.send?.({ ready: true });
