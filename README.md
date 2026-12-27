# 66

A single-owner personal assistant for Linux Mint with durable chat and a morning briefing from Calendar, Gmail, and GitHub. Chat streams through Cloudflare AI Gateway and persists locally.

Copy [.env.example](.env.example) to `.env` and fill in the owner and gateway settings. Open the Vite URL printed by `npm run dev` and enter `OWNER_TOKEN` as your API key. 66 saves the key in this browser until you sign out.

```sh
nvm use
npm ci
npm run dev
```

Run `npm run check` and `npm test`. For browser tests, run `npx playwright install chromium` and `npm run test:browser`. Build with `npm run build` and serve the build with `npm start` using the settings in your environment. [Linux Mint service guide](docs/linux-mint-service.md)

Run the standalone UI prototype with `npm ci --prefix mock` and `npm run mock`. It uses simulated data stored in the browser.

[66 for iPhone](docs/ios.md): native build, simulator tests, and TestFlight installation.
Archive and upload `main` to internal TestFlight with `DEVELOPMENT_TEAM=YOUR_TEAM_ID ios/testflight.sh` (use `--provision` before creating the first app record).
