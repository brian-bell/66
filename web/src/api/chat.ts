import type { Turn, TurnAccepted } from "../../../shared/contracts/chat.ts";

export const transcriptKey = ["chat", "current", "transcript"] as const;
export const exportUrl = "/api/chat/export";
export const eventUrl = "/api/chat/events";

export class ChatRequestError extends Error {
  constructor(readonly status: number) {
    super(`Chat request returned ${status}`);
  }
}

export async function submitTurn(turn: Turn): Promise<TurnAccepted> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(turn),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new ChatRequestError(response.status);
  const accepted: TurnAccepted = await response.json();
  return accepted;
}
