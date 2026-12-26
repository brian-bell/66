export const maxMessageLength = 8_000;

export type Turn = { text: string; requestId: string };
export type TurnAccepted = { submissionId: number; entryId?: number };

export type ChatMessage = {
  id: number;
  role: "user" | "assistant";
  text: string;
  incomplete: boolean;
};

export type Transcript = { messages: ChatMessage[]; earlier: boolean };
export type Progress = {
  status: "idle" | "running" | "interrupted" | "failed";
  partial: string;
};
