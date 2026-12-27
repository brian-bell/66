# Linux Mint service

The service runs under systemd as a dedicated user and listens on loopback. The unit defines the executable, service account, installation directory, environment file, and private state directory. [Systemd unit](../deploy/66.service)

## Initial install

Use the Node.js version specified in [.nvmrc](../.nvmrc) to build from the repository root. Install Node system-wide on the Mint host. If its executable is at a different path, set `ExecStart` in the installed unit accordingly before enabling the service.

```sh
(
  set -e
  npm ci
  npm run build

  release_dir=$(mktemp -d)
  trap 'rm -rf -- "$release_dir"' EXIT
  cp -R dist package.json package-lock.json .npmrc "$release_dir/"
  mkdir "$release_dir/web"
  cp web/package.json "$release_dir/web/"
  (cd "$release_dir" && npm ci --omit=dev)

  sudo useradd --system --user-group --shell /usr/sbin/nologin assistant66
  sudo install -d /opt/66
  sudo cp -R "$release_dir"/. /opt/66/
  sudo install -m 0644 deploy/66.service /etc/systemd/system/66.service
  sudo install -d -m 0755 /etc/66
  sudo install -m 0600 .env.example /etc/66/service.env
  sudoedit /etc/66/service.env
  sudo systemctl daemon-reload
  sudo systemctl enable --now 66.service
)
```

## Configuration and checks

Fill in the owner token and gateway settings in `/etc/66/service.env`. Set `GATEWAY_MODEL` to a model that supports streaming with the OpenAI-compatible REST API and select its gateway explicitly. Disable caching and payload logging on that gateway, and check the model provider’s retention policy. Run `sudo systemctl restart 66.service` after editing the environment file. [Environment example](../.env.example) · [Cloudflare AI Gateway REST API](https://developers.cloudflare.com/ai-gateway/usage/rest-api/)

Use `systemctl status 66.service` to check the service and `journalctl -u 66.service -b` to find its loopback URL. Append `/healthz` for HTTP liveness. Open the chat URL from the Mint host and enter `OWNER_TOKEN` as your API key. Send a synthetic prompt first and verify that the selected gateway and model handled the request.

Look for `Pi harness report` in the service journal when investigating runtime faults. These lines include only the report kind and, when available, the reason, task kind, and extension. They omit error text and provider content.

## Model usage and billing

**Activity → Model usage** shows request counts, reported tokens, and Cloudflare’s estimated cost by model and purpose. For a custom interval, the authenticated `GET /api/model-usage` accepts `from` and `to` as ISO timestamps with offsets (`from` inclusive, `to` exclusive). Activity’s preset dates follow the briefing time zone.

For cost and billing, optionally set `CLOUDFLARE_AI_GATEWAY_READ_TOKEN` in the service environment. Use a separate token restricted to the existing Cloudflare account. Cloudflare documents AI Gateway Metadata Read for the Logs and Billing APIs; use AI Gateway Read only if needed and approved. The broader permission can run inference and read other gateways’ settings, provider key details, and retained payloads on the account. Without a working read token, 66 still records reported usage, but cannot confirm estimated costs or actual charges.

The request ledger stores model identifiers, purposes, counts, outcomes and log IDs, not prompts or replies. 66 explicitly skips the gateway cache and turns off payload logging on each request. Recording starts at release; it does not import earlier requests. Missing counts, including on interrupted streams, are not zero.

Actual charges are in US dollars for **every app on the Cloudflare account**. They cover only reported, completed billing hours; 66 re-reads the latest two days for late charges. Standard Workers AI billing is outside AI Gateway billing. Invoice previews, when readable, are kept as daily account-wide snapshots. The API only breaks them down when Cloudflare identifies models and there are comparable snapshots in the range. Activity never assigns shared account charges to 66’s model rows.

## Chat skills

Ask for in-depth research in chat, then choose **Start** on the Deep research offer. The run works in a separate chat; **Open report** shows the findings and sources, and follow-up questions go in that chat.

Ask 66 in chat to make, change, turn off, turn back on, or remove a skill. Review the draft and choose **Save** before it takes effect. You can change Deep research the same way. The card shows the code-enforced limits for each run. If a draft is out of date, reload it and ask for a fresh draft rather than overwriting the newer revision.

66 sends skill names and descriptions to the gateway model in ordinary chats so it can offer a match. It also sends settings when the model reads a skill you are managing, and instructions when you start a run. Keep secrets out of skill settings.

Skills that search the web need `BRAVE_SEARCH_API_KEY`. After you start a run with that ability, 66 sends search queries derived from your request to Brave. It sends your question, public page text for extraction, and the resulting structured findings to the configured gateway model. Skills do not use Calendar, Gmail, GitHub or other private sources. Avoid putting sensitive information in a web skill request.

For the manual Calendar briefing, use a Desktop app OAuth client in the Google Cloud project with Calendar API enabled. Add its client ID and secret to the service environment using the names in the [environment example](../.env.example). Restart 66, then use **Connections → Connect Google** from a browser on the Mint host so the loopback callback can reach 66. Set the briefing time zone and calendar IDs on the same screen. [Google desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app)

For Gmail, enable the Gmail API in the same project and use **Connections → Connect Gmail** to grant read-only access with the existing OAuth client. Set the Gmail search on the same screen. Briefings save matching headers and links. **Generate reply suggestion** sends an excerpt from the selected email and your saved profile, if any, to the configured gateway. [Enable Google Workspace APIs](https://developers.google.com/workspace/guides/enable-apis)

For GitHub, register a private GitHub App under your personal account. Disable the webhook and grant **Pull requests: Read-only**. Choose the repositories the installation can access. Generate its private key and store it outside the repository in a file readable by the service account. Set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY_PATH` in the service environment, restart 66, and enter your login under **Connections → GitHub**. Each briefing discovers the repositories the app can access under that account. Use the GitHub App installation settings to change repository access. [Install your GitHub App](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app)

## Chat and morning briefing

Use **New chat** in the header to start a conversation. Open the **Chat** menu to switch conversations or run the briefing. While reading earlier messages, use **Jump to latest** to return to the end of the transcript. Replies continue streaming while you read.

Choose **Run briefing** to open the dedicated Morning briefing conversation. The saved result shows the briefing date, a greeting, a short AI summary when available, and the status of each source. Calendar, Gmail, and GitHub start collapsed. Open a row to see its details and source links. An empty result means the source was checked successfully. Partial and unavailable results show coverage gaps or connection problems.

Ask a follow-up in the same chat. The composer shows which saved briefing the question will use. To ask about an older result, open **Earlier briefings** and choose **Ask about this briefing** on that run.

## Conversation data

The browser saves a verified owner API key in local storage as `66:api-key`. It sends the key as a bearer credential for authenticated requests, including live streams and exports. Use **Sign out** in the **Chat** menu to remove it from this browser. The client also removes a rejected key.

Use **Settings → About you** to tell 66 how you communicate, what you are working toward, and how you want it to help. 66 sends the saved profile to the configured gateway with every chat request, including follow-ups about saved briefings. Edits apply on the next request. The gateway also receives the profile for briefing summaries when it fits within the model’s context window. Summaries use it only to order supplied findings and shape the wording. Routine reporting instructions still apply, and summaries must identify partial or unavailable sources. 66 checks the summary for copied profile text and, on a match, generates it once more without the profile. Chat exports include profile text used in those chats, even if you later edit or clear the profile.

Chat transcripts and compaction summaries may include personal data. Treat the state directory, chat exports, and backups as private. Use **Export chat** to save the conversation as JSON. For a restorable snapshot, use SQLite’s backup API and store the snapshot encrypted off-host. Restore into a separate state directory and test it with simulated inference before upgrading Pi. Stop the service before replacing its database with a verified backup.
