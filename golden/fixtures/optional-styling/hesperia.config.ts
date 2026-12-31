import { defineConfig } from "@hesperia/tooling";
import { postcss } from "@hesperia/postcss";
import { tailwind } from "@hesperia/tailwind";
import { stylex } from "@hesperia/stylex";
import type { Declaration } from "postcss";

const markerPlugin = {
  postcssPlugin: "hesperia-golden-postcss-marker",

  Declaration(declaration: Declaration) {
    if (declaration.prop === "color" && declaration.value === "hesperia-postcss-marker")
      declaration.value = "rgb(12, 34, 56)";
  },
};

export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  plugins: [stylex(), tailwind({ base: "./src" }), postcss({ plugins: [markerPlugin] })],
});
