import { Memories } from "./Memories.tsx";
import { Projects } from "./Projects.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { maxOwnerProfileLength, ownerProfileLength, ownerProfileLengthError } from "../../../../shared/contracts/owner-profile.ts";
import { ownerProfileQuery, saveOwnerProfile } from "../../api/owner-profile.ts";
import { capabilitiesQuery } from "../../api/chat.ts";

const starter = `## Who I am
(work, home, daily life)

## How I talk and write
(humor, length, words you avoid)

## What I'm working toward

## How I want 66 to work with me
(direct or gentle, ask or suggest)`;

const formatCount = new Intl.NumberFormat("en-US");

export function OwnerProfile() {
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery(ownerProfileQuery);
  const { data: capabilities } = useQuery(capabilitiesQuery);
  const [draft, setDraft] = useState<string>();
  const save = useMutation({
    mutationFn: saveOwnerProfile,
    networkMode: "always",
    onSuccess: async (next) => {
      await client.cancelQueries({ queryKey: ownerProfileQuery.queryKey });
      client.setQueryData(ownerProfileQuery.queryKey, next);
      setDraft(undefined);
    },
  });
  const profile = draft ?? data?.profile ?? "";
  const length = ownerProfileLength(profile);
  const tooLong = length > maxOwnerProfileLength;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tooLong && !save.isPending) save.mutate(profile);
  }

  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content profile-settings">
        <h2>Settings</h2>
        <h3>About you</h3>
        <p id="profile-help" className="muted">66 uses your profile to personalize chats. Gmail reply suggestions use only general writing preferences from it.</p>
        {!data && (isError
          ? <p role="alert">Couldn’t load your profile. <button type="button" onClick={() => void refetch()}>Try again</button></p>
          : <p role="status">Loading profile…</p>)}
        {data && (
          <form onSubmit={submit}>
            <textarea aria-label="Your profile" aria-describedby={`profile-help profile-count${tooLong ? " profile-limit" : ""}`}
              aria-invalid={tooLong || undefined} value={profile} placeholder={starter} rows={10} readOnly={save.isPending}
              onChange={(event) => {
                setDraft(event.target.value);
                if (save.isSuccess || save.isError) save.reset();
              }} />
            <div className="profile-controls">
              <button className="briefing-button" type="submit" disabled={tooLong || save.isPending}>
                {save.isPending ? "Saving…" : "Save profile"}
              </button>
              <p id="profile-count" className="muted">{formatCount.format(length)} / {formatCount.format(maxOwnerProfileLength)} characters</p>
            </div>
            {tooLong && <p id="profile-limit" role="alert">{ownerProfileLengthError}</p>}
            {save.isSuccess && <p role="status">Profile saved.</p>}
            {save.isError && <p role="alert">{save.error.message}</p>}
          </form>
        )}
        <Memories />
        {capabilities?.privateContext && <Projects />}
      </div>
    </main>
  );
}
