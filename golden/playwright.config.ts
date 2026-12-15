import { defineConfig, devices } from "@playwright/test";
import { browserLaunchOptions } from "../tests/support/browser-launch.mjs";
import { goldenBaseURL } from "./playwright-server-owner/owner.mjs";

const baseURL = goldenBaseURL();

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  workers: process.env.CI && process.platform === "win32" ? 1 : 3,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "list",
  globalSetup: "./playwright-server-owner/setup.mjs",
  globalTeardown: "./playwright-server-owner/teardown.mjs",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], launchOptions: browserLaunchOptions("chromium") },
    },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
