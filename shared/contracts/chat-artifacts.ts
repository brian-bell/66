export const maxArtifactTitleLength = 140;
export const maxArtifactTextLength = 24_000;

export type ArtifactKind = "draft" | "comparison";
export type ArtifactRevision = { revision: number; text: string; createdAt: string };
export type ArtifactSummary = {
  id: string; kind: ArtifactKind; sourceTurnId: number; title: string; current: ArtifactRevision;
};
export type ChatArtifact = ArtifactSummary & { revisions: ArtifactRevision[] };
export type CreateArtifact = {
  kind: ArtifactKind; sourceTurnId: number; title: string; text: string; requestId: string;
};
export type ReviseArtifact = {
  baseRevision: number; requestId: string;
} & ({ text: string } | { undoRevision: number });
