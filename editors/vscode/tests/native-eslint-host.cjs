const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, realpathSync, statSync, writeFileSync } = require("node:fs");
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

function applyNativeFix(document, expectedSha256) {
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
      fail(new Error("ESLint did not apply the expected edit to the opened document"));
    }, 10_000);
    const subscription = vscode.workspace.onDidChangeTextDocument((event) => {
      if (
        event.document.uri.toString() !== uri ||
        event.contentChanges.length === 0 ||
        event.document.version <= originalVersion
      )
        return;

      if (hash(Buffer.from(event.document.getText())) !== expectedSha256) {
        fail(new Error("ESLint applied an unexpected edit to the opened document"));
        return;
      }

      appliedVersion = event.document.version;
      acceptEdit();
    });

    vscode.commands.executeCommand("eslint.executeAutofix").then(() => {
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

async function run() {
  const expectation = process.env.HESPERIA_COLD_ESLINT_EXPECTATION;

  assert(expectation, "Missing the isolated editor's pinned input file");
  const expected = JSON.parse(readFileSync(expectation, "utf8"));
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
  const lintRule = (row) => row.source === "eslint" && codeOf(row) === "object-shorthand";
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
      "An authored or ESLint-eligible source was open before the route",
    );

    native = installedExtension("dbaeumer.vscode-eslint", expected.eslint);
    framework = installedExtension("hesperia.hesperia-vscode", expected.hesperia);

    const eslintSettings = vscode.workspace.getConfiguration("eslint", folder.uri);

    assert.deepEqual(eslintSettings.get("validate"), ["hesperia-tsx"]);
    assert.equal(eslintSettings.get("runtime"), null);
    assert.equal(eslintSettings.get("nodePath"), null);
    receipt.beforeOpen.nativeActive = native.isActive;
    receipt.beforeOpen.hesperiaActive = framework.isActive;
    route = vscode.Uri.joinPath(folder.uri, "src", "routes", "+page.tsx");

    assert.equal(hash(readFileSync(route.fsPath)), expected.beforeSha256);
    const document = await vscode.workspace.openTextDocument(route);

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

    receipt.fixCommand = "eslint.executeAutofix";
    receipt.fix = await applyNativeFix(document, expected.afterSha256);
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
    const definitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      route,
      document.positionAt(reference + 1),
    );

    assert(
      definitions?.some(
        (location) => (location.targetUri ?? location.uri).toString() === route.toString(),
      ),
    );
    receipt.navigation = true;
    receipt.state = "native-eslint-cold-passed";
  } catch (error) {
    receipt.state = "native-eslint-cold-refused";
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
