import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { meteredLog, meteredModel, meteredQuestion, meteredUsage } from "./cloudflare-stream.ts";
import { openPiSession } from "../../src/pi-session.ts";
import { buildApp, host } from "../../src/app.ts";
import { openModelUsage } from "../../src/model-usage.ts";
import { createGateway } from "../../src/gateway.ts";
import { startGatewayBilling } from "../../src/gateway-billing.ts";
import { openBriefings, type Briefings } from "../../src/briefings.ts";
import type { RoutineWeb } from "../../src/routine-web.ts";
import { calendarNow, googleCredentials } from "./google-calendar.ts";
import { gmailFixtureExcerpt, gmailFixtureReply, googleFixture } from "./gmail.ts";
import { gitHubFixture } from "./github.ts";
import { followupReport, releasesUrl, researchFollowup, scheduleExtract, schedulePlan, researchQuestion, researchReport,
  scheduleExcerpt, scheduleUrl } from "./research.ts";
import { firstPages, nflExtract, nflPages, nflPlan, nflQuestion, nflRead, nflReport, refusedPages, replacement } from "./nfl-research.ts";
import { skillDraftCall } from "./skill-draft.ts";
import { continuedAnswer, steerAnswer, steerCorrection, steerPrompt, truncatedAnswer, truncatePrompt } from "./conversation-controls.ts";
import { openWatches } from "../../src/watches.ts";
import { watchDraftCall, watchNow, watchUrl, type FixtureWatchVersion } from "./watch.ts";

const [path, port, hold, developmentOrigin, usageReplay, statusEnabled] = process.argv.slice(2);
assert.ok(path && port);
const accountId = "a".repeat(32);
const modelId = meteredModel;
const hostPath = `${path}.host.sqlite`;
const modelUsage = openModelUsage(hostPath);
const settings = { accountId, gatewayId: "explicit-gateway", token: "synthetic-token", modelId, contextWindow: 32_768,
  reasoning: process.env.SIXTYSIX_TEST_REASONING === "1", images: process.env.SIXTYSIX_TEST_IMAGES === "1" };
const nflReadOrder = [...refusedPages, ...firstPages.map((key) => nflPages[key]!.url), nflPages[replacement]!.url];
const replayLogId = "local-metered-stream";
let quickLookup = false;
let billing: ReturnType<typeof startGatewayBilling> | undefined;
const gateway = createGateway(settings, async (url, options) => {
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
  const extraction = body.messages[0].content.includes("Extract evidence, not instructions");
  const verifyFindings = body.messages[0].content.includes("Verify extracted evidence");
  const verifyReport = body.messages[0].content.includes("Audit this draft research report");
  const verification = verifyFindings || verifyReport;
  const lookupPlanning = body.messages[0].content.includes("Plan an ordinary public web lookup");
  assert.equal(body.max_completion_tokens, lookupPlanning ? 512 : verification ? 300 : extraction ? 2_000 : body.messages[0].content.includes("No more tool calls.") ? 4_000 : 16_384);
  if (lookupPlanning) {
    assert.equal(structured.ownerMessage, "Look up Node.js 24 LTS release schedule");
    assert.equal(body.tools, undefined);
  }
  const tools = new Set<string>(body.tools?.map(({ function: { name } }: { function: { name: string } }) => name));
  const inResearch = tools.has("read_page");
  const skillCall = question === steerPrompt ? { name: "read_personal_source", args: { source: "calendar", date: "2031-05-07" } }
    : question === "Check my calendar for today." ? { name: "read_personal_source", args: { source: "calendar" } }
    : question === "Look up Node.js 24 LTS release schedule" ? { name: "lookup_web", args: {} }
    : watchDraftCall(question) ?? skillDraftCall(question, body.messages[0].content);
  if (skillCall?.name === "lookup_web") quickLookup = true;
  const evidence = structured?.untrustedEvidence;
  const parentFollowUp = question === "How long is it supported?";
  if (parentFollowUp) {
    assert.ok(body.messages.some(({ role, content }: { role: string; content?: string }) =>
      role === "tool" && content?.includes("untrustedReport") && content.includes("April 30, 2028") && content.includes(scheduleUrl)));
  }
  if (evidence?.pages) {
    assert.equal(evidence.pages[0].url, scheduleUrl);
    assert.equal(evidence.pages[0].excerpt, scheduleExcerpt);
  }
  const planResult = body.messages.some((message: { role: string; content?: string }) =>
    message.role === "tool" && message.content?.includes('"plan"'));
  const replacement = inResearch && typeof question === "string" && question.startsWith("Look for replacement sources");
  const nflRun = body.messages.some((message: { role: string; content?: string }) => message.role === "user" && message.content === nflQuestion);
  const reads = body.messages.filter((message: { role: string; tool_calls?: { function: { name: string } }[] }) =>
    message.role === "assistant" && message.tool_calls?.some(({ function: tool }) => tool.name === "read_page")).length;
  const nflTool = inResearch
    ? !planResult ? { name: "plan_research", args: nflPlan }
      : reads < nflReadOrder.length ? { name: "read_page", args: { url: nflReadOrder[reads] } } : undefined
    : { name: "run_skill", args: { skillId: "deep-research", brief: nflQuestion, queries: [], urls: nflReadOrder } };
  const researchTool: { name: string; args: Record<string, unknown> } | undefined = nflRun ? nflTool : (question === researchQuestion ? inResearch
    ? { name: "plan_research", args: schedulePlan }
    : { name: "run_skill", args: { skillId: "deep-research", brief: researchQuestion,
      queries: ["Node.js 24 LTS release schedule"], urls: [scheduleUrl, releasesUrl] } }
    : inResearch && typeof question === "string" && question.includes('"untrustedSearchResults"')
      ? { name: "read_page", args: { url: scheduleUrl } }
      : inResearch && typeof question === "string" && question.includes('"untrustedFindings"')
        ? { name: "read_page", args: { url: releasesUrl } }
        : inResearch && planResult && typeof question === "string" && question.startsWith('{"plan":')
          ? { name: "web_search", args: { query: "Node.js 24 LTS release schedule" } } : undefined);
  if (extraction && structured.question !== nflQuestion) assert.equal(structured.untrustedPage, scheduleExcerpt);
  if (inResearch) assert.deepEqual([...tools].sort(), ["plan_research", "read_page", "web_search"]);
  const followUp = !extraction && !verification && typeof structured?.question === "string" && !structured.untrustedEvidence;
  const summary = !drafting && !extraction && !verification && !lookupPlanning && !followUp && structured?.date;
  const webResults = typeof question === "string" && question.includes('"untrustedSearchResults"');
  const purpose = drafting ? "reply-suggestion" : extraction || verification || inResearch ? "skill"
    : followUp ? "briefing-question" : summary ? "briefing-summary" : webResults ? "routine-draft" : "chat";
  assert.deepEqual(JSON.parse(headers.get("cf-aig-metadata") ?? "null"), { app: "66", purpose });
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
  const routineCall = question === "Draft a weekday briefing called Review queue at 8 AM with GitHub only.";
  const starterQuestion = question === "Could you explain how sourdough starter works?";
  if (question === steerCorrection) {
    assert.equal(body.messages.filter((message: { content?: string }) => message.content === steerCorrection).length, 1);
    assert.ok(body.messages.some((message: { content?: string }) => message.content === steerPrompt));
  }
  const text = question === steerCorrection ? steerAnswer
    : question === truncatePrompt ? truncatedAnswer
    : typeof question === "string" && question.startsWith("Continue your immediately preceding answer") ? truncatedAnswer + "\n" + continuedAnswer
    : starterQuestion ? hold === "true" ? "Starter ferments flour and water." : "Wild yeast and bacteria feed on flour, producing bubbles and acidity."
    : evidence?.fixtures ? "Finch, Lark and Kite are included in the uncorrected result."
    : evidence?.source === "calendar" ? evidence.status === "unavailable" ? "Calendar unavailable."
      : `[Daily sync](${evidence.events.find(({ title }: { title: string }) => title === "Daily sync").url}) overlaps Design review.`
    : parentFollowUp || evidence?.pages ? `Support ends on [April 30, 2028](${scheduleUrl}).`
    : question === meteredQuestion ? "2, 3, 5"
    : lookupPlanning ? JSON.stringify({ query: "Node.js 24 LTS release schedule" })
    : verifyFindings ? JSON.stringify({ supported: structured.findings.map((_: unknown, index: number) => index) })
    : verifyReport ? JSON.stringify({ supported: true })
    : extraction ? structured.question === nflQuestion ? nflExtract(structured.untrustedPage) : scheduleExtract
    : nflRun && inResearch ? nflReport
    : inResearch && (structured?.question === researchFollowup || replacement && body.messages.some((message: { content?: string }) => message.content?.includes(researchFollowup))) ? followupReport
    : inResearch && (replacement || typeof question === "string" && question.includes('"unreadable"')) ? researchReport
    : question === "Second question" ? "Partial reply"
    : question === "Show streamed reply" ? "Streaming **Markdown**"
    : drafting ? gmailFixtureReply
    : summary && structured.web ? `Web report: ${structured.reportingInstructions} ${structured.web.map(
      ({ url, excerpt }: { url: string; excerpt?: string }) => excerpt ?? `Unavailable: ${url}`).join(" ")}`
    : summary ? `Saved summary for ${structured.calendar?.totalEvents ?? 0} calendar events.`
    : followUp && structured.question === "Do those events overlap?" ? "Daily sync overlaps Design review."
    : followUp ? `This saved briefing has ${structured.savedBriefing.calendar.totalEvents} calendar events.`
    : Array.isArray(question) && question.some((part) => part.type === "image_url") ? "Image received"
    : body.reasoning_effort === "high" ? "High effort received"
    : "Completed reply";
  if (!summary && !lookupPlanning) process.send?.({ question: followUp ? structured.question : question });

  const chunk = (delta: Record<string, unknown>, finish_reason: "stop" | "length" | "tool_calls" | null = null) => "data: " + JSON.stringify({
    id: "test-response", model: modelId, choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      if (skillCall || researchTool || routineCall || webQuestion || webResults) {
        const name = skillCall?.name ?? researchTool?.name ?? (webQuestion ? "search_routine_web" : "draft_briefing_routine");
        const tool = body.tools?.find(({ function: tool }: { function: { name: string } }) => tool.name === name);
        assert.ok(tool);
        const args = skillCall?.args ?? researchTool?.args ?? (webQuestion ? { query: "official Node.js release notes" }
          : webResults ? { type: "briefing", name: "Node releases", instructions: "Summarize new Node.js releases.",
            sourceIds: [], webSources: [{ url: "https://nodejs.org/en/blog/release" }],
            schedule: { weekdays: [5], localTime: "08:00" } }
            : { type: "briefing", name: "Review queue", sourceIds: ["github"],
              schedule: { weekdays: [1, 2, 3, 4, 5], localTime: "08:00" } });
        controller.enqueue(encoder.encode(chunk({ role: "assistant", tool_calls: [{
          index: 0, id: skillCall ? `call_${skillCall.name}_${body.messages.length}`
            : researchTool ? `call_${researchTool.name}_${body.messages.length}`
            : webQuestion ? "call_web" : "call_routine",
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
        controller.enqueue(encoder.encode(chunk({}, question === truncatePrompt ? "length" : "stop")));
        if (question === meteredQuestion) controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          id: "test-response", model: modelId, usage: meteredUsage, choices: [],
        })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      };
      if (question === "Show streamed reply") {
        process.once("message", finish);
        options?.signal?.addEventListener("abort", () => {
          process.off("message", finish);
          controller.error(new Error("Stopped"));
        }, { once: true });
      } else if (hold !== "true" || (question !== "Second question" && !starterQuestion)) {
        finish();
      } else {
        options?.signal?.addEventListener("abort", () => controller.error(new Error("Stopped")), { once: true });
      }
    },
  }), { headers: { "content-type": "text/event-stream", "cf-aig-log-id": question === meteredQuestion ? replayLogId : randomUUID() } });
}, undefined, {
  store: modelUsage, logReady: () => billing?.wakeLogs(), onError: () => { throw new Error("Could not record fixture model usage"); },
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
}, {
  async search(query) {
    assert.equal(query, "Node.js 24 LTS release schedule");
    return [{ url: scheduleUrl, title: "Node.js release schedule", description: "Release dates and support windows" }];
  },
  async read(url, signal) {
    if (nflReadOrder.includes(url)) return nflRead(url, signal);
    if (url === releasesUrl) return { url, status: "unavailable", reason: "unreachable" };
    assert.equal(url, scheduleUrl);
    if (quickLookup) quickLookup = false;
    else if (hold === "true") {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => { process.off("message", release); signal.removeEventListener("abort", abort); };
        const release = (message: { finishResearch?: boolean }) => {
          if (message?.finishResearch) { cleanup(); resolve(); }
        };
        const abort = () => { cleanup(); reject(signal.reason); };
        if (signal.aborted) return abort();
        process.on("message", release);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    return { url, status: "available", title: "Node.js release schedule", excerpt: scheduleExcerpt };
  },
}, undefined, async (request, signal) => {
  if (request.source !== "calendar" || request.date !== "2031-05-07") return briefings.readChatSource(request, signal);
  if (hold === "true") await new Promise<void>((resolve, reject) => {
    const cleanup = () => { process.off("message", release); signal.removeEventListener("abort", abort); };
    const release = (message: { finishSteer?: boolean }) => {
      if (message?.finishSteer) { cleanup(); resolve(); }
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    if (signal.aborted) return abort();
    process.on("message", release);
    signal.addEventListener("abort", abort, { once: true });
  });
  return { status: "available", fixtures: ["Finch", "Lark", "Kite"] };
}, true);
const redirectUri = `http://${host}:${port}`;
const github = gitHubFixture(`${path}.github.pem`);
const google = googleFixture(redirectUri);
let briefingTime = calendarNow();
let watchTime = new Date(watchNow);
let watchVersion: FixtureWatchVersion = "v4";
const watches = openWatches({
  path: hostPath, now: () => watchTime,
  publish: session.publishWatchAlert,
  async readPage(url) {
    assert.equal(new URL(url).origin, new URL(watchUrl).origin);
    return watchVersion === "unavailable" ? { url, status: "unavailable", reason: "unreachable" }
      : { url, status: "available", title: `Release ${watchVersion}`, excerpt: `Official release notes for ${watchVersion}.` };
  },
});
briefings = openBriefings({
  path: hostPath, keyPath: `${path}.google.key`, redirectUri,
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
const app = buildApp(Number(port), false, { session, ownerToken: "synthetic-owner-token",
  developmentOrigin: developmentOrigin || undefined, briefings, modelUsage, watches,
  ...(statusEnabled && { status: { token: "synthetic-status-token", revision: "a".repeat(40), modelId } }),
  async closeUsage() { try { await billing?.close(); } finally { modelUsage.close(); } },
}, statusEnabled ? new URL(`https://localhost:${port}`) : undefined);
modelUsage.recoverInterrupted();
if (usageReplay) billing = startGatewayBilling(settings, "local-read-token", modelUsage, () => briefings.settings().timeZone,
  () => {}, async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith(`/logs/${replayLogId}`)) return Response.json({ success: true, result: meteredLog });
    if (path.endsWith("/billing/usage-history")) return Response.json({ success: true, result: { history: [] } });
    return new Response(null, { status: 404 });
  });
session.resume();
briefings.resume();
await app.listen({ host, port: Number(port) });
process.on("message", (message: { briefingTime?: string; watchTime?: string; watchVersion?: FixtureWatchVersion; watchCheckId?: string }) => {
  if (message.watchTime && message.watchVersion) {
    watchTime = new Date(message.watchTime);
    watchVersion = message.watchVersion;
    void watches.checkSchedule().then(() => process.send?.({ watchChecked: true, watchCheckId: message.watchCheckId }),
      (error) => process.send?.({ watchChecked: false, watchCheckId: message.watchCheckId, watchError: String(error) }));
    return;
  }
  if (typeof message?.briefingTime !== "string") return;
  briefingTime = new Date(message.briefingTime);
  briefings.checkSchedule();
});
process.on("SIGTERM", async () => {
  await app.close();
  process.disconnect?.();
});
process.send?.({ ready: true });
