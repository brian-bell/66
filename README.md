# 66

A single-owner personal assistant for Linux Mint. Chat streams through Cloudflare AI Gateway and persists locally.

Copy [.env.example](.env.example) to `.env` and fill in the owner and gateway settings. Open the Vite URL printed by `npm run dev` and sign in as `owner` with `OWNER_TOKEN`.

```sh
nvm use
npm ci
npm run dev
```

Run `npm run check` and `npm test`. For browser tests, run `npx playwright install chromium` and `npm run test:browser`. Build with `npm run build` and serve the build with `npm start` using the settings in your environment. [Linux Mint service guide](docs/linux-mint-service.md)

Run the standalone UI prototype with `npm ci --prefix mock` and `npm run mock`. It uses simulated data stored in the browser.
