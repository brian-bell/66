import { queryOptions } from "@tanstack/react-query";
import type { OwnerProfile } from "../../../shared/contracts/owner-profile.ts";
import { apiFetch } from "./auth.ts";

const path = "/api/settings/profile";

export const ownerProfileQuery = queryOptions({
  queryKey: ["owner-profile"],
  queryFn: async ({ signal }): Promise<OwnerProfile> => {
    const response = await apiFetch(path, { signal });
    if (!response.ok) throw new Error("Couldn’t load your profile.");
    return response.json();
  },
});

export async function saveOwnerProfile(profile: string): Promise<OwnerProfile> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const reason = typeof result?.error === "string" ? result.error : "Try again.";
    throw new Error(`Couldn’t save your profile. ${reason}`);
  }
  return response.json();
}
