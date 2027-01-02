import { defineConfig } from "@hesperia/tooling";
import { createAnalyzeProjectPlugin } from "./plugins/analyze-project-plugin.mjs";

export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  plugins: [createAnalyzeProjectPlugin()],
});
