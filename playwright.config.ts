import { defineConfig } from "@playwright/test";

/** Expects a freshly set up stack on APP_URL (see README). */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 240_000,
  workers: 1,
  use: { baseURL: process.env.APP_URL ?? "http://localhost:3000", channel: process.env.PW_CHANNEL, launchOptions: { args: ["--no-sandbox"] }, screenshot: "only-on-failure" },
});
