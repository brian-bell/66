import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./test/browser",
  expect: { timeout: 12_000 },
  timeout: 45_000,
  use: {
    httpCredentials: { username: "owner", password: "synthetic-owner-token" },
    reducedMotion: "reduce",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "phone", use: { ...devices["iPhone 13"], defaultBrowserType: "chromium", deviceScaleFactor: 1 } },
  ],
});
