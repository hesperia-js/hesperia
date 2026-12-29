import { isAbsolute } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { browserLaunchOptions } from "./tests/support/browser-launch.mjs";

const browserPort = process.env.HESPERIA_BROWSER_PORT ?? "4178";
const browserURL = `http://127.0.0.1:${browserPort}`;
const coverageRunId = process.env.HESPERIA_BROWSER_COVERAGE_RUN_ID;
const coveragePreload = process.env.HESPERIA_BROWSER_COVERAGE_PRELOAD;

if (
  (coverageRunId === undefined) !== (coveragePreload === undefined) ||
  (coverageRunId !== undefined &&
    (!coverageRunId || !coveragePreload || !isAbsolute(coveragePreload)))
)
  throw new Error("Browser coverage requires a run ID and an absolute preload path");

const chromeExecutablePath = process.env.HESPERIA_CHROME_EXECUTABLE_PATH;

if (
  chromeExecutablePath !== undefined &&
  (!chromeExecutablePath || !isAbsolute(chromeExecutablePath))
)
  throw new Error("HESPERIA_CHROME_EXECUTABLE_PATH must be a nonempty absolute path");

const browserNoProxy = Array.from(
  new Set(
    [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1"]
      .flatMap((value) => value?.split(/[\s,]+/u) ?? [])
      .filter(Boolean),
  ),
).join(",");

export default defineConfig({
  testDir: "./tests/browser",
  ...(coverageRunId ? { globalTeardown: "./scripts/ci/browser-css-coverage-teardown.ts" } : {}),
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  workers: process.env.CI && process.platform === "win32" ? 1 : 3,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "list",
  use: {
    baseURL: browserURL,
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
  webServer: {
    command: "bun --no-env-file --no-install tests/browser/fixture-server.ts",
    env: {
      ...process.env,
      ...(coveragePreload === undefined ? {} : { BUN_OPTIONS: `--preload=${coveragePreload}` }),
      NO_PROXY: browserNoProxy,
      no_proxy: browserNoProxy,
    },
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    url: `${browserURL}/health`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
