# 66

A single-owner personal assistant for Linux Mint with web and iPhone clients. Chat streams through Cloudflare AI Gateway and persists locally. Briefing routines can draw from Calendar, Gmail, GitHub, and public web sources.

Install the Node.js version in [.nvmrc](.nvmrc). Copy [.env.example](.env.example) to `.env` and fill in the owner and gateway settings.

```sh
nvm use
npm ci
npm run dev
```

Open the Vite URL and enter `OWNER_TOKEN` as your API key.

Run `npm run check` and `npm test` to verify changes. Run `npm run build` to build the service and web app, then `npm start` with the settings supplied in the process environment.

- [Using 66](docs/using-66.md)
- [Linux Mint service](docs/linux-mint-service.md)
- [Private service status](docs/status.md)
- [66 for iPhone](docs/ios.md)
