const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
  existsSync,
  linkSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { dirname, join } = require("node:path");
const vscode = require("vscode");

const hash = (source) => createHash("sha256").update(source).digest("hex");
const codeOf = ({ code }) => (typeof code === "object" && code !== null ? code.value : code);

function assertSameDirectory(actual, expected) {
  const actualPath = realpathSync.native(actual);
  const expectedPath = realpathSync.native(expected);
  const driveCase = (path) =>
    process.platform === "win32"
      ? path.replace(/^[a-z](?=:)/i, (letter) => letter.toUpperCase())
      : path;

  assert.equal(driveCase(actualPath), driveCase(expectedPath));
  const actualStat = statSync(actualPath, { bigint: true });
  const expectedStat = statSync(expectedPath, { bigint: true });

  assert(actualStat.isDirectory() && expectedStat.isDirectory());
  assert.equal(actualStat.dev, expectedStat.dev);
  assert.equal(actualStat.ino, expectedStat.ino);
  return actualPath;
}

function waitForDiagnostics(uri, ready) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const rows = vscode.languages.getDiagnostics(uri);

      if (ready(rows)) {
        clearTimeout(timer);
        subscription.dispose();
        resolve(rows);
      }
    };
    const timer = setTimeout(() => {
      subscription.dispose();
      reject(new Error("Timed out waiting for the expected native and Compiler diagnostics"));
    }, 15_000);
    const subscription = vscode.languages.onDidChangeDiagnostics((event) => {
      if (event.uris.some((changed) => changed.toString() === uri.toString())) check();
    });

    check();
  });
}

function applyNativeFix(document, expectedSha256, command, toolName) {
  assert.equal(vscode.window.activeTextEditor?.document, document);
  const uri = document.uri.toString();
  const originalVersion = document.version;

  return new Promise((resolve, reject) => {
    let commandReturned = false;
    let appliedVersion;

    function dispose() {
      clearTimeout(timer);
      subscription.dispose();
    }
    function acceptEdit() {
      if (!commandReturned || appliedVersion === undefined) return;
      dispose();
      resolve({ originalVersion, appliedVersion, observedExactEdit: true });
    }
    function fail(error) {
      dispose();
      reject(error);
    }

    const timer = setTimeout(() => {
      fail(new Error(`${toolName} did not apply the expected edit to the opened document`));
    }, 10_000);
    const subscription = vscode.workspace.onDidChangeTextDocument((event) => {
      if (
        event.document.uri.toString() !== uri ||
        event.contentChanges.length === 0 ||
        event.document.version <= originalVersion
      )
        return;

      if (hash(Buffer.from(event.document.getText())) !== expectedSha256) {
        fail(new Error(`${toolName} applied an unexpected edit to the opened document`));
        return;
      }

      appliedVersion = event.document.version;
      acceptEdit();
    });

    vscode.commands.executeCommand(command).then(() => {
      commandReturned = true;
      acceptEdit();
    }, fail);
  });
}

function installedExtension(id, expected) {
  const extension = vscode.extensions.getExtension(id);

  assert(extension, id + " is missing in the admitted extensions directory");
  const location = assertSameDirectory(extension.extensionPath, expected.path);

  assert.equal(extension.packageJSON.version, expected.version);
  assert.equal(hash(readFileSync(join(location, "package.json"))), expected.manifestSha256);
  return extension;
}

async function observeWindowsOxlint(expected) {
  const { requestPath, receiptPath } = expected;
  const temporaryPath = `${requestPath}.pending`;

  writeFileSync(temporaryPath, JSON.stringify({ hostPid: process.pid }), { flag: "wx" });
  renameSync(temporaryPath, requestPath);

  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    if (existsSync(receiptPath)) {
      const result = JSON.parse(readFileSync(receiptPath, "utf8"));

      assert.equal(result.hostPid, process.pid);
      assert(Number.isInteger(result.linterPid) && result.linterPid > 0);
      return result.linterPid;
    }

    await delay(20);
  }

  throw new Error("The Windows driver did not observe the live installed Oxlint process");
}

async function stopLinuxOxlint(directory, hostPidFile) {
  const [hostPid, hostStartTicks] = readFileSync(hostPidFile, "utf8").trim().split(" ").map(Number);
  const host = { hostPid, hostStartTicks };
  const config = vscode.workspace.getConfiguration("oxc");
  const command = "oxc.toggleEnable";
  const deadline = performance.now() + 10_000;

  assert.equal(hostPid, process.pid);
  assert(Number.isSafeInteger(hostStartTicks) && hostStartTicks > 0);
  assert.equal(config.inspect("enable.oxlint")?.workspaceValue, true);

  function publish(name, value) {
    const path = join(directory, name);
    const pending = path + ".pending";

    const contents = JSON.stringify(value);

    writeFileSync(pending, contents, { flag: "wx" });

    try {
      linkSync(pending, path);
    } finally {
      unlinkSync(pending);
    }

    return hash(contents);
  }

  async function read(name) {
    const path = join(directory, name);

    while (performance.now() < deadline) {
      if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
      await delay(20);
    }

    throw new Error("The installed Oxlint stop did not receive " + name);
  }

  publish("request", host);
  const generation = await read("permit");

  assert.equal(generation.hostPid, hostPid);
  assert.equal(generation.hostStartTicks, hostStartTicks);
  assert(Number.isSafeInteger(generation.nativePid) && generation.nativePid > 0);
  assert(Number.isSafeInteger(generation.nativeStartTicks) && generation.nativeStartTicks > 0);
  assert.notEqual(generation.nativePid, hostPid);
  assert.equal(vscode.workspace.getConfiguration("oxc").get("enable.oxlint"), true);
  const issuedRequestSha256 = publish("issued", generation);
  const issued = { ...generation, issuedRequestSha256 };

  assert.deepEqual(await read("dispatch"), issued);

  const stopping = vscode.commands.executeCommand(command);
  const invokedAtMs = Date.now();
  const invocationSha256 = publish("invoked", { ...issued, invokedAtMs });

  await stopping;
  assert.deepEqual(await read("retired"), { ...issued, invocationSha256 });

  const stoppedConfig = vscode.workspace.getConfiguration("oxc");

  assert.equal(stoppedConfig.inspect("enable.oxlint")?.workspaceValue, false);
  assert.equal(stoppedConfig.get("enable.oxlint"), false);
  return { command, generation, issuedRequestSha256, invocationSha256 };
}

async function waitForHesperiaLanguage(uri) {
  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    const document = vscode.workspace.textDocuments.find(
      (item) => item.uri.toString() === uri.toString() && item.languageId === "hesperia-tsx",
    );

    if (document) return document;

    await delay(20);
  }

  throw new Error("The opened route did not reach Hesperia TSX language mode");
}

async function run() {
  const eslintExpectation = process.env.HESPERIA_COLD_ESLINT_EXPECTATION;
  const oxlintExpectation = process.env.HESPERIA_COLD_OXLINT_EXPECTATION;

  assert.notEqual(Boolean(eslintExpectation), Boolean(oxlintExpectation));

  const useOxlint = Boolean(oxlintExpectation);
  const tool = useOxlint
    ? {
        name: "Oxlint",
        key: "oxlint",
        extensionId: "oxc.oxc-vscode",
        diagnosticSource: "oxc",
        diagnosticCode: "eslint(object-shorthand)",
        fixCommand: "oxc.applyAllFixesFile",
      }
    : {
        name: "ESLint",
        key: "eslint",
        extensionId: "dbaeumer.vscode-eslint",
        diagnosticSource: "eslint",
        diagnosticCode: "object-shorthand",
        fixCommand: "eslint.executeAutofix",
      };
  const expected = JSON.parse(readFileSync(oxlintExpectation ?? eslintExpectation, "utf8"));
  const receipt = {
    beforeOpen: {
      visibleEditors: vscode.window.visibleTextEditors.length,
      documents: vscode.workspace.textDocuments.map((document) => ({
        scheme: document.uri.scheme,
        language: document.languageId,
        untitled: document.isUntitled,
      })),
    },
  };
  let native;
  let framework;
  let route;
  const lintRule = (row) =>
    row.source === tool.diagnosticSource && codeOf(row) === tool.diagnosticCode;
  const compilerError = (row) =>
    row.source === "hesperia" && codeOf(row) === "TS2322" && row.range.start.line === 1;
  const observations = (rows) =>
    rows.map((row) => ({
      source: row.source,
      code: codeOf(row),
      start: row.range.start,
      end: row.range.end,
    }));

  try {
    if (expected.hostPidFile) {
      const executable = realpathSync(process.execPath);
      const bootstrap = join(dirname(executable), "resources/app/out/bootstrap-fork.js");
      const processStat = readFileSync("/proc/self/stat", "utf8");
      // Fields after the closing parenthesis start at field 3. Start time is field 22.
      const startTicks = processStat.slice(processStat.lastIndexOf(")") + 2).split(" ")[19];

      assert.equal(realpathSync(process.argv[1]), realpathSync(bootstrap));
      assert.match(startTicks, /^[1-9]\d*$/u);
      writeFileSync(expected.hostPidFile, `${process.pid} ${startTicks}\n`, { flag: "wx" });
    }

    const folder = vscode.workspace.workspaceFolders?.[0];

    assert.equal(vscode.workspace.workspaceFolders?.length, 1);
    assertSameDirectory(folder.uri.fsPath, expected.app);
    assert.equal(receipt.beforeOpen.visibleEditors, 0);

    const existingSource = receipt.beforeOpen.documents.find(
      ({ scheme, language }) =>
        scheme === "file" ||
        ["hesperia-tsx", "javascript", "javascriptreact", "typescript", "typescriptreact"].includes(
          language,
        ),
    );

    assert.equal(
      existingSource,
      undefined,
      "An authored or lint-eligible source was open before the route",
    );

    native = installedExtension(tool.extensionId, expected[tool.key]);
    framework = installedExtension("hesperia.hesperia-vscode", expected.hesperia);

    if (useOxlint) {
      const oxcSettings = vscode.workspace.getConfiguration("oxc", folder.uri);

      assert.equal(vscode.extensions.getExtension("dbaeumer.vscode-eslint"), undefined);
      assert.equal(oxcSettings.get("enable.oxlint"), true);
      assert.equal(oxcSettings.get("enable.oxfmt"), false);
      assert.equal(native.isActive, false);
    } else {
      const eslintSettings = vscode.workspace.getConfiguration("eslint", folder.uri);

      assert.deepEqual(eslintSettings.get("validate"), ["hesperia-tsx"]);
      assert.equal(eslintSettings.get("runtime"), null);
      assert.equal(eslintSettings.get("nodePath"), null);
    }

    receipt.beforeOpen.nativeActive = native.isActive;
    receipt.beforeOpen.hesperiaActive = framework.isActive;
    route = vscode.Uri.joinPath(folder.uri, "src", "routes", "+page.tsx");

    assert.equal(hash(readFileSync(route.fsPath)), expected.beforeSha256);
    const firstDocument = await vscode.workspace.openTextDocument(route);

    receipt.initialLanguage = firstDocument.languageId;
    await vscode.window.showTextDocument(firstDocument, { preview: false });
    const document = await waitForHesperiaLanguage(route);

    receipt.openedLanguage = document.languageId;
    assert.equal(document.languageId, "hesperia-tsx");
    await vscode.window.showTextDocument(document, { preview: false });
    assert.equal(document.languageId, "hesperia-tsx");
    assert.equal(vscode.workspace.getConfiguration("editor", route).get("formatOnSave"), false);
    const saveActions = vscode.workspace
      .getConfiguration("editor", route)
      .get("codeActionsOnSave", {});

    assert(
      !Array.isArray(saveActions) &&
        Object.values(saveActions).every((setting) => setting === "never" || setting === false),
    );

    const before = await waitForDiagnostics(
      route,
      (rows) => rows.some(lintRule) && rows.some(compilerError),
    );

    receipt.beforeFix = observations(before);
    assert(native.isActive && framework.isActive);
    const lint = before.find(lintRule);

    assert.equal(lint.range.start.line, 2);
    assert.equal(lint.range.start.character, 18);

    if (useOxlint && process.platform === "win32") {
      receipt.observedOxlintPid = await observeWindowsOxlint(expected.processObservation);
    }

    receipt.fixCommand = tool.fixCommand;
    receipt.fix = await applyNativeFix(document, expected.afterSha256, tool.fixCommand, tool.name);
    assert.equal(hash(Buffer.from(document.getText())), expected.afterSha256);
    const after = await waitForDiagnostics(
      route,
      (rows) => !rows.some(lintRule) && rows.some(compilerError),
    );

    receipt.afterFix = observations(after);
    assert(await document.save());
    assert.equal(hash(readFileSync(route.fsPath)), expected.afterSha256);

    const text = document.getText();
    const reference = text.lastIndexOf("props.label");

    assert(reference >= 0);
    const definitionRevision = document.version;
    const definitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      route,
      document.positionAt(reference + 1),
    );

    const matchingDefinition = definitions?.some(
      (location) => (location.targetUri ?? location.uri).toString() === route.toString(),
    );

    if (!matchingDefinition) {
      const sampled = Array.isArray(definitions) ? definitions.slice(0, 32) : [];

      receipt.definitionFailure = {
        resultKind: Array.isArray(definitions) ? "array" : typeof definitions,
        count: Array.isArray(definitions) ? definitions.length : 0,
        sampled: sampled.length,
        links: sampled.filter((location) => Boolean(location?.targetUri)).length,
        locations: sampled.filter((location) => Boolean(location?.uri)).length,
        matchingRoute: Boolean(matchingDefinition),
        revisionBefore: definitionRevision,
        revisionAfter: document.version,
        closedAfter: document.isClosed,
      };
    }

    assert(matchingDefinition);
    receipt.navigation = true;

    if (useOxlint && process.platform === "linux") {
      receipt.nativeStop = await stopLinuxOxlint(
        expected.nativeStopDirectory,
        expected.hostPidFile,
      );
    }

    receipt.state = `native-${tool.key}-cold-passed`;
  } catch (error) {
    receipt.state = `native-${tool.key}-cold-refused`;
    receipt.failure = error instanceof Error ? error.message : String(error);

    throw error;
  } finally {
    receipt.final = {
      nativeActive: native?.isActive,
      hesperiaActive: framework?.isActive,
      diagnostics: route ? observations(vscode.languages.getDiagnostics(route)) : [],
    };
    writeFileSync(expected.receipt, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
  }
}

module.exports = { run };
