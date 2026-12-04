import { expect, test } from "bun:test";
import {
  checkLinuxInstalledResult,
  parseLinuxInstalledOptions,
} from "../../scripts/ci/test-editor-package-linux.ts";

test("Linux installed ESLint CLI requires an explicit VSIX path", () => {
  const options = parseLinuxInstalledOptions([
    "--native-eslint-vsix",
    "/tmp/dbaeumer.vscode-eslint-3.0.34.vsix",
    "--code-path",
    "/usr/bin/code",
  ]);

  expect(options.nativeEslintVsix).toBe("/tmp/dbaeumer.vscode-eslint-3.0.34.vsix");
  expect(options.codePath).toBe("/usr/bin/code");
  expect(options.candidateDirectory).toBe(".hesperia/release-candidate");

  expect(() => parseLinuxInstalledOptions([])).toThrow(
    "The exact Marketplace ESLint VSIX path is required",
  );
  expect(() =>
    parseLinuxInstalledOptions(["--native-eslint-vsix", "/tmp/eslint.vsix", "--unknown"]),
  ).toThrow();
});

test("Linux installed ESLint receipt binds the Code product and both VSIX archives", () => {
  const code = { version: "1.148.0", commit: "code-product-commit", archiveSha256: "code-archive" };
  const result = {
    state: "installed-linux-native-eslint-passed",
    checkout: code,
    hesperiaVsix: { sha256: "hesperia-vsix" },
    externalEslint: { sha256: "eslint-vsix" },
    host: {
      state: "native-eslint-cold-passed",
      openedLanguage: "hesperia-tsx",
      navigation: true,
      fix: { observedExactEdit: true },
    },
  };

  expect(() =>
    checkLinuxInstalledResult(result, code, "hesperia-vsix", "eslint-vsix"),
  ).not.toThrow();
  expect(() =>
    checkLinuxInstalledResult(
      { ...result, checkout: { ...code, commit: "hesperia-checkout-commit" } },
      code,
      "hesperia-vsix",
      "eslint-vsix",
    ),
  ).toThrow("Installed Code product commit differs");
  expect(() =>
    checkLinuxInstalledResult(
      { ...result, externalEslint: { vsixSha256: "eslint-vsix" } },
      code,
      "hesperia-vsix",
      "eslint-vsix",
    ),
  ).toThrow("Installed ESLint VSIX differs");
});
