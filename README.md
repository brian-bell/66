# 66

A single-owner personal assistant for Linux Mint. This scaffold provides a loopback Fastify service, a Pi Durable adapter, and an offline SQLite compatibility check.

## Run locally

Use the Node.js 24 LTS version in `.nvmrc`.

```sh
nvm use
npm ci
npm run dev
```

From another terminal:

```sh
curl --fail http://127.0.0.1:3066/healthz
```

The service binds to IPv4 loopback. Copy `.env.example` to `.env` to override the development port. Update the URL to match. The health endpoint reports HTTP process liveness. The Pi adapter runs in the offline test, and the HTTP process serves only the health endpoint.

```sh
npm run check
npm test
npm run build
npm start
```

Set `PORT` in the process environment to override the compiled service's default. The tests use a simulated provider and a temporary SQLite file. They need no credentials or external API access.

## Linux Mint service

The [systemd unit](deploy/66.service) expects Node 24 at `/usr/bin/node`, compiled code and production npm dependencies in `/opt/66`, and a system user and group named `assistant66`. Adjust `ExecStart` if Node is installed at a different system-wide path. The unit runs as `assistant66` and reserves `/var/lib/66` for private state when Phase 1 connects the runtime. [systemd service execution settings](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)

For an initial install, build in the checkout with `npm ci && npm run build`. Install the build and production dependencies as an administrator in `/opt/66`.

```sh
sudo useradd --system --user-group --shell /usr/sbin/nologin assistant66
sudo install -d -m 0755 /opt/66
sudo cp -R dist package.json package-lock.json .npmrc /opt/66/
sudo /usr/bin/npm --prefix /opt/66 ci --omit=dev
sudo install -m 0644 deploy/66.service /etc/systemd/system/66.service
sudo systemctl daemon-reload
sudo systemctl enable --now 66.service
curl --fail http://127.0.0.1:3066/healthz
```

For a port override, set `PORT` in `/etc/66/service.env` and restart the unit. Keep this scaffold on loopback. Phase 1 adds owner authentication before exposing any conversation data.

## Phase 1

See the [implementation plan and acceptance checks](docs/phase-1.md). The design source is `~/dev/docs/66/agent-design.md`.
