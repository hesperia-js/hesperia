import { elysia } from "@hesperia/elysia";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  mountURL: "/",
  plugins: [elysia({ serverModule: "./src/server.ts", appExport: "app" })],
});
