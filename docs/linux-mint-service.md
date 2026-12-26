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

Use `systemctl status 66.service` to check the service and `journalctl -u 66.service -b` to find its loopback URL. Append `/healthz` for HTTP liveness. Open the chat URL from the Mint host and sign in as `owner` with the configured token. Send a synthetic prompt first and verify that the selected gateway and model handled the request.

## Conversation data

Chat transcripts and compaction summaries may include personal data. Treat the state directory, chat exports, and backups as private. Use **Export chat** to save the conversation as JSON. For a restorable snapshot, use SQLite’s backup API and store the snapshot encrypted off-host. Restore into a separate state directory and test it with simulated inference before upgrading Pi. Stop the service before replacing its database with a verified backup.
