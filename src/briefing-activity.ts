import type { BriefingActivity } from "../shared/contracts/activity.ts";
import type { BriefingRun } from "../shared/contracts/briefing.ts";

export function briefingActivity(run: BriefingRun, scheduledAt?: string): BriefingActivity {
  const { requestId, conversationId, requestedAt, timeZone } = run;
  const entry = { requestId, conversationId, requestedAt, timeZone, scheduledAt, routineName: run.routineName };
  if (run.status !== "completed") {
    return { ...entry, status: run.status, reason: run.status === "interrupted" ? "Collection stopped" : undefined };
  }
  if (run.summary?.status === "pending") return { ...entry, status: "running" };

  const sources = [
    { name: "Calendar", result: run.calendar },
    { name: "Gmail", result: run.gmail },
    { name: "GitHub", result: run.github },
  ].filter(({ result }) => result && result.reason !== "unconfigured" && result.reason !== "setup" && result.reason !== "excluded");
  const gaps = sources.flatMap(({ name, result }) =>
    result?.status === "unavailable" ? [`${name} unavailable`]
      : result?.status === "partial" ? [`${name} incomplete`] : []);
  if (!sources.some(({ result }) => result?.status === "available" || result?.status === "partial")) {
    return { ...entry, status: "failed", reason: gaps.join(" · ") || "No sources configured" };
  }
  if (run.summary?.status === "failed") gaps.push("AI summary unavailable");
  return gaps.length ? { ...entry, status: "partial", reason: gaps.join(" · ") } : { ...entry, status: "succeeded" };
}
