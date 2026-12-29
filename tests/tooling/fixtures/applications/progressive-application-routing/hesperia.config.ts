import { defineConfig } from "@hesperia/tooling";
import { graphqlBrowser } from "@hesperia/graphql/browser-build";

export default defineConfig({
  target: { version: 1, runtime: "bun", profile: "hono" },
  plugins: [graphqlBrowser()],
});
