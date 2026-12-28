# Repository instructions

- Keep progress tracking, status updates, and implementation checklists outside the repository.
- Keep the README minimal. Include the project purpose and essential commands.
- Use code comments only when absolutely necessary. Keep them concise.
- Avoid hard-coded numbers and section references in documentation when they can change frequently. Point to the authoritative file or document.

## Repository map

- [`src/`](src/) contains the Fastify service, Pi-backed chat, briefing schedules and integrations, and chat skills. Start at [`src/main.ts`](src/main.ts) for configuration and [`src/app.ts`](src/app.ts) for HTTP routes.
- [`web/`](web/) is the React and Vite client. [`shared/contracts/`](shared/contracts/) holds the TypeScript API contracts. Check the Swift API client and models in [`ios/66/`](ios/66/) when changing a response either client uses.
- [`test/`](test/) covers the service and includes Playwright tests in [`test/browser/`](test/browser/). Run the setup and checks in the [README](README.md). For browser tests, run `npx playwright install chromium` and `npm run test:browser`. The [CI workflow](.github/workflows/ci.yml) has the Linux setup.
- [`mock/`](mock/) is a standalone UI prototype with simulated data saved in the browser. Run `npm ci --prefix mock` and `npm run mock`.
