import { defineConfig } from "@hesperia/tooling";
import { nativeSsrPlugin } from "./plugin";

export default defineConfig({
  target: { version: 1, runtime: "bun", profile: "hono" },
  serverDataBinding: "./server-data-binding.ts",
  plugins: [nativeSsrPlugin],
});
