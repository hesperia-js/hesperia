import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  mountURL: "/",
});
