import { grpcBrowser } from "@hesperia/grpc/browser-build";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  serverDataBinding: "./server-data-binding.ts",
  target: { version: 1, runtime: "bun", profile: "hono" },
  plugins: [grpcBrowser()],
});
