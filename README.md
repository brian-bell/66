# 66

A single-owner personal assistant for Linux Mint.

```sh
nvm use
npm ci
npm run dev
```

Use the loopback address printed at startup and append `/healthz` to check the service. See [the environment example](.env.example) to configure the port.

Run `npm run check`, `npm test`, and `npm run build` to verify changes. Use `npm start` to run the build. For deployment, see the [Linux Mint service guide](docs/linux-mint-service.md).
