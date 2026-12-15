import parser from "@typescript-eslint/parser";

export default [
  { ignores: ["**/*.ts", "**/*.tsx", "!src/routes/+page.tsx"] },
  {
    files: ["src/routes/+page.tsx"],
    languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { "object-shorthand": "error" },
  },
];
