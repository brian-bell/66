import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import type { GitHubSettings } from "../../../../shared/contracts/briefing.ts";
import { githubSettings, saveGitHubSettings } from "../../api/briefing.ts";

const connectionStatus = {
  missing: "GitHub App credentials required",
  invalid: "Check the GitHub App ID and private key",
  configured: "GitHub App credentials loaded",
};

function GitHubForm({ settings }: { settings: GitHubSettings }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: saveGitHubSettings,
    networkMode: "always",
    onSuccess: (next) => client.setQueryData(githubSettings.queryKey, next),
  });

  function savePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save.mutate({
      login: String(fields.get("login") ?? "").trim(),
      teams: String(fields.get("teams") ?? "").split(/\r?\n/).map((part) => part.trim()).filter(Boolean),
    });
  }

  return (
    <form className="connection-form" onSubmit={savePreferences}>
      <label htmlFor="github-login">GitHub username</label>
      <input id="github-login" name="login" defaultValue={settings.login} autoCapitalize="none" spellCheck={false}
        aria-describedby="github-login-help" />
      <p id="github-login-help" className="muted">66 discovers repositories the GitHub App can access under this account each time you run the briefing.</p>
      <label htmlFor="github-teams">Review teams (optional)</label>
      <textarea id="github-teams" name="teams" defaultValue={settings.teams.join("\n")} rows={2} placeholder="org/team-slug"
        autoCapitalize="none" spellCheck={false} aria-describedby="github-teams-help" />
      <p id="github-teams-help" className="muted">Enter one org/team-slug per line for teams you belong to.</p>
      <button className="briefing-button" type="submit" disabled={save.isPending}>Save GitHub settings</button>
      {save.isSuccess && <p role="status">GitHub settings saved.</p>}
      {save.isError && <p role="alert">Couldn’t save GitHub settings. Check the username and team slugs.</p>}
    </form>
  );
}

export function GitHubConnection() {
  const { data, isError, refetch } = useQuery(githubSettings);
  return (
    <section className="briefing-result" aria-labelledby="github-connection">
      <h3 id="github-connection">GitHub</h3>
      {isError && <p role="alert">Couldn’t load GitHub settings. <button type="button" onClick={() => void refetch()}>Try again</button></p>}
      {data && (
        <>
          <p className="muted">{connectionStatus[data.credentials]}</p>
          {data.credentials !== "configured" && (
            <p>Set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH in the 66 environment file and restart the service.</p>
          )}
          <GitHubForm settings={data} />
        </>
      )}
    </section>
  );
}
