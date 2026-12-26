import { isAbsolute } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config.ts";

const executablePath = process.env.HESPERIA_CHROME_EXECUTABLE_PATH;

if (!executablePath || !isAbsolute(executablePath)) {
  throw new Error("HESPERIA_CHROME_EXECUTABLE_PATH must be an absolute path");
}

export default defineConfig({
  ...base,
  projects: [
    {
      name: "chrome-for-testing",
      use: { ...devices["Desktop Chrome"], launchOptions: { executablePath } },
    },
  ],
});
