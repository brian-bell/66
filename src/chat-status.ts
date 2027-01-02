import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { statusRow, type StatusRow } from "./status.ts";

export function openChatStatus(path: string) {
  let db: DatabaseSync | undefined;
  let write: StatementSync | undefined;
  let read: StatementSync | undefined;
  try {
    db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS status_chat (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), outcome TEXT NOT NULL, at INTEGER NOT NULL
      );`);
    write = db.prepare(`INSERT INTO status_chat VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET outcome = excluded.outcome, at = excluded.at WHERE excluded.at >= status_chat.at`);
    read = db.prepare("SELECT outcome, at FROM status_chat WHERE singleton = 1");
  } catch {
    // The observer is optional even if its storage is unavailable.
  }
  let reliable = Boolean(write && read);
  const extension = defineExtension({ name: "66.chat-status", hooks: [hook(GenerationTask, {
    async onRunEnd(end, api, context) {
      const at = api.now();
      let outcome: StatusRow["outcome"];
      try {
        if (end.kind === "answered") {
          if (end.reason !== "answer") return;
          const answer = (await api.entry(end.answer, context))?.model?.find(({ role }) => role === "assistant");
          const visible = answer?.content.some((part) => part.type === "text" && part.text.trim());
          outcome = end.cut === "aborted" ? "stopped" : end.cut || !visible ? "failed"
            : answer.stopReason === "stop" ? "success" : "partial";
        } else {
          if (end.reason === "nothing_to_answer" || end.reason === "reset") return;
          outcome = end.reason === "aborted" || end.reason === "interrupted" ? "stopped" : "failed";
        }
        write?.run(outcome, at);
        reliable = Boolean(write);
      } catch { reliable = false; }
    },
  })] });
  return {
    extension,
    status() {
      if (!reliable) return statusRow("unknown", "missing_telemetry");
      const row = read?.get();
      if (!row) return statusRow("no_recent_evidence", "no_runs");
      const at = Number(row.at);
      if (row.outcome === "success") return statusRow("success", "reply_completed", at);
      if (row.outcome === "partial") return statusRow("partial", "reply_partial", at);
      if (row.outcome === "stopped") return statusRow("stopped", "reply_stopped", at);
      return statusRow("failed", "reply_failed", at);
    },
    close() { db?.close(); },
  };
}
