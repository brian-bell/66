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

The [example configuration](../.env.example) selects a reasoning model with image input. Existing installations keep their configured model. The [gateway adapter](../src/gateway.ts) selects the transport and capabilities from the configured model ID. Set `GATEWAY_API`, `GATEWAY_REASONING` and `GATEWAY_IMAGES` to override detection. Confirm the model and endpoint are available on your account before switching. Use provider-supported values for `GATEWAY_CONTEXT_WINDOW` and `GATEWAY_OUTPUT_TOKENS`. Larger budgets and extra reasoning can increase cost and latency.

Use `systemctl status 66.service` to check the service and `journalctl -u 66.service -b` to find its loopback URL. Append `/healthz` for HTTP liveness. Open the chat URL from the Mint host and enter `OWNER_TOKEN` as your API key. With the gateway environment loaded, run `npm run test:gateway` for a billable smoke test. It uses disposable local storage, a synthetic calendar and a saved decision. It does not access your conversations or connected accounts. Run `npm run test:continuity` for a longer billable evaluation of multi-turn corrections, profile changes, hostile mail, restarts and cross-chat recall. This also uses synthetic data in disposable storage. It reports per-turn timings and failed expectations.

Look for `Pi harness report` in the service journal when investigating runtime faults. These lines include only the report kind and, when available, the reason, task kind, and extension. They omit error text and provider content.

## Connect briefing sources

For Google Calendar, use a Desktop app OAuth client in the Google Cloud project with Calendar API enabled. Add its client ID and secret to the service environment using the names in the [environment example](../.env.example). Restart 66, then use **Connections → Connect Google** from a browser on the Mint host so the loopback callback can reach 66. Set the briefing time zone and calendar IDs on the same screen. [Google desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app)

For Gmail, enable the Gmail API in the same project and use **Connections → Connect Gmail** to grant read-only access with the same OAuth client. Set the Gmail search on the same screen. [Enable Google Workspace APIs](https://developers.google.com/workspace/guides/enable-apis)

For GitHub, register a private GitHub App under your personal account. Disable the webhook and grant **Pull requests: Read-only**. Choose the repositories the installation can access. Generate its private key and store it outside the repository in a file readable by the service account. Set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY_PATH` in the service environment, restart 66, and enter your login under **Connections → GitHub**. Each briefing discovers the repositories the app can access under that account. Use the GitHub App installation settings to change repository access. [Install your GitHub App](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app)

Pull request check watches also need **Checks: Read-only** and **Commit statuses: Read-only**. Review and accept the permission update on the existing installation. The watch preview shows a coverage gap if the app cannot read either check feed. [Check runs](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference) · [Commit statuses](https://docs.github.com/en/rest/commits/statuses#list-commit-statuses-for-a-reference)

## Model usage and billing

**Activity → Model usage** shows request counts, reported tokens, and Cloudflare’s estimated cost by model and purpose. For a custom interval, the authenticated `GET /api/model-usage` accepts `from` and `to` as ISO timestamps with offsets (`from` inclusive, `to` exclusive). Activity’s preset dates follow the briefing time zone.

For cost and billing, optionally set `CLOUDFLARE_AI_GATEWAY_READ_TOKEN` in the service environment. Use a separate token restricted to the existing Cloudflare account. Cloudflare documents AI Gateway Metadata Read for the Logs and Billing APIs. Use AI Gateway Read only if needed and approved. The broader permission can run inference and read other gateways’ settings, provider key details, and retained payloads on the account. Without a working read token, 66 still records reported usage, but cannot confirm estimated costs or actual charges.

The request ledger records model identifiers, purposes, counts, outcomes, and log IDs as 66 makes requests. It excludes prompts and replies and starts with the first request on a release that supports usage tracking. 66 skips the gateway cache and turns off payload logging on each request. The usage table shows a dash when a count is missing, including on some interrupted streams.

Actual charges are in US dollars for **every app on the Cloudflare account**. They cover reported, completed billing hours. 66 re-reads recent hours for late charges using the window in the [billing integration](../src/gateway-billing.ts). Standard Workers AI billing is outside AI Gateway billing. Invoice previews, when readable, are kept as daily account-wide snapshots. The API only breaks them down when Cloudflare identifies models and there are comparable snapshots in the range. Activity never assigns shared account charges to 66’s model rows.

## Back up and restore service state

The [shipped unit](../deploy/66.service) sets `StateDirectory=66`, so the system service uses `/var/lib/66`. If you customized the unit, check its effective state directory first. Do not use the development `./data` directory for the installed service. The backup set contains:

- `pi.sqlite` — durable chat state.
- `pi.sqlite.host.sqlite` — service state, including briefing references to durable chat IDs, encrypted Google tokens, attached files and output revisions.
- `google-calendar.key` — the key for both Calendar and Gmail tokens. It is created on first successful Google authorization. Record its absence in the set only if the instance has never created it. If you expect a key and it is missing, stop and investigate; a new key cannot decrypt the saved tokens.

### Back up

1. Run `sudo systemctl stop 66.service`. Confirm `systemctl is-active 66.service` reports `inactive` before taking either snapshot, and keep the service stopped until you have captured all members of the set.
2. As root, use an empty staging directory with mode `0700` and set `umask 077` before creating files. Run the following from that directory, adjusting the source paths if you customized the unit:

   ```sh
   sqlite3 -readonly '/var/lib/66/pi.sqlite' '.backup pi.sqlite'
   sqlite3 -readonly '/var/lib/66/pi.sqlite.host.sqlite' '.backup pi.sqlite.host.sqlite'
   ```

   Do not copy the live database files or bundle their journal sidecars. The SQLite backups stand on their own. Copy `google-calendar.key` from the same stopped instance into staging if present. If any copy fails, discard the incomplete set rather than filling it in from a different backup.
3. Package the staging contents as **one archive**, including the note if no key exists, and use an authenticated encryption tool such as `age` to encrypt it. Keep the decryption credential separate from the archive. Decrypt a test copy into a fresh private directory and verify the members against staging. Run `sqlite3 -readonly 'pi.sqlite' 'PRAGMA integrity_check;'` and the same check on `pi.sqlite.host.sqlite`; both must return `ok`. Store only the encrypted archive off-host, remove the plaintext staging and test copies, and start the service again with `sudo systemctl start 66.service`.

### Restore

1. Decrypt **one verified archive** into a new private directory. Check both databases as above and confirm the key is present or its original absence is recorded. Never mix dates or restore one database beside the current other database: reused chat IDs can send a briefing to the wrong conversation. Never substitute the destination’s Google key for the archived one.
2. Before putting the archive into service, rehearse in a separate state directory with simulated inference and no live Google requests. Check that saved conversations and their associated briefings still match.
3. Stop `66.service` and confirm it is `inactive` as for backup. Move the entire current state directory aside, keeping it private as a rollback set. Create an empty directory at the configured state path and install both databases and, if archived, the key there. Do not carry over any old SQLite journals, writer-lock files, or keys. For the shipped unit, make the directory and files owned by `assistant66:assistant66`, with directory mode `0700` and file mode `0600`.
4. Start the service only after the full set is in place. Check `systemctl status 66.service`, `/healthz`, and the expected conversations and briefings. If you need to roll back, stop the service and put the entire saved state directory back before starting it again.
