import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  allowUnsafeHTML: true,
  mountURL: "/",
  target: { version: 1, runtime: "browser", profile: "static" },
});
