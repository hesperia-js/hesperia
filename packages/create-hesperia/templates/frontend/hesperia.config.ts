import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  mountURL: "/",
  developmentRuntime: "bun",
  target: { version: 1, runtime: "browser", profile: "static" },
});
