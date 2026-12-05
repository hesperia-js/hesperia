import { expect, test } from "bun:test";
import {
  checkLinuxInstalledResult,
  parseLinuxInstalledOptions,
} from "../../scripts/ci/test-editor-package-linux.ts";

test("Linux installed linter CLI requires exactly one native VSIX", () => {
  const options = parseLinuxInstalledOptions([
    "--native-eslint-vsix",
    "/tmp/dbaeumer.vscode-eslint-3.0.34.vsix",
    "--code-path",
    "/usr/bin/code",
  ]);

  expect(options.nativeEslintVsix).toBe("/tmp/dbaeumer.vscode-eslint-3.0.34.vsix");
  expect(options.codePath).toBe("/usr/bin/code");
  expect(options.candidateDirectory).toBe(".hesperia/release-candidate");

  expect(
    parseLinuxInstalledOptions(["--native-oxlint-vsix", "/tmp/oxc.vsix"]).nativeOxlintVsix,
  ).toBe("/tmp/oxc.vsix");
  expect(() => parseLinuxInstalledOptions([])).toThrow(
    "Select exactly one native ESLint or Oxlint VSIX",
  );
  expect(() =>
    parseLinuxInstalledOptions([
      "--native-eslint-vsix",
      "/tmp/eslint.vsix",
      "--native-oxlint-vsix",
      "/tmp/oxc.vsix",
    ]),
  ).toThrow("Select exactly one native ESLint or Oxlint VSIX");
  expect(() =>
    parseLinuxInstalledOptions(["--native-eslint-vsix", "/tmp/eslint.vsix", "--unknown"]),
  ).toThrow();
});

test("Linux installed Oxlint receipt binds the live addon and stop request", () => {
  const code = { version: "1.149.0", commit: "code-product-commit", archiveSha256: "code-archive" };
  const result = {
    state: "installed-linux-native-oxlint-passed",
    checkout: code,
    hesperiaVsix: { sha256: "hesperia-vsix" },
    externalOxlint: { sha256: "oxc-vsix" },
    host: {
      state: "native-oxlint-cold-passed",
      openedLanguage: "hesperia-tsx",
      navigation: true,
      fix: { observedExactEdit: true },
    },
    processPhases: [{ ownerProcesses: { "oxlint-language-server": {} } }],
  };

  expect(() =>
    checkLinuxInstalledResult(result, code, "hesperia-vsix", "oxc-vsix", "oxlint"),
  ).toThrow("Missing live Oxlint binding sample");

  const generation = {
    hostPid: 100,
    hostStartTicks: 10,
    nativePid: 200,
    nativeStartTicks: 20,
  };
  const issuedRequestSha256 = "1".repeat(64);
  const invocationSha256 = "3".repeat(64);
  const binding = {
    path: "/app/node_modules/@oxlint/binding-linux-x64-gnu/oxlint.linux-x64-gnu.node",
    sha256: "956f76f478667f1bacf5b84c33ee8dd0bd030395ff1b8fab279584d39f169e62",
  };
  const nativeStop = {
    command: "oxc.toggleEnable",
    generation,
    issuedRequestSha256,
    invocationSha256,
  };
  const issuedStop = {
    generation,
    beforeStop: { binding },
    issuance: { issuedRequestSha256 },
    liveHostAfterNativeExit: { pid: 100, startTicks: 10 },
  };
  const stop = { ...issuedStop, invocation: { sha256: invocationSha256 } };
  const editor = {
    ownerProcesses: {
      "extension-host": { pid: 100, procStarttimeTicks: 10 },
      "oxlint-language-server": { pid: 200, procStarttimeTicks: 20, nativeBindingSample: binding },
    },
  };
  const observed = { ...result, host: { ...result.host, nativeStop }, processPhases: [editor] };
  const check = (receipt: unknown) =>
    checkLinuxInstalledResult(receipt, code, "hesperia-vsix", "oxc-vsix", "oxlint");

  expect(() => check(observed)).toThrow("Missing native Oxlint stop observation");
  expect(() =>
    check({ ...observed, processPhases: [{ ...editor, nativeOxlintStop: issuedStop }] }),
  ).toThrow("Missing Oxlint stop command invocation");
  expect(() =>
    check({
      ...observed,
      host: { ...observed.host, nativeStop: { ...nativeStop, invocationSha256: "4".repeat(64) } },
      processPhases: [{ ...editor, nativeOxlintStop: stop }],
    }),
  ).toThrow();
  expect(() =>
    check({ ...observed, processPhases: [{ ...editor, nativeOxlintStop: stop }] }),
  ).not.toThrow();
  expect(() =>
    check({
      ...observed,
      processPhases: [
        {
          ...editor,
          nativeOxlintStop: { ...stop, issuance: { issuedRequestSha256: "2".repeat(64) } },
        },
      ],
    }),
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
