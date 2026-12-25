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
  npm --prefix "$release_dir" ci --omit=dev

  sudo useradd --system --user-group --shell /usr/sbin/nologin assistant66
  sudo install -d /opt/66
  sudo cp -R "$release_dir"/. /opt/66/
  sudo install -m 0644 deploy/66.service /etc/systemd/system/66.service
  sudo systemctl daemon-reload
  sudo systemctl enable --now 66.service
)
```

## Configuration and checks

To change the listening port, set `PORT` in `/etc/66/service.env` and run `sudo systemctl restart 66.service`. The environment file is optional. [Environment example](../.env.example)

Use `systemctl status 66.service` to check the service and `journalctl -u 66.service -b` to find its listening URL. Append `/healthz` to that URL and request it from the Mint host to check HTTP liveness.
