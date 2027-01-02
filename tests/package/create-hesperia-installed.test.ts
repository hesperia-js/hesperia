import {
  previewArchive,
  previewLocator,
  verifyPreviewInstall,
} from "../../scripts/ci/aeolia-preview.ts";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { expect, test } from "bun:test";
import { readPinnedAeoliaVersion, writePackageManifest } from "./package-manifest.ts";
import { suppliedReleaseArchive } from "./release-candidate.ts";
import { packedFile } from "../../scripts/ci/release-candidate.ts";
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const packageRoot = resolve(import.meta.dir, "../..");

const creatorFixtures = join(import.meta.dir, "fixtures", "applications", "creator");

const ansiEscapeSequence = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "gu");

function privateFixtureMembers(version: string) {
  // The diagnostic P2 fixture requires its separate development entry.
  const entries =
    version === "1.0.0-alpha.1-build101320260219"
      ? [{ path: "dist/index.js" }, { path: "dist/development/index.js" }]
      : [
          { specifier: "aeolia", path: "dist/index.js" },
          { specifier: "aeolia/contract", path: "dist/contract/index.js" },
          { specifier: "aeolia/reactive", path: "dist/reactive/index.js" },
        ];

  return [
    { owner: "aeolia", path: "package.json" },
    ...entries.map((entry) => ({ owner: "aeolia" as const, ...entry })),
    { owner: "hesperia", path: "dist/index.js" },
    { owner: "hesperia", path: "dist/development/index.js" },
  ] as const;
}

interface PrivateAeoliaFixture {
  readonly archive: string;
  readonly hesperiaArchive: string;
  readonly version: string;
  readonly members: readonly {
    readonly owner: "aeolia" | "hesperia";
    readonly path: string;
    readonly specifier?: string;
    readonly bytes: Uint8Array;
  }[];
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function privateAeoliaArchive(): Promise<string | undefined> {
  const rootManifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
    readonly overrides?: { readonly aeolia?: unknown };
  };
  const override = rootManifest.overrides?.aeolia;

  if (typeof override !== "string" || !override.startsWith("file:")) return undefined;

  const reference = override.slice("file:".length);

  if (!reference) throw new Error("The private Aeolia archive override is empty");

  const inputRoot = dirname(resolve(packageRoot, previewLocator));
  const archive = resolve(packageRoot, reference);

  if (
    !isInside(inputRoot, archive) ||
    !(await lstat(inputRoot)).isDirectory() ||
    !(await lstat(archive)).isFile()
  ) {
    throw new Error("The private Aeolia archive must be a regular owned dependency input");
  }

  const [resolvedCheckout, resolvedRoot, resolvedArchive] = await Promise.all([
    realpath(packageRoot),
    realpath(inputRoot),
    realpath(archive),
  ]);

  if (!isInside(resolvedCheckout, resolvedRoot) || !isInside(resolvedRoot, resolvedArchive)) {
    throw new Error("The private Aeolia archive resolves outside the owned dependency inputs");
  }

  return resolvedArchive.replaceAll("\\", "/");
}

function installedPackageRoot(entry: string): string {
  const directory = dirname(entry);

  if (basename(entry) !== "index.js") throw new Error("Unexpected installed package entry");
  if (basename(directory) === "dist") return dirname(directory);

  if (basename(directory) === "development" && basename(dirname(directory)) === "dist")
    return dirname(dirname(directory));

  throw new Error("Installed package entry is outside the expected dist layout");
}

async function assertPrivateFixturePayload(
  fixtureManifest: string,
  hesperiaOwnerManifest: string,
  expected: PrivateAeoliaFixture,
  additionalPeer?: string,
): Promise<void> {
  const fixtureRoot = await realpath(dirname(fixtureManifest));

  await verifyPreviewInstall(fixtureRoot);
  const modulesRoot = await realpath(join(fixtureRoot, "node_modules"));
  const resolvedFixtureManifest = await realpath(fixtureManifest);
  const resolvedOwnerManifest = await realpath(hesperiaOwnerManifest);

  if (
    !isInside(fixtureRoot, modulesRoot) ||
    (resolvedOwnerManifest !== resolvedFixtureManifest &&
      !isInside(modulesRoot, resolvedOwnerManifest))
  ) {
    throw new Error("The Creator fixture owner is outside its installed node_modules");
  }

  const fixtureRequire = createRequire(fixtureManifest);
  const ownerRequire = createRequire(hesperiaOwnerManifest);
  const hesperiaEntry = await realpath(ownerRequire.resolve("hesperia"));
  const directAeoliaEntry = await realpath(fixtureRequire.resolve("aeolia"));
  const peerAeoliaEntry = await realpath(createRequire(hesperiaEntry).resolve("aeolia"));

  for (const entry of [hesperiaEntry, directAeoliaEntry, peerAeoliaEntry]) {
    if (!isInside(modulesRoot, entry))
      throw new Error("The Creator fixture resolved a package outside its node_modules");
  }

  expect(peerAeoliaEntry).toBe(directAeoliaEntry);

  let additionalPeerEntry: string | undefined;
  let additionalAeoliaEntry: string | undefined;

  if (additionalPeer !== undefined) {
    additionalPeerEntry = await realpath(fixtureRequire.resolve(additionalPeer));
    additionalAeoliaEntry = await realpath(createRequire(additionalPeerEntry).resolve("aeolia"));

    if (
      !isInside(modulesRoot, additionalPeerEntry) ||
      !isInside(modulesRoot, additionalAeoliaEntry)
    )
      throw new Error("The Creator fixture resolved an additional peer outside its node_modules");

    expect(additionalAeoliaEntry).toBe(directAeoliaEntry);
  }

  const roots = {
    aeolia: installedPackageRoot(directAeoliaEntry),
    hesperia: installedPackageRoot(hesperiaEntry),
  };
  const members: { owner: string; path: string; installedPath: string; sha256: string }[] = [];

  for (const member of expected.members) {
    const installedPath = await realpath(join(roots[member.owner], member.path));

    if (!isInside(modulesRoot, installedPath))
      throw new Error("The Creator fixture payload resolves outside its node_modules");

    if (member.specifier !== undefined) {
      const callers = [fixtureManifest, hesperiaEntry];

      if (additionalPeerEntry !== undefined) callers.push(additionalPeerEntry);

      for (const caller of callers) {
        const entry = await realpath(createRequire(caller).resolve(member.specifier));

        expect(entry).toBe(installedPath);
      }
    }

    const bytes = await readFile(installedPath);

    expect(bytes.equals(Buffer.from(member.bytes))).toBe(true);

    if (member.owner === "aeolia" && member.path === "package.json") {
      const manifest = JSON.parse(bytes.toString("utf8")) as { name?: unknown; version?: unknown };

      expect(manifest.name).toBe("aeolia");
      expect(manifest.version).toBe(expected.version);
    }

    members.push({
      owner: member.owner,
      path: member.path,
      installedPath,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }

  console.error(
    JSON.stringify({
      kind: "creator-private-fixture-payload",
      fixtureManifest: resolvedFixtureManifest,
      hesperiaOwnerManifest: resolvedOwnerManifest,
      modulesRoot,
      aeoliaArchive: expected.archive,
      hesperiaArchive: expected.hesperiaArchive,
      hesperiaEntry,
      directAeoliaEntry,
      peerAeoliaEntry,
      additionalPeerEntry,
      additionalAeoliaEntry,
      members,
    }),
  );
}

interface CapturedCommandOptions {
  readonly env?: Record<string, string | undefined>;
  readonly timeoutMs: number;
  readonly onUnconfirmedRetirement: () => void;
}

interface CapturedCommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const capturedCommandSettlementReserveMs = 5_000;

function run(cwd: string, ...args: string[]): Promise<string>;
function run(
  cwd: string,
  options: CapturedCommandOptions,
  ...args: string[]
): Promise<CapturedCommandOutput>;
async function run(
  cwd: string,
  first?: string | CapturedCommandOptions,
  ...remainingArgs: string[]
): Promise<string | CapturedCommandOutput> {
  const captureOptions = typeof first === "string" ? undefined : first;
  const args = typeof first === "string" ? [first, ...remainingArgs] : remainingArgs;

  if (
    captureOptions !== undefined &&
    (!Number.isSafeInteger(captureOptions.timeoutMs) ||
      captureOptions.timeoutMs <= capturedCommandSettlementReserveMs)
  ) {
    throw new RangeError(
      "Captured creator command needs a finite operation and settlement budget.",
    );
  }

  const startedAt = captureOptions === undefined ? 0 : performance.now();
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
    ...(captureOptions?.env ? { env: captureOptions.env } : {}),
    stdout: "pipe",
    stderr: "pipe",
  });

  if (captureOptions === undefined) {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (exitCode !== 0) {
      throw new Error(`${args.join(" ")} failed (${exitCode})\n${stdout}\n${stderr}`);
    }

    return stdout;
  }

  const stdoutTask = new Response(child.stdout).text();
  const stderrTask = new Response(child.stderr).text();
  const completion = Promise.allSettled([child.exited, stdoutTask, stderrTask]);
  const capturedOptions = captureOptions;
  const operationBudgetMs = captureOptions.timeoutMs - capturedCommandSettlementReserveMs;
  const operationWaitMs = Math.max(0, operationBudgetMs - (performance.now() - startedAt));

  function preserveWorkspace(): unknown[] {
    try {
      capturedOptions.onUnconfirmedRetirement();

      return [];
    } catch (error) {
      return [error];
    }
  }

  function rejectedReasons(settled: Awaited<typeof completion>): unknown[] {
    const [exitResult, stdoutResult, stderrResult] = settled;
    const failures: unknown[] = [];

    if (exitResult.status === "rejected") failures.push(exitResult.reason);
    if (stdoutResult.status === "rejected") failures.push(stdoutResult.reason);
    if (stderrResult.status === "rejected") failures.push(stderrResult.reason);

    return failures;
  }

  let operationTimer: ReturnType<typeof setTimeout> | undefined;
  const operationResult = await Promise.race([
    completion.then((settled) => ({ kind: "settled" as const, settled })),
    new Promise<{ kind: "deadline" }>((resolveDeadline) => {
      operationTimer = setTimeout(() => resolveDeadline({ kind: "deadline" }), operationWaitMs);
    }),
  ]);

  if (operationTimer !== undefined) clearTimeout(operationTimer);

  if (operationResult.kind === "settled") {
    const [exitResult, stdoutResult, stderrResult] = operationResult.settled;

    if (
      exitResult.status === "rejected" ||
      stdoutResult.status === "rejected" ||
      stderrResult.status === "rejected"
    ) {
      const failures = rejectedReasons(operationResult.settled);

      if (exitResult.status === "rejected") {
        if (performance.now() - startedAt < captureOptions.timeoutMs) {
          try {
            child.kill();
          } catch (error) {
            failures.push(error);
          }
        } else {
          failures.push(
            new Error("The child exit remained unconfirmed after the total stop deadline."),
          );
        }
      }

      failures.push(...preserveWorkspace());

      throw new AggregateError(
        failures,
        "The captured Creator command did not confirm process exit and both output streams.",
      );
    }

    if (performance.now() - startedAt >= operationBudgetMs) {
      throw new AggregateError(
        [
          new Error(
            `The captured Creator command completed after its ${operationBudgetMs} ms operation cutoff.`,
          ),
        ],
        "The captured Creator command completed after its operation cutoff.",
      );
    }

    return {
      exitCode: exitResult.value,
      stdout: stdoutResult.value,
      stderr: stderrResult.value,
    };
  }

  const failures: unknown[] = [
    new Error(
      `The captured Creator command exceeded its ${operationBudgetMs} ms operation budget.`,
    ),
  ];

  try {
    child.kill();
  } catch (error) {
    failures.push(error);
  }

  const settlementWaitMs = Math.max(0, captureOptions.timeoutMs - (performance.now() - startedAt));

  if (settlementWaitMs === 0) {
    failures.push(
      new Error("No bounded settlement time remained after requesting child termination."),
    );
    failures.push(...preserveWorkspace());

    throw new AggregateError(
      failures,
      `The captured Creator command exceeded its ${captureOptions.timeoutMs} ms total budget.`,
    );
  }

  let settlementTimer: ReturnType<typeof setTimeout> | undefined;
  const settlementResult = await Promise.race([
    completion.then((settled) => ({ kind: "settled" as const, settled })),
    new Promise<{ kind: "deadline" }>((resolveDeadline) => {
      settlementTimer = setTimeout(() => resolveDeadline({ kind: "deadline" }), settlementWaitMs);
    }),
  ]);

  if (settlementTimer !== undefined) clearTimeout(settlementTimer);

  if (settlementResult.kind === "deadline") {
    failures.push(
      new Error(
        `Process exit and EOF on both output streams remained unconfirmed at ${captureOptions.timeoutMs} ms.`,
      ),
    );
    failures.push(...preserveWorkspace());
  } else {
    const settlementFailures = rejectedReasons(settlementResult.settled);

    if (settlementFailures.length > 0) {
      failures.push(...settlementFailures, ...preserveWorkspace());
    }
  }

  throw new AggregateError(
    failures,
    `The captured Creator command exceeded its ${operationBudgetMs} ms operation budget; termination was requested.`,
  );
}

function normalizeTerminalOutput(output: string): string {
  return output.replace(ansiEscapeSequence, "").replace(/\r\n?/gu, "\n");
}

interface InteractiveCreatorAction {
  readonly keys: string;
  readonly screenAfter?: InteractiveScreenExpectation;
}

interface InteractiveCreatorOptions {
  readonly args?: readonly string[];
  readonly initialScreen: InteractiveScreenExpectation;
  readonly actions: readonly InteractiveCreatorAction[];
  readonly expectedExitCode?: number;
}

interface InteractiveScreenExpectation {
  readonly visible: readonly string[];
  readonly selectedOption?: string;
  readonly notSelectedOptions?: readonly string[];
}

interface InteractiveOutputWaiter {
  readonly afterFrame: number;
  readonly afterChunk: number;
  readonly expected: InteractiveScreenExpectation;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

interface InteractiveTerminalSave {
  readonly cells: string[][];
  readonly row: number;
  readonly column: number;
  readonly wrap: boolean;
}

// The Creator screen uses ASCII plus Select's one-cell `▶` marker and its following space.
class InteractiveTerminalScreen {
  private cells: string[][];
  private row = 0;
  private column = 0;
  private wrap = true;
  private wrapPending = false;
  private alternateScreen = false;
  private savedScreen: InteractiveTerminalSave | undefined;
  private savedCursor: { readonly row: number; readonly column: number } | undefined;
  private state:
    | "ground"
    | "escape"
    | "csi"
    | "osc"
    | "osc-escape"
    | "dcs"
    | "dcs-escape"
    | "apc"
    | "apc-escape"
    | "charset"
    | "percent" = "ground";

  private sequence = "";
  private stringSequence = "";
  private synchronizedUpdate = false;
  private frames = 0;
  private completedLines: readonly string[];
  onCompletedFrame?: (frame: number, lines: readonly string[]) => void;

  constructor(
    private readonly columns: number,
    private readonly rows: number,
  ) {
    this.cells = this.blankScreen();
    this.completedLines = this.screenLines();
  }

  get completedFrames(): number {
    return this.frames;
  }

  get liveIsPresented(): boolean {
    return !this.synchronizedUpdate && this.state === "ground";
  }

  get diagnosticState() {
    return {
      parserState: this.state,
      synchronizedUpdate: this.synchronizedUpdate,
      alternateScreen: this.alternateScreen,
      row: this.row,
      column: this.column,
      wrapPending: this.wrapPending,
    };
  }

  finish(): void {
    if (this.state !== "ground")
      throw new Error(`PTY output ended during terminal sequence ${this.state}`);

    if (this.synchronizedUpdate)
      throw new Error("PTY output ended before the terminal frame closed");
  }

  write(input: string): void {
    for (const character of input) this.consume(character);
  }

  matches(expectation: InteractiveScreenExpectation): boolean {
    const lines = this.liveIsPresented ? this.screenLines() : this.completedLines;

    if (!expectation.visible.every((text) => lines.some((line) => line.includes(text))))
      return false;

    const markerLines = lines.filter((line) => line.includes("▶"));

    if (expectation.selectedOption !== undefined) {
      const optionLines = lines.filter((line) => line.includes(expectation.selectedOption!));

      if (markerLines.length !== 1 || optionLines.length !== 1 || optionLines[0] !== markerLines[0])
        return false;
    }

    return (expectation.notSelectedOptions ?? []).every((option) => {
      const optionLines = lines.filter((line) => line.includes(option));

      return optionLines.length === 1 && !optionLines[0]!.includes("▶");
    });
  }

  visibleText(): string {
    return this.screenLines().join("\n");
  }

  private screenLines(): string[] {
    return this.cells.map((line) => line.join("").trimEnd());
  }

  private blankScreen(): string[][] {
    return Array.from({ length: this.rows }, () => Array.from({ length: this.columns }, () => " "));
  }

  private consume(character: string): void {
    switch (this.state) {
      case "escape":
        this.consumeEscape(character);
        return;
      case "csi":
        this.consumeCsi(character);
        return;
      case "osc":
        if (character === "\u0007") {
          this.finishOsc();
        } else if (character === "\u001b") {
          this.state = "osc-escape";
        } else {
          this.appendString(character);
        }

        return;
      case "osc-escape":
        if (character === "\\") {
          this.finishOsc();
        } else {
          this.appendString("\u001b" + character);
          this.state = "osc";
        }

        return;
      case "dcs":
        if (character === "\u001b") this.state = "dcs-escape";
        else this.appendString(character);

        return;
      case "dcs-escape":
        if (character === "\\") this.finishDcs();
        else {
          this.appendString("\u001b" + character);
          this.state = "dcs";
        }

        return;
      case "apc":
        if (character === "\u001b") this.state = "apc-escape";
        else this.appendString(character);

        return;
      case "apc-escape":
        if (character === "\\") this.finishApc();
        else {
          this.appendString("\u001b" + character);
          this.state = "apc";
        }

        return;
      case "charset":
        if (character !== "B") {
          throw new Error(`Unsupported terminal character set ${JSON.stringify(character)}`);
        }

        this.state = "ground";
        return;
      case "percent":
        if (character !== "G") {
          throw new Error(`Unsupported terminal encoding selector ${JSON.stringify(character)}`);
        }

        this.state = "ground";
        return;
      case "ground":
        break;
    }

    if (character === "\u001b") {
      this.state = "escape";
    } else if (character === "\r") {
      this.column = 0;
      this.wrapPending = false;
    } else if (character === "\n") {
      this.lineFeed();
    } else if (character === "\b") {
      this.column = Math.max(0, this.column - 1);
      this.wrapPending = false;
    } else if (character === "\t") {
      this.column = Math.min(this.columns - 1, (Math.floor(this.column / 8) + 1) * 8);
      this.wrapPending = false;
    } else if (character === "\u0007" || character === "\u0000" || character === "\u007f") {
      return;
    } else if (character.codePointAt(0)! >= 0x20) {
      this.print(character);
    } else {
      throw new Error(`Unsupported terminal control ${JSON.stringify(character)}`);
    }
  }

  private consumeEscape(character: string): void {
    this.state = "ground";

    if (character === "[") {
      this.sequence = "";
      this.state = "csi";
    } else if (character === "]") {
      this.stringSequence = "";
      this.state = "osc";
    } else if (character === "P") {
      this.stringSequence = "";
      this.state = "dcs";
    } else if (character === "_") {
      this.stringSequence = "";
      this.state = "apc";
    } else if (character === "(" || character === ")" || character === "*" || character === "+") {
      this.state = "charset";
    } else if (character === "%") {
      this.state = "percent";
    } else if (character === "7") {
      this.savedCursor = { row: this.row, column: this.column };
    } else if (character === "8") {
      if (this.savedCursor) this.moveTo(this.savedCursor.row, this.savedCursor.column);
    } else if (character === "D") {
      this.lineFeed();
    } else if (character === "E") {
      this.column = 0;
      this.lineFeed();
    } else if (character === "M") {
      this.reverseIndex();
    } else if (character === "c") {
      throw new Error("Unsupported terminal reset ESC c");
    } else if (character !== "=" && character !== ">" && character !== "\\") {
      throw new Error(`Unsupported terminal escape ${JSON.stringify(character)}`);
    }
  }

  private consumeCsi(character: string): void {
    const code = character.codePointAt(0)!;

    if (code >= 0x40 && code <= 0x7e) {
      this.applyCsi(this.sequence, character);
      this.sequence = "";
      this.state = "ground";
    } else if (code >= 0x20 && code <= 0x3f) {
      this.sequence += character;

      if (this.sequence.length > 128) throw new Error("Terminal CSI sequence exceeded its bound");
    } else {
      throw new Error(`Invalid terminal CSI byte ${JSON.stringify(character)}`);
    }
  }

  private finishOsc(): void {
    const explicitWidth = /^66;w=1;( |▶)$/u.exec(this.stringSequence);
    const scaledTextQuery = this.stringSequence === "66;s=2; ";

    if (explicitWidth) {
      this.print(explicitWidth[1]!);
    } else if (
      !scaledTextQuery &&
      !/^(?:0;|2;)/u.test(this.stringSequence) &&
      this.stringSequence !== "10;?" &&
      this.stringSequence !== "11;?" &&
      !/^12;(?:#[0-9a-fA-F]{6}|default)$/u.test(this.stringSequence) &&
      this.stringSequence !== "22;" &&
      this.stringSequence !== "22;default" &&
      this.stringSequence !== "99;i=opentui-notifications:p=?;" &&
      this.stringSequence !== "1337;Capabilities" &&
      this.stringSequence !== "7501;?" &&
      this.stringSequence !== "112"
    ) {
      throw new Error(`Unsupported terminal OSC sequence ${this.stringSequence.slice(0, 32)}`);
    }

    this.stringSequence = "";
    this.state = "ground";
  }

  private finishDcs(): void {
    if (this.stringSequence !== "+q4d73") {
      throw new Error(`Unsupported terminal DCS sequence ${this.stringSequence.slice(0, 32)}`);
    }

    this.stringSequence = "";
    this.state = "ground";
  }

  private finishApc(): void {
    if (!/^Gi=31337,s=1,v=1,a=q,t=d,f=24;AAAA$/u.test(this.stringSequence)) {
      throw new Error(`Unsupported terminal APC sequence ${this.stringSequence.slice(0, 32)}`);
    }

    this.stringSequence = "";
    this.state = "ground";
  }

  private appendString(value: string): void {
    this.stringSequence += value;

    if (this.stringSequence.length > 4096)
      throw new Error("Terminal string sequence exceeded its bound");
  }

  private applyCsi(sequence: string, final: string): void {
    const prefix = /^[?<>!=]/u.test(sequence) ? sequence[0]! : "";
    const parameterText = prefix ? sequence.slice(1) : sequence;

    if (final === "m") {
      if (prefix === ">" && (parameterText === "4;0" || parameterText === "4;1")) return;

      if (prefix !== "" || !/^[0-9;]*$/u.test(parameterText))
        throw new Error(`Unsupported terminal SGR ${JSON.stringify(sequence)}`);

      const codes =
        parameterText === "" ? [0] : parameterText.split(";").map((part) => Number(part) || 0);

      for (let index = 0; index < codes.length; index += 1) {
        const code = codes[index]!;

        if (code === 8) throw new Error("The screen observer does not support concealed SGR text");

        if (code === 38 || code === 48) {
          const colorMode = codes[index + 1];

          if (colorMode === 2 && index + 4 < codes.length) index += 4;
          else if (colorMode === 5 && index + 2 < codes.length) index += 2;
          else throw new Error(`Unsupported terminal color SGR ${JSON.stringify(sequence)}`);

          continue;
        }

        if (
          code !== 0 &&
          ![1, 2, 3, 4, 5, 7, 9, 22, 23, 24, 25, 27, 29, 39, 49].includes(code) &&
          !(code >= 30 && code <= 37) &&
          !(code >= 40 && code <= 47) &&
          !(code >= 90 && code <= 97) &&
          !(code >= 100 && code <= 107)
        )
          throw new Error(`Unsupported terminal SGR code ${code}`);
      }

      return;
    }

    if (final === "q") {
      if (prefix === ">" && parameterText === "0") return;
      if (prefix === "" && /^(?:[0-6]|[0-6] )?$/u.test(sequence)) return;
      throw new Error(`Unsupported terminal CSI q sequence ${JSON.stringify(sequence)}`);
    }

    if (final === "n" || final === "c") return;
    if (final === "p" && sequence.endsWith("$")) return;

    if (
      (prefix === "?" && final === "u") ||
      (prefix === "?" && final === "S" && parameterText === "2;1;0")
    )
      return;

    if (final === "t" && prefix === "" && parameterText === "14") return;

    if (final === "h" || final === "l") {
      this.setModes(prefix, parameterText, final === "h");
      return;
    }

    if ((prefix === ">" || prefix === "<") && final === "u") return;

    switch (final) {
      case "H":
      case "f": {
        if (prefix !== "" || !/^\d{0,4}(?:;\d{0,4})?$/u.test(sequence)) {
          throw new Error(
            `Unsupported terminal cursor-position sequence ${JSON.stringify(sequence)}${final}`,
          );
        }

        const parameters =
          sequence === "" ? [] : sequence.split(";").map((part) => Number(part) || 0);
        const targetRow = Math.max(0, (parameters[0] || 1) - 1);
        const targetColumn = Math.max(0, (parameters[1] || 1) - 1);

        this.moveTo(targetRow, targetColumn);
        return;
      }
      case "C": {
        if (prefix !== "" || !/^\d*$/u.test(sequence) || Number(sequence) > 32_767) {
          throw new Error(
            `Unsupported terminal cursor-forward sequence ${JSON.stringify(sequence)}`,
          );
        }

        this.moveTo(this.row, this.column + (Number(sequence) || 1));
        return;
      }
      case "X": {
        if (prefix !== "" || !/^\d*$/u.test(sequence) || Number(sequence) > 32_767) {
          throw new Error(
            `Unsupported terminal erase-character sequence ${JSON.stringify(sequence)}`,
          );
        }

        const end = Math.min(this.columns, this.column + (Number(sequence) || 1));

        this.cells[this.row]!.fill(" ", this.column, end);
        this.wrapPending = false;
        return;
      }
      case "J": {
        if (prefix !== "" || !/^(?:[012])?$/u.test(sequence)) {
          throw new Error(
            `Unsupported terminal erase-display sequence ${JSON.stringify(sequence)}`,
          );
        }

        this.eraseDisplay(sequence === "" ? 0 : Number(sequence));
        return;
      }
      case "K": {
        if (prefix !== "" || !/^(?:[012])?$/u.test(sequence)) {
          throw new Error(`Unsupported terminal erase-line sequence ${JSON.stringify(sequence)}`);
        }

        this.eraseLine(sequence === "" ? 0 : Number(sequence));
        return;
      }
      case "s": {
        if (sequence !== "")
          throw new Error(`Unsupported terminal cursor-save sequence ${JSON.stringify(sequence)}`);

        this.savedCursor = { row: this.row, column: this.column };
        return;
      }
      case "u": {
        if (sequence !== "")
          throw new Error(
            `Unsupported terminal cursor-restore sequence ${JSON.stringify(sequence)}`,
          );

        if (this.savedCursor) this.moveTo(this.savedCursor.row, this.savedCursor.column);
        return;
      }
      default:
        throw new Error(`Unsupported terminal CSI ${JSON.stringify(sequence)}${final}`);
    }
  }

  private setModes(prefix: string, parameterText: string, enabled: boolean): void {
    if (!/^[0-9;]*$/u.test(parameterText)) {
      throw new Error(`Unsupported terminal mode parameters ${JSON.stringify(parameterText)}`);
    }

    const modes =
      parameterText === "" ? [0] : parameterText.split(";").map((part) => Number(part) || 0);

    if (prefix === "?") {
      for (const mode of modes) {
        if (mode === 7) this.wrap = enabled;
        else if (
          mode === 25 ||
          mode === 1 ||
          mode === 9 ||
          mode === 12 ||
          mode === 1000 ||
          mode === 1002 ||
          mode === 1003 ||
          mode === 1004 ||
          mode === 1005 ||
          mode === 1006 ||
          mode === 1007 ||
          mode === 1015 ||
          mode === 1016 ||
          mode === 2004 ||
          mode === 2027 ||
          mode === 2031 ||
          mode === 9001
        ) {
          // These modes affect cursor visibility, keyboard or pointer input, not screen cells.
        } else if (mode === 1049) {
          if (enabled) this.enterAlternateScreen();
          else this.leaveAlternateScreen();
        } else if (mode === 2026) {
          if (enabled) this.synchronizedUpdate = true;
          else if (this.synchronizedUpdate) {
            this.synchronizedUpdate = false;
            this.frames += 1;
            this.completedLines = this.screenLines();
            this.onCompletedFrame?.(this.frames, this.completedLines);
          }
        } else {
          throw new Error(`Unsupported terminal private mode ${mode}`);
        }
      }

      return;
    }

    if (prefix !== "") throw new Error(`Unsupported terminal mode prefix ${prefix}`);

    throw new Error(`Unsupported terminal mode ${modes.join(";")}`);
  }

  private enterAlternateScreen(): void {
    if (this.alternateScreen) return;

    this.savedScreen = {
      cells: this.cells,
      row: this.row,
      column: this.column,
      wrap: this.wrap,
    };
    this.cells = this.blankScreen();
    this.row = 0;
    this.column = 0;
    this.wrapPending = false;
    this.alternateScreen = true;
  }

  private leaveAlternateScreen(): void {
    if (!this.alternateScreen || !this.savedScreen) return;

    const saved = this.savedScreen;

    this.cells = saved.cells;
    this.row = saved.row;
    this.column = saved.column;
    this.wrap = saved.wrap;
    this.wrapPending = false;
    this.savedScreen = undefined;
    this.alternateScreen = false;
  }

  private print(character: string): void {
    if (this.wrapPending) {
      if (this.wrap) {
        this.column = 0;
        this.lineFeed();
      } else {
        this.column = this.columns - 1;
      }

      this.wrapPending = false;
    }

    this.characterWidth(character);

    this.cells[this.row]![this.column] = character;

    if (this.column + 1 >= this.columns) {
      this.column = this.columns - 1;
      this.wrapPending = true;
    } else {
      this.column += 1;
    }
  }

  private characterWidth(character: string): number {
    if (character === "▶") return 1;
    const point = character.codePointAt(0)!;

    if (point >= 0x20 && point <= 0x7e) return 1;
    throw new Error(`Unsupported fixture character ${JSON.stringify(character)}`);
  }

  private moveTo(row: number, column: number): void {
    this.row = Math.max(0, Math.min(this.rows - 1, row));
    this.column = Math.max(0, Math.min(this.columns - 1, column));
    this.wrapPending = false;
  }

  private lineFeed(): void {
    this.wrapPending = false;

    if (this.row === this.rows - 1) {
      this.cells.shift();
      this.cells.push(Array.from({ length: this.columns }, () => " "));
    } else this.row += 1;
  }

  private reverseIndex(): void {
    this.wrapPending = false;

    if (this.row === 0) {
      this.cells.pop();
      this.cells.unshift(Array.from({ length: this.columns }, () => " "));
    } else this.row -= 1;
  }

  private eraseLine(mode: number): void {
    const start = mode === 0 ? this.column : 0;
    const end = mode === 1 ? this.column + 1 : this.columns;

    if (mode < 0 || mode > 2) throw new Error(`Unsupported erase-line mode ${mode}`);

    for (let column = start; column < end; column += 1) this.cells[this.row]![column] = " ";
  }

  private eraseDisplay(mode: number): void {
    if (mode === 2) {
      this.cells = this.blankScreen();
      return;
    }

    if (mode === 0) {
      this.eraseLine(0);

      for (let row = this.row + 1; row < this.rows; row += 1) this.cells[row]!.fill(" ");

      return;
    }

    if (mode === 1) {
      for (let row = 0; row < this.row; row += 1) this.cells[row]!.fill(" ");

      this.eraseLine(1);

      return;
    }

    if (mode === 3) throw new Error("CSI 3J saved-line erasure is outside the observed screen");

    throw new Error(`Unsupported erase-display mode ${mode}`);
  }
}

test("interactive screen matches only presented updates", () => {
  const screen = new InteractiveTerminalScreen(16, 2);
  const expected = { visible: ["ready"] };

  screen.write("\u001b[?2026hready");
  expect(screen.matches(expected)).toBe(false);

  screen.write("\u001b[?2026l");
  expect(screen.matches(expected)).toBe(true);

  screen.write("\u001b[?2026h\u001b[2J");
  expect(screen.matches(expected)).toBe(true);

  screen.write("\u001b[?2026l");
  expect(screen.matches(expected)).toBe(false);

  screen.write("\u001b[Hready\u001b[");
  expect(screen.matches(expected)).toBe(false);

  screen.write("0m");
  expect(screen.matches(expected)).toBe(true);

  const eraseScreen = new InteractiveTerminalScreen(8, 2);

  eraseScreen.write("\u001b[1;1Habcdefgh\u001b[2;1H12345678\u001b[1;3H\u001b[3X");
  expect(eraseScreen.visibleText()).toBe("ab   fgh\n12345678");

  eraseScreen.write("Z\u001b[1;1H\u001b[X");
  expect(eraseScreen.visibleText()).toBe(" bZ  fgh\n12345678");

  eraseScreen.write("\u001b[1;2H\u001b[0X");
  expect(eraseScreen.visibleText()).toBe("  Z  fgh\n12345678");

  eraseScreen.write("\u001b[1;6H\u001b[2");
  expect(eraseScreen.visibleText()).toBe("  Z  fgh\n12345678");

  eraseScreen.write("X");
  expect(eraseScreen.visibleText()).toBe("  Z    h\n12345678");

  eraseScreen.write("\u001b[1;8H\u001b[28XQ\u001b[XR");
  expect(eraseScreen.visibleText()).toBe("  Z    R\n12345678");
});

async function runInteractiveCreator(
  cwd: string,
  destination: string,
  options: InteractiveCreatorOptions,
): Promise<string> {
  const command = [
    process.execPath,
    "x",
    "create-hesperia",
    destination,
    "--interactive",
    ...(options.args ?? []),
  ];
  const decoder = new TextDecoder();
  const screen = new InteractiveTerminalScreen(100, 30);
  let outputChunk = 0;
  let decodedOutputChunk = 0;
  const initialChunk = decodedOutputChunk;
  let initialWaitPending = true;
  let diagnosticCaptureFailed = false;
  let omittedFrames = 0;
  let omittedEvaluations = 0;
  const frames: { frame: number; chunk: number; lines: readonly string[] }[] = [];
  const evaluations: {
    frame: number;
    chunk: number;
    afterFrame: number;
    result: boolean;
    liveRows: readonly string[];
    parserState: string;
    synchronizedUpdate: boolean;
    alternateScreen: boolean;
    row: number;
    column: number;
    wrapPending: boolean;
  }[] = [];

  function initialEvidence() {
    return { frames, evaluations, omittedFrames, omittedEvaluations, diagnosticCaptureFailed };
  }

  screen.onCompletedFrame = (frame, lines) => {
    if (!initialWaitPending) return;

    try {
      if (frames.length < 4) frames.push({ frame, chunk: outputChunk, lines: [...lines] });
      else omittedFrames += 1;
    } catch {
      diagnosticCaptureFailed = true;
    }
  };

  function observedMatch(waiter: InteractiveOutputWaiter, screenText: string): boolean {
    const result = screen.matches(waiter.expected);

    if (initialWaitPending && waiter.expected === options.initialScreen) {
      try {
        if (evaluations.length < 16) {
          evaluations.push({
            frame: screen.completedFrames,
            chunk: outputChunk,
            afterFrame: waiter.afterFrame,
            result,
            liveRows: screenText.split("\n"),
            ...screen.diagnosticState,
          });
        } else omittedEvaluations += 1;
      } catch {
        diagnosticCaptureFailed = true;
      }

      if (result) initialWaitPending = false;
    }

    return result;
  }

  const outputWaiters: InteractiveOutputWaiter[] = [];
  let output = "";
  let screenFailure: Error | undefined;
  let driverStopped: Error | undefined;
  let outputIsClosed = false;
  let finishOutput!: () => void;
  const outputClosed = new Promise<void>((resolve) => {
    finishOutput = resolve;
  });

  function reportInteractiveFailure(error: unknown): void {
    try {
      const transcript = normalizeTerminalOutput(output);

      console.error(
        "Interactive creator failed before settlement: " +
          String(error).slice(0, 4_096) +
          "\n" +
          JSON.stringify({
            completedFrames: screen.completedFrames,
            initialScreenEvidence: initialEvidence(),
            transcriptTruncated: transcript.length > 16_384,
          }) +
          "\n" +
          transcript.slice(-16_384),
      );
    } catch {}
  }

  function notifyOutputWaiters(): void {
    const pendingWaiters = [...outputWaiters];

    for (const waiter of pendingWaiters) {
      const screenText = screen.visibleText();
      const index = outputWaiters.indexOf(waiter);

      if (screenFailure) {
        if (index >= 0) outputWaiters.splice(index, 1);

        waiter.reject(screenFailure);
      } else if (
        (screen.completedFrames > waiter.afterFrame ||
          (!outputIsClosed && decodedOutputChunk > waiter.afterChunk && screen.liveIsPresented)) &&
        observedMatch(waiter, screenText)
      ) {
        if (index >= 0) outputWaiters.splice(index, 1);

        waiter.resolve();
      } else if (outputIsClosed) {
        if (index >= 0) outputWaiters.splice(index, 1);

        waiter.reject(
          new Error(
            "Interactive creator closed PTY output before rendering the expected screen " +
              waiter.expected.visible.join(", ") +
              "\n" +
              screenText,
          ),
        );
      }
    }
  }

  function waitForScreen(
    afterFrame: number,
    afterChunk: number,
    expected: InteractiveScreenExpectation,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (driverStopped) {
        reject(driverStopped);

        return;
      }

      outputWaiters.push({ afterFrame, afterChunk, expected, resolve, reject });
      notifyOutputWaiters();
    });
  }

  const child = Bun.spawn(command, {
    cwd,
    terminal: {
      cols: 100,
      rows: 30,

      data(_terminal, data) {
        outputChunk += 1;
        const decoded = decoder.decode(data, { stream: true });

        if (decoded.length > 0) decodedOutputChunk += 1;

        output += decoded;

        try {
          screen.write(decoded);
        } catch (error) {
          if (!screenFailure) {
            screenFailure = error instanceof Error ? error : new Error(String(error));
            reportInteractiveFailure(screenFailure);
          }
        }

        notifyOutputWaiters();
      },

      exit() {
        outputChunk += 1;
        const decoded = decoder.decode();

        output += decoded;

        try {
          screen.write(decoded);
          screen.finish();
        } catch (error) {
          if (!screenFailure) {
            screenFailure = error instanceof Error ? error : new Error(String(error));
            reportInteractiveFailure(screenFailure);
          }
        }

        outputIsClosed = true;
        notifyOutputWaiters();
        finishOutput();
      },
    },
  });

  let timeout: ReturnType<typeof setTimeout> | undefined;
  let terminalCloseRequested = false;
  let childSettlement = "pending";
  let driverSettlement = "pending";
  let driverProgress = "initial-screen";

  async function driveInteractiveInput(): Promise<void> {
    const terminal = child.terminal;

    if (!terminal) throw new Error("Interactive creator did not start a PTY terminal.");

    await waitForScreen(0, initialChunk, options.initialScreen);

    for (const [index, action] of options.actions.entries()) {
      if (driverStopped) throw driverStopped;

      driverProgress = `action-${index}`;

      const frameStart = screen.completedFrames;
      const chunkStart = decodedOutputChunk;
      const visibleAfter =
        action.screenAfter === undefined
          ? undefined
          : waitForScreen(frameStart, chunkStart, action.screenAfter);

      try {
        terminal.write(action.keys);
      } catch (error) {
        if (visibleAfter !== undefined) void visibleAfter.catch(() => {});

        throw error;
      }

      if (visibleAfter !== undefined) await visibleAfter;
    }

    driverProgress = "complete";
  }

  const childExit = child.exited.then(
    (value) => {
      childSettlement = "fulfilled";

      return value;
    },
    (error: unknown) => {
      childSettlement = "rejected";

      throw error;
    },
  );
  const driver = driveInteractiveInput().then(
    () => {
      driverSettlement = "fulfilled";
    },
    (error: unknown) => {
      driverSettlement = "rejected";

      if (!screenFailure && error !== driverStopped) reportInteractiveFailure(error);

      throw error;
    },
  );
  const completion = Promise.allSettled([childExit, outputClosed, driver]);

  function closeTerminal(failures: unknown[]): void {
    if (child.terminal && !child.terminal.closed) {
      terminalCloseRequested = true;

      try {
        child.terminal.close();
      } catch (error) {
        failures.push(error);
      }
    }
  }

  function failureDetail(): string {
    const transcript = normalizeTerminalOutput(output);
    const transcriptLimit = 16_384;
    const facts = {
      childSettlement,
      childExitCode: child.exitCode,
      terminalOutputClosed: outputIsClosed,
      terminalCloseRequested,
      terminalClosed: child.terminal?.closed ?? null,
      driverSettlement,
      driverProgress,
      completedFrames: screen.completedFrames,
      initialScreenEvidence: initialEvidence(),
      transcriptTruncated: transcript.length > transcriptLimit,
    };

    return JSON.stringify(facts) + "\n" + transcript.slice(-transcriptLimit);
  }

  try {
    const result = await Promise.race([
      completion.then((settled) => ({ kind: "settled" as const, settled })),
      new Promise<{ kind: "deadline" }>((resolveDeadline) => {
        timeout = setTimeout(() => resolveDeadline({ kind: "deadline" }), 30_000);
      }),
    ]);

    if (result.kind === "deadline") {
      const failures: unknown[] = [];
      const deadlineSnapshot = failureDetail();

      try {
        console.error("Interactive creator deadline snapshot before cleanup:\n" + deadlineSnapshot);
      } catch (error) {
        failures.push(error);
      }

      driverStopped = new Error("Interactive creator input stopped at its deadline.");

      for (const waiter of outputWaiters.splice(0)) waiter.reject(driverStopped);

      if (child.exitCode === null) {
        try {
          child.kill();
        } catch (error) {
          failures.push(error);
        }
      }

      closeTerminal(failures);

      throw new AggregateError(
        failures,
        "Interactive creator exceeded its 30000 ms deadline; descendant retirement is unconfirmed.\n" +
          deadlineSnapshot,
      );
    }

    const [exitResult, , driverResult] = result.settled;

    const failures: unknown[] = [];

    if (exitResult.status === "rejected") {
      failures.push(exitResult.reason);

      if (child.exitCode === null) {
        try {
          child.kill();
        } catch (error) {
          failures.push(error);
        }
      }
    }

    if (driverResult.status === "rejected") failures.push(driverResult.reason);
    if (screenFailure) failures.push(screenFailure);

    closeTerminal(failures);

    if (failures.length > 0 || exitResult.status === "rejected") {
      throw new AggregateError(
        failures,
        "Interactive creator did not confirm its requested settlement.\n" + failureDetail(),
      );
    }

    const exitCode = exitResult.value;
    const visibleOutput = normalizeTerminalOutput(output);
    const expectedExitCode = options.expectedExitCode ?? 0;

    if (exitCode !== expectedExitCode) {
      throw new Error(
        command.join(" ") +
          " exited with " +
          exitCode +
          "; expected " +
          expectedExitCode +
          "\n" +
          failureDetail(),
      );
    }

    return visibleOutput;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function pack(
  workspace: string,
  packageDirectory: string,
  builtFile: string,
): Promise<string> {
  const supplied = await suppliedReleaseArchive(packageDirectory);

  if (supplied) return supplied;

  await stat(join(packageDirectory, builtFile));

  const before = new Set(await readdir(workspace));

  await run(
    packageDirectory,
    "pm",
    "pack",
    "--destination",
    workspace,
    "--ignore-scripts",
    "--quiet",
  );

  const [filename] = (await readdir(workspace)).filter(
    (entry) => entry.endsWith(".tgz") && !before.has(entry),
  );

  if (!filename) throw new Error(`Packing ${packageDirectory} produced no tarball`);

  return join(workspace, filename).replaceAll("\\", "/");
}

interface IntegratedServer {
  readonly child: ReturnType<typeof Bun.spawn>;
  readonly url: URL;
}

interface GeneratedEntryMessage {
  readonly kind: string;
  readonly [key: string]: unknown;
}

interface GeneratedEntryWaiter {
  readonly kind: string;
  readonly resolve: (message: GeneratedEntryMessage) => void;
  readonly reject: (error: Error) => void;
}

interface GeneratedEntryServer {
  readonly child: ReturnType<typeof Bun.spawn>;
  readonly url: URL;
  readonly stdoutTask: Promise<string>;
  readonly stderrTask: Promise<string>;
  send(message: { readonly kind: string }): void;
  waitForMessage(kind: string, timeoutMs?: number): Promise<GeneratedEntryMessage>;
}

const generatedEntryDriver = `
const send = (message) => {
  if (typeof process.send !== "function") throw new Error("Bun IPC is not available");
  process.send(message);
};

const serializeError = (error) => ({
  name: error instanceof Error ? error.name : "Error",
  message: error instanceof Error ? error.message : String(error),
});

let entry;
let response;
let shutdownSettled = false;

try {
  const internals = await import(process.env.HESPERIA_INTERNALS_URL);
  const serverModule = await import(process.env.HESPERIA_SERVER_MODULE_URL);
  const app = serverModule.app;

  if (typeof app.onStop !== "function") throw new Error("Elysia does not expose its stop hook");

  app.onStop(() =>
    send({
      kind: "listener-stopped",
      serverCleared: app.server === undefined || app.server === null,
    }),
  );

  entry = await import(process.env.HESPERIA_ENTRY_URL);
  const serverURL = serverModule.app.server?.url;

  if (!serverURL) throw new Error("The generated Elysia entry did not start its listener");

  const asset = new URL("/dashboard/_hesperia/startup.js", serverURL);
  response = internals.handleHesperiaRequest(new Request(asset));

  if (!response || response.status !== 200 || !response.body)
    throw new Error("The targeted host did not claim its startup asset");

  process.on("message", (message) => {
    if (!message || typeof message !== "object" || typeof message.kind !== "string") return;

    if (message.kind === "shutdown") {
      const first = entry.shutdown();
      const second = entry.shutdown();

      void first.then(
        () => {
          shutdownSettled = true;
          send({ kind: "shutdown-result", status: "fulfilled" });
        },
        (reason) => {
          shutdownSettled = true;
          send({ kind: "shutdown-result", status: "rejected", error: serializeError(reason) });
        },
      );

      send({ kind: "shutdown-started", samePromise: first === second });
    } else if (message.kind === "probe-shutdown") {
      send({ kind: "shutdown-probe", settled: shutdownSettled });
    } else if (message.kind === "cancel-body") {
      const wasSettled = shutdownSettled;

      void response.body.cancel().then(
        () => send({ kind: "body-cancelled", shutdownWasSettled: wasSettled }),
        (reason) =>
          send({ kind: "body-cancel-failed", shutdownWasSettled: wasSettled, error: serializeError(reason) }),
      );
    } else if (message.kind === "disconnect") process.disconnect?.();
  });

  send({ kind: "ready", url: serverURL.href });
  send({ kind: "claimed-body", status: response.status });
} catch (error) {
  send({ kind: "startup-error", error: serializeError(error) });

  try {
    await entry?.shutdown();
  } catch {}

  process.disconnect?.();
}
`;

function asGeneratedEntryMessage(value: unknown): GeneratedEntryMessage | undefined {
  if (
    value === null ||
    typeof value !== "object" ||
    !("kind" in value) ||
    typeof value.kind !== "string"
  )
    return undefined;

  return value as GeneratedEntryMessage;
}

async function startGeneratedEntry(
  application: string,
  driver: string,
): Promise<GeneratedEntryServer> {
  const driverFile = join(driver, "generated-entry-driver.mjs");

  await writeFile(driverFile, generatedEntryDriver);

  const waiters: GeneratedEntryWaiter[] = [];
  const messages: GeneratedEntryMessage[] = [];
  let driverFailure: Error | undefined;

  const rejectWaiters = (error: Error): void => {
    for (const waiter of waiters.splice(0)) waiter.reject(error);
  };

  const deliverMessage = (message: GeneratedEntryMessage): void => {
    if (message.kind === "startup-error" || message.kind === "body-cancel-failed") {
      const error = message.error as { name?: unknown; message?: unknown } | undefined;
      const phase = message.kind === "startup-error" ? "start" : "cancel the claimed body";

      driverFailure = new Error(
        `Generated entry could not ${phase}: ${String(error?.name ?? "Error")}: ${String(error?.message ?? "unknown error")}`,
      );
      rejectWaiters(driverFailure);

      return;
    }

    const index = waiters.findIndex((waiter) => waiter.kind === message.kind);

    if (index < 0) {
      messages.push(message);

      return;
    }

    waiters.splice(index, 1)[0]!.resolve(message);
  };

  const child = Bun.spawn([process.execPath, driverFile], {
    cwd: application,
    env: {
      ...process.env,
      PORT: "0",
      HESPERIA_ENTRY_URL: pathToFileURL(join(application, "src/server-entry.ts")).href,
      HESPERIA_INTERNALS_URL: pathToFileURL(join(application, "src/server-internals.ts")).href,
      HESPERIA_SERVER_MODULE_URL: pathToFileURL(join(application, "src/server.ts")).href,
    },
    stdout: "pipe",
    stderr: "pipe",
    ipc(message) {
      const parsed = asGeneratedEntryMessage(message);

      if (parsed) deliverMessage(parsed);
    },
  });

  const stdoutTask = new Response(child.stdout).text();
  const stderrTask = new Response(child.stderr).text();

  void child.exited.then((exitCode) => {
    rejectWaiters(new Error(`Generated entry process exited before IPC response (${exitCode})`));
  });

  const waitForMessage = (kind: string, timeoutMs = 10_000): Promise<GeneratedEntryMessage> => {
    if (driverFailure) return Promise.reject(driverFailure);

    const existing = messages.findIndex((message) => message.kind === kind);

    if (existing >= 0) return Promise.resolve(messages.splice(existing, 1)[0]!);

    return new Promise((resolveMessage, rejectMessage) => {
      let waiter: GeneratedEntryWaiter | undefined;
      const timer = setTimeout(() => {
        const index = waiter ? waiters.indexOf(waiter) : -1;

        if (index >= 0) waiters.splice(index, 1);

        rejectMessage(new Error(`Generated entry did not send ${kind} within ${timeoutMs} ms`));
      }, timeoutMs);

      waiter = {
        kind,
        resolve(message) {
          clearTimeout(timer);
          resolveMessage(message);
        },
        reject(error) {
          clearTimeout(timer);
          rejectMessage(error);
        },
      };

      waiters.push(waiter);
    });
  };

  try {
    const ready = await waitForMessage("ready");
    const claimedBody = await waitForMessage("claimed-body");

    if (typeof ready.url !== "string") throw new Error("Generated entry did not report its URL");

    if (claimedBody.status !== 200)
      throw new Error(`Generated target host returned ${String(claimedBody.status)} for its asset`);

    return {
      child,
      url: new URL(ready.url),
      stdoutTask,
      stderrTask,
      send(message) {
        child.send(message);
      },
      waitForMessage,
    };
  } catch (error) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([
      child.exited.then(() => true),
      new Promise<boolean>((resolveExit) => {
        timer = setTimeout(() => resolveExit(false), 2_000);
      }),
    ]);

    if (timer) clearTimeout(timer);

    if (!exited) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }

    await child.exited;

    throw error;
  }
}

async function waitForListenerClose(url: URL): Promise<void> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });

    await response.body?.cancel();

    throw new Error(`Generated Elysia listener still accepted HTTP at ${url}`);
  } catch (error) {
    const connectionCode = (value: unknown) =>
      value !== null && typeof value === "object" && "code" in value ? value.code : undefined;

    if (
      error instanceof Error &&
      ["ECONNREFUSED", "ConnectionRefused"].includes(String(connectionCode(error)))
    )
      return;

    if (
      error instanceof Error &&
      "cause" in error &&
      ["ECONNREFUSED", "ConnectionRefused"].includes(String(connectionCode(error.cause)))
    )
      return;

    throw error;
  }
}

async function containGeneratedEntryFailure(server: GeneratedEntryServer): Promise<void> {
  if (server.child.exitCode !== null) {
    await server.child.exited;

    return;
  }

  try {
    server.send({ kind: "shutdown" });
  } catch {}

  try {
    await server.waitForMessage("shutdown-started", 1_000);
  } catch {}

  try {
    server.send({ kind: "cancel-body" });
  } catch {}

  try {
    await server.waitForMessage("body-cancelled", 1_000);
  } catch {}

  try {
    server.send({ kind: "disconnect" });
  } catch {}

  const stopped = await Promise.race([
    server.child.exited.then(() => true),
    new Promise<boolean>((resolveStop) => setTimeout(() => resolveStop(false), 2_000)),
  ]);

  if (!stopped) server.child.kill("SIGKILL");

  await server.child.exited;
}

async function waitForGeneratedEntryExit(
  server: GeneratedEntryServer,
  timeoutMs = 5_000,
): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const outcome = await Promise.race([
      server.child.exited.then((exitCode) => ({ kind: "exit" as const, exitCode })),
      new Promise<{ readonly kind: "timeout" }>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout({ kind: "timeout" }), timeoutMs);
      }),
    ]);

    if (outcome.kind === "timeout")
      throw new Error(`Generated entry process did not exit within ${timeoutMs} ms`);

    return outcome.exitCode;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function startIntegratedServer(
  application: string,
  serverLabel: "Elysia" | "preview" = "Elysia",
  ...args: string[]
): Promise<IntegratedServer> {
  const child = Bun.spawn([process.execPath, "run", "preview", ...args], {
    cwd: application,
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });

  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();

  let output = "";

  try {
    while (true) {
      const chunk = await reader.read();

      if (chunk.done) {
        const [exitCode, stderr] = await Promise.all([
          child.exited,
          new Response(child.stderr as ReadableStream<Uint8Array>).text(),
        ]);

        throw new Error(
          `Integrated server exited before listening (${exitCode})\n${output}\n${stderr}`,
        );
      }

      output += new TextDecoder().decode(chunk.value);

      const match =
        serverLabel === "Elysia"
          ? output.match(/Hesperia Elysia: (https?:\/\/[^\s]+)/u)
          : output.match(/Hesperia preview: (https?:\/\/[^\s]+)/u);

      if (match) return { child, url: new URL(match[1]!) };
    }
  } catch (error) {
    if (child.exitCode === null) await terminateIntegratedServerProcess(child);

    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function terminateIntegratedServerProcess(
  child: ReturnType<typeof Bun.spawn>,
): Promise<void> {
  if (child.exitCode !== null) {
    await child.exited;

    return;
  }

  if (process.platform === "win32") {
    const termination = Bun.spawn(["taskkill.exe", "/PID", String(child.pid), "/T", "/F"], {
      stdout: "pipe",
      stderr: "pipe",
    });

    const [exitCode, stdout, stderr] = await Promise.all([
      termination.exited,
      new Response(termination.stdout).text(),
      new Response(termination.stderr).text(),
    ]);

    if (exitCode !== 0) {
      throw new Error(
        `Could not terminate integrated server process tree ${child.pid} (taskkill ${exitCode}, launcher ${String(child.exitCode)})\n${stdout}\n${stderr}`,
      );
    }
  } else {
    child.kill();
  }

  await child.exited;
}

async function stopIntegratedServer(server: IntegratedServer): Promise<void> {
  await terminateIntegratedServerProcess(server.child);
}

async function runExpectingFailure(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
  ...args: string[]
): Promise<{ readonly exitCode: number | null; readonly output: string }> {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  return { exitCode, output: stdout + stderr };
}

async function prepareInstalledCreatorFixture(workspace: string) {
  const driver = join(workspace, "command driver");

  await mkdir(driver);

  const tarballs = {
    hesperia: await pack(workspace, resolve(packageRoot, "packages/hesperia"), "dist/index.js"),
    compiler: await pack(workspace, resolve(packageRoot, "packages/compiler"), "dist/index.js"),
    elysia: await pack(workspace, resolve(packageRoot, "packages/elysia"), "dist/index.js"),
    hosting: await pack(workspace, resolve(packageRoot, "packages/hosting"), "dist/index.js"),
    tooling: await pack(
      workspace,
      resolve(packageRoot, "packages/tooling"),
      "dist/project-service.js",
    ),
    languageServer: await pack(
      workspace,
      resolve(packageRoot, "packages/language-server"),
      "dist/cli.js",
    ),
    creator: await pack(workspace, resolve(packageRoot, "packages/create-hesperia"), "dist/cli.js"),
  };

  const aeoliaVersion = await readPinnedAeoliaVersion(packageRoot);
  const aeoliaArchive = await privateAeoliaArchive();

  const reviewed = await realpath(await previewArchive(packageRoot, aeoliaVersion));

  expect(aeoliaArchive).toBe(reviewed.replaceAll("\\", "/"));

  const aeoliaSource = aeoliaArchive ?? aeoliaVersion;
  let privateFixture: PrivateAeoliaFixture | undefined;

  if (aeoliaArchive) {
    const members: PrivateAeoliaFixture["members"][number][] = [];

    for (const member of privateFixtureMembers(aeoliaVersion)) {
      const archive = member.owner === "aeolia" ? aeoliaArchive : tarballs.hesperia;

      members.push({ ...member, bytes: await packedFile(archive, member.path) });
    }

    privateFixture = {
      archive: aeoliaArchive,
      hesperiaArchive: tarballs.hesperia,
      version: aeoliaVersion,
      members,
    };
  }

  const overrides = {
    aeolia: aeoliaSource,
    hesperia: tarballs.hesperia,
    "@hesperia/compiler": tarballs.compiler,
    "@hesperia/elysia": tarballs.elysia,
    "@hesperia/hosting": tarballs.hosting,
    "@hesperia/tooling": tarballs.tooling,
    "@hesperia/language-server": tarballs.languageServer,
  };

  await writeFile(
    join(driver, "package.json"),
    JSON.stringify(
      {
        name: "hesperia-create-command-driver",
        private: true,
        type: "module",
        dependencies: {
          "create-hesperia": tarballs.creator,
          ...(privateFixture ? { aeolia: aeoliaSource } : {}),
        },
        ...(privateFixture ? { overrides } : {}),
      },
      null,
      2,
    ),
  );

  await run(driver, "install", "--ignore-scripts");

  if (privateFixture) {
    const driverManifest = join(driver, "package.json");
    const creatorManifest = createRequire(driverManifest).resolve("create-hesperia/package.json");

    await assertPrivateFixturePayload(driverManifest, creatorManifest, privateFixture);
  }

  return { driver, tarballs, aeoliaVersion, aeoliaSource, overrides, privateFixture };
}

function readCreatorJson(output: string, terminal = false): Record<string, unknown> {
  const lines = output.trim().split(/\r?\n/u);
  // A PTY combines progress on stderr and the final stdout frame.
  const frames = terminal ? lines.filter((line) => line.trimStart().startsWith("{")) : lines;

  expect(frames).toHaveLength(1);

  const parsed: unknown = JSON.parse(frames[0]!);

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Expected one Creator JSON object");

  return parsed as Record<string, unknown>;
}

interface PosixCreatorObservation {
  readonly path: string;
  readonly nonce: string;
}

async function readPosixCreatorObservation(observation: PosixCreatorObservation, cliPid: number) {
  try {
    const info = await lstat(observation.path);

    if (!info.isFile() || info.nlink !== 1 || info.size > 2048) return { receipt: "invalid" };

    const value: unknown = JSON.parse(await readFile(observation.path, "utf8"));

    if (!value || typeof value !== "object" || Array.isArray(value)) return { receipt: "invalid" };

    const row = value as Record<string, unknown>;

    if (
      row.nonce !== observation.nonce ||
      row.cliPid !== cliPid ||
      (row.installerPid !== null &&
        (typeof row.installerPid !== "number" ||
          !Number.isSafeInteger(row.installerPid) ||
          row.installerPid < 1 ||
          row.installerPid === cliPid)) ||
      (row.callback !== null && row.callback !== "SIGINT" && row.callback !== "SIGTERM") ||
      (row.installerAtCallback !== null &&
        ((row.installerAtCallback !== "settled" && row.installerAtCallback !== "unsettled") ||
          row.callback === null ||
          row.installerPid === null)) ||
      (row.installerExit !== null && !Number.isSafeInteger(row.installerExit)) ||
      ![null, "SIGINT", "SIGTERM", "SIGKILL", "other"].some(
        (signal) => signal === row.installerSignal,
      ) ||
      (row.installerPid === null && (row.installerExit !== null || row.installerSignal !== null))
    ) {
      return { receipt: "invalid" };
    }

    return {
      receipt: "matched",
      cliPid,
      installerPid: row.installerPid,
      callback: row.callback,
      installerAtCallback: row.installerAtCallback,
      installerExit: row.installerExit,
      installerSignal: row.installerSignal,
    };
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";

    return { receipt: missing ? "missing" : "invalid" };
  }
}

function posixCreatorFailure(result: Record<string, unknown>) {
  const { message, retirement, cleanup } = result;
  const installerExit =
    typeof message === "string"
      ? /^Dependency installation failed with exit code (-?[0-9]{1,3})\.$/u.exec(message)?.[1]
      : undefined;
  let failure = "other";

  if (installerExit !== undefined) {
    failure = "installer-exit";
  } else if (
    message === "Bun install exited, but captured output did not reach EOF within five seconds."
  ) {
    failure = "output-drain";
  } else if (message === "Captured installer output was not fully delivered.") {
    failure = "output-delivery";
  } else if (
    typeof message === "string" &&
    message.startsWith("Creator operation retirement failed:")
  ) {
    failure = "operation-retirement";
  }

  const cleanupStatus =
    cleanup && typeof cleanup === "object" && "status" in cleanup ? cleanup.status : undefined;

  return {
    failure,
    ...(installerExit === undefined ? {} : { reportedInstallerExit: Number(installerExit) }),
    retirement:
      retirement === "not-started" || retirement === "complete" || retirement === "incomplete"
        ? retirement
        : "unknown",
    cleanup:
      cleanupStatus === "not-needed" || cleanupStatus === "complete" || cleanupStatus === "retained"
        ? cleanupStatus
        : "unknown",
  };
}

async function cancelInstalledCreatorJson(
  cwd: string,
  entry: string,
  destination: string,
  env: Record<string, string | undefined>,
  installerStarted: Promise<void>,
  observation?: PosixCreatorObservation,
): Promise<{
  readonly exitCode: number;
  readonly output: string;
  readonly interruptBytes: number;
  readonly terminalExitObserved: boolean;
  readonly cliPid: number;
}> {
  const decoder = new TextDecoder();
  let output = "";
  let outputBytes = 0;
  let outputOverflow = false;
  const outputLimit = 1_048_576;
  let registryReady = false;
  let interruptAttempted = false;
  let interruptBytes: number | undefined;
  let terminalExitObserved = false;
  let terminalExitCode: number | undefined;
  let terminalExitSignal: string | null | undefined;
  let observedExitCode: number | undefined;
  let finishOutput!: () => void;
  const outputClosed = new Promise<void>((resolve) => {
    finishOutput = resolve;
  });
  const command = [
    process.execPath,
    ...(observation ? ["--preload", join(import.meta.dir, "creator-posix-observer.mjs")] : []),
    entry,
    destination,
    "--json",
    "--host",
    "none",
  ];
  const child = Bun.spawn(command, {
    cwd,
    env: observation
      ? {
          ...env,
          HESPERIA_TEST_CREATOR_POSIX_RECEIPT: observation.path,
          HESPERIA_TEST_CREATOR_POSIX_NONCE: observation.nonce,
        }
      : env,
    terminal: {
      cols: 100,
      rows: 30,
      data(_terminal, data) {
        outputBytes += data.byteLength;

        if (outputBytes > outputLimit) outputOverflow = true;
        else output += decoder.decode(data, { stream: true });
      },
      exit(_terminal, code, signal) {
        terminalExitObserved = true;
        terminalExitCode = code;
        terminalExitSignal = signal;

        if (!outputOverflow) output += decoder.decode();

        finishOutput();
      },
    },
  });
  let childFinished = false;
  const childExit = child.exited.then((code) => {
    childFinished = true;
    observedExitCode = code;
    return code;
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("JSON creator cancellation timed out")), 30_000);
  });

  try {
    await Promise.race([
      installerStarted,
      childExit.then((code) => {
        throw new Error(`Creator exited before the installer reached the registry: ${code}`);
      }),
      timedOut,
    ]);
    registryReady = true;
    if (!child.terminal) throw new Error("Creator terminal was not acquired");
    interruptAttempted = true;
    interruptBytes = child.terminal.write("\u0003");

    const exitCode = await Promise.race([
      Promise.all([childExit, outputClosed]).then(([code]) => code),
      timedOut,
    ]);

    if (outputOverflow) throw new Error("Creator JSON terminal output exceeded its capture limit");

    return {
      exitCode,
      output: normalizeTerminalOutput(output),
      interruptBytes,
      terminalExitObserved,
      cliPid: child.pid,
    };
  } catch (error) {
    console.error(
      `Creator JSON cancellation observation: ${JSON.stringify({
        registryReady,
        interruptAttempted,
        interruptBytes,
        childFinished,
        observedExitCode,
        childSignalCode: child.signalCode,
        terminalExitObserved,
        terminalExitCode,
        terminalExitSignal,
        terminalHandleClosed: child.terminal?.closed,
        outputBytes,
        outputOverflow,
        outputTail: normalizeTerminalOutput(output).slice(-2048),
      })}`,
    );
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);

    if (!childFinished) {
      if (process.platform === "win32") {
        await terminateIntegratedServerProcess(child);
      } else {
        child.kill();
        await childExit;
      }
    }

    if (child.terminal && !child.terminal.closed) child.terminal.close();
  }
}

interface WindowsCancellationResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly job: {
    readonly remainingMembers: number;
    readonly limitTerminations: number;
    readonly disarmed: boolean;
  };
}

async function cancelWindowsInstalledCreator(
  driver: string,
  entry: string,
  destination: string,
  registryUrl: string,
  proofUrl: string,
  cache: string,
  outputRoot: string,
): Promise<WindowsCancellationResult> {
  const helper = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "creator-windows-signal.mjs"),
      driver,
      entry,
      destination,
      registryUrl,
      proofUrl,
      cache,
      outputRoot,
    ],
    { cwd: driver, stdout: "pipe", stderr: "pipe" },
  );
  const exit = helper.exited;
  const stdout = new Response(helper.stdout).text();
  const stderr = new Response(helper.stderr).text();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Windows Creator fixture timed out")), 60_000);
  });
  let result: WindowsCancellationResult | undefined;
  let fixtureFailed = false;
  let fixtureError: unknown;
  const cleanupErrors: unknown[] = [];

  try {
    const [code, out, err] = await Promise.race([Promise.all([exit, stdout, stderr]), timeout]);

    if (code !== 0) throw new Error(`Windows Creator fixture failed (${code})\n${err}\n${out}`);
    result = JSON.parse(out) as WindowsCancellationResult;
    expect(result.job).toStrictEqual({ remainingMembers: 1, limitTerminations: 0, disarmed: true });
    console.error(
      "Windows Creator signal evidence: " +
        JSON.stringify({ ...result, stdout: undefined, stderr: undefined }),
    );
  } catch (error) {
    fixtureFailed = true;
    fixtureError = error;
  } finally {
    if (timer) clearTimeout(timer);

    if (helper.exitCode === null) {
      try {
        helper.kill();
      } catch (error) {
        cleanupErrors.push(error);
      }

      try {
        const retired = await Promise.race([
          exit.then(() => true),
          Bun.sleep(5000).then(() => false),
        ]);

        if (!retired)
          cleanupErrors.push(new Error("Windows Creator fixture retirement is unconfirmed"));
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }

  if (fixtureFailed && cleanupErrors.length > 0) {
    throw new AggregateError(
      [fixtureError, ...cleanupErrors],
      "Windows Creator fixture and cleanup failed",
    );
  }

  if (fixtureFailed) throw fixtureError;

  if (cleanupErrors.length > 0)
    throw new AggregateError(cleanupErrors, "Windows Creator fixture cleanup failed");

  if (!result) throw new Error("Windows Creator fixture produced no result");
  return result;
}

test("packed Creator reports installer failure separately from unconfirmed exit", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-create-installer-failures-"));
  let workspaceRemovable = true;

  try {
    const { driver } = await prepareInstalledCreatorFixture(workspace);
    let registryRequests = 0;
    const observing = new Set<string>();
    const held: ((response: Response) => void)[] = [];
    const registry = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const fault = /^\/observe-(access|rejection)\//u.exec(new URL(request.url).pathname)?.[1];

        if (fault) {
          return new Promise<Response>((resolveRequest) => {
            held.push(resolveRequest);

            if (!observing.has(fault)) {
              observing.add(fault);
              writeFileSync(join(driver, fault + ".requested"), "", { flag: "wx" });
            }
          });
        }

        registryRequests++;

        return new Response("Not found", { status: 404 });
      },
    });

    try {
      for (const fault of ["registry", "access", "rejection"]) {
        const unobserved = fault !== "registry";
        const destination = join(workspace, unobserved ? "Unobserved " + fault : "Failed Frontend");
        const command = unobserved
          ? [
              "--preload",
              join(import.meta.dir, "fixtures/creator-installer-observation.mjs"),
              join(driver, "node_modules/create-hesperia/dist/cli.js"),
            ]
          : ["x", "create-hesperia"];

        workspaceRemovable = false;

        const result = await run(
          driver,
          {
            timeoutMs: 30_000,
            env: {
              ...process.env,
              HESPERIA_INSTALLER_FAILURE: fault,
              BUN_CONFIG_REGISTRY: unobserved
                ? new URL("observe-" + fault + "/", registry.url).href
                : registry.url.href,
              BUN_INSTALL_CACHE_DIR: join(
                workspace,
                unobserved ? "observer-cache-" + fault : "failure-cache",
              ),
            },
            onUnconfirmedRetirement: () => {
              workspaceRemovable = false;
            },
          },
          ...command,
          destination,
          "--json",
          "--host",
          "none",
        );

        expect(result.exitCode).toBe(1);

        const failure = readCreatorJson(result.stdout);

        expect(failure).toStrictEqual({
          schemaVersion: 1,
          status: "failed",
          projectRoot: destination,
          packageName: unobserved ? "unobserved-" + fault : "failed-frontend",
          message: unobserved
            ? "Installer exit " + fault + " failed"
            : expect.stringContaining("Dependency installation failed"),
          cleanup: {
            status: "retained",
            retainedPaths: [destination],
            reason: "The scaffold was complete and remains available after installation failed.",
          },
          retirement: unobserved ? "incomplete" : "complete",
        });
        expect((await stat(join(destination, "package.json"))).isFile()).toBe(true);

        if (unobserved) {
          expect(observing.has(fault)).toBe(true);

          const text = await readFile(join(driver, fault + ".jsonl"), "utf8");
          const events = text
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { event: string; pid: number; detail?: unknown });
          const pid = events[0]?.pid;

          if (!pid || !Number.isSafeInteger(pid)) throw new Error("Missing installer PID");

          expect(pid).toBeGreaterThan(0);
          expect(events.every((event) => event.pid === pid)).toBe(true);
          expect(events.filter((event) => event.event === "observation-failed")).toHaveLength(1);
          expect(events[0]?.event).toBe("observation-failed");
          expect(events[1]).toStrictEqual({ event: "stop", pid, detail: "SIGINT" });

          expect(events.some((event) => event.event === "fallback")).toBe(false);

          const exits = events.filter((event) => event.event === "exited");

          expect(exits).toHaveLength(1);
          expect(events.at(-1)?.event).toBe("exited");
          expect(Number.isInteger(exits[0]?.detail)).toBe(true);
          expect(result.stderr).toContain("Creator retirement is still incomplete");
          expect(result.stderr).toContain("Bun install may still be active with PID " + pid);
        } else {
          expect(registryRequests).toBeGreaterThan(0);
          expect(result.stderr).not.toContain("Creator retirement is still incomplete");
        }

        workspaceRemovable = true;
      }
    } finally {
      for (const release of held) release(new Response("Not found", { status: 404 }));

      registry.stop(true);
    }
  } finally {
    if (workspaceRemovable) await rm(workspace, { recursive: true, force: true });
    else console.error("Retained installer observation fixture at " + workspace);
  }
}, 240_000);

test("packed creator retires its blocked JSON installer after an actual interrupt", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-create-cancel-"));
  let workspaceRemovable = true;

  try {
    const { driver } = await prepareInstalledCreatorFixture(workspace);
    let registryRequests = 0;
    let blockRegistry = false;
    let activeRegistryPath = "/";
    let heldRequest: Request | undefined;
    let heldAt = 0;
    const proofPath = `/creator-signal-proof-${crypto.randomUUID()}`;
    let notifyInstallerStarted!: () => void;
    const installerStarted = new Promise<void>((resolve) => {
      notifyInstallerStarted = resolve;
    });
    const blockedRequests: ((response: Response) => void)[] = [];
    const registry = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const pathname = new URL(request.url).pathname;

        if (pathname === proofPath) {
          return Response.json({
            live: Boolean(heldRequest && !heldRequest.signal.aborted),
            ageMs: heldAt ? Date.now() - heldAt : null,
          });
        }

        registryRequests++;

        if (blockRegistry) {
          if (pathname.startsWith(activeRegistryPath)) {
            if (!heldRequest) {
              heldRequest = request;
              heldAt = Date.now();
            }

            notifyInstallerStarted();
          }

          return new Promise<Response>((resolve) => blockedRequests.push(resolve));
        }

        return new Response("Not found", { status: 404 });
      },
    });

    try {
      const cancelledApplication = join(workspace, "Cancelled JSON Frontend");

      blockRegistry = true;
      workspaceRemovable = false;
      const creatorEntry = join(driver, "node_modules/create-hesperia/dist/cli.js");
      const posixObservation =
        process.platform === "linux"
          ? {
              path: join(workspace, "creator-posix-observation.json"),
              nonce: crypto.randomUUID(),
            }
          : undefined;
      let posixTerminal: Awaited<ReturnType<typeof cancelInstalledCreatorJson>> | undefined;
      let cancelled: {
        readonly exitCode: number;
        readonly output: string;
        readonly jsonOutput: string;
        readonly mergedTerminal: boolean;
      };

      if (process.platform === "win32") {
        activeRegistryPath = "/direct/";
        const windows = await cancelWindowsInstalledCreator(
          driver,
          creatorEntry,
          cancelledApplication,
          new URL("direct/", registry.url).href,
          new URL(proofPath, registry.url).href,
          join(workspace, "json-cancel-cache"),
          join(workspace, "windows-cancellation-observation"),
        );

        cancelled = {
          exitCode: windows.exitCode,
          output: windows.stderr,
          jsonOutput: windows.stdout,
          mergedTerminal: false,
        };
      } else {
        const terminal = await cancelInstalledCreatorJson(
          driver,
          creatorEntry,
          cancelledApplication,
          {
            ...process.env,
            BUN_CONFIG_REGISTRY: registry.url.href,
            BUN_INSTALL_CACHE_DIR: join(workspace, "json-cancel-cache"),
          },
          installerStarted,
          posixObservation,
        );

        expect(terminal.interruptBytes).toBe(1);
        expect(terminal.terminalExitObserved).toBe(true);
        posixTerminal = terminal;
        cancelled = { ...terminal, jsonOutput: terminal.output, mergedTerminal: true };
      }

      const cancelledResult = readCreatorJson(cancelled.jsonOutput, cancelled.mergedTerminal);

      workspaceRemovable = cancelledResult.retirement === "complete";

      if (cancelled.exitCode !== 130) {
        const { status } = cancelledResult;
        const knownStatus = status === "created" || status === "failed" || status === "cancelled";

        console.error("Creator JSON cancellation unexpected exit", {
          exitCode: cancelled.exitCode,
          status: knownStatus ? status : "unknown",
          reportedInstallation: Object.hasOwn(cancelledResult, "installation"),
          reportedInstaller: Object.hasOwn(cancelledResult, "installer"),
          ...(posixObservation && posixTerminal
            ? {
                ...posixCreatorFailure(cancelledResult),
                interruptBytes: posixTerminal.interruptBytes,
                terminalExitObserved: posixTerminal.terminalExitObserved,
                observation: await readPosixCreatorObservation(
                  posixObservation,
                  posixTerminal.cliPid,
                ),
              }
            : {}),
        });
      }

      expect(registryRequests).toBeGreaterThan(0);
      expect(cancelled.exitCode).toBe(130);
      expect(cancelled.output).not.toContain("Choose a host integration:");
      expect(cancelled.output).toContain("Creation cancelled.");
      expect(cancelledResult.schemaVersion).toBe(1);
      expect(cancelledResult.status).toBe("cancelled");
      expect(cancelledResult.projectRoot).toBe(cancelledApplication);
      expect(cancelledResult.packageName).toBe("cancelled-json-frontend");
      expect(cancelledResult.retirement).toBe("complete");
      expect(cancelledResult.cleanup).toStrictEqual({
        status: "retained",
        retainedPaths: [cancelledApplication],
        reason: "The scaffold completed before cancellation, so it was kept.",
      });
      expect(cancelledResult).not.toHaveProperty("installation");
      expect(cancelledResult).not.toHaveProperty("installer");
      expect(Object.keys(cancelledResult).sort()).toStrictEqual(
        ["schemaVersion", "status", "projectRoot", "packageName", "cleanup", "retirement"].sort(),
      );
    } finally {
      for (const release of blockedRequests) release(new Response("Not found", { status: 404 }));
      registry.stop(true);
    }
  } finally {
    if (workspaceRemovable) await rm(workspace, { recursive: true, force: true });
    else console.error("Retained creator cancellation fixture at " + workspace);
  }
}, 240_000);

test("packed creator reports the completed interactive result", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-create-installed-"));
  const interactiveInitialDestination = join(workspace, "Interactive Frontend");
  const interactiveApplication = join(workspace, "Interactive Frontend Edited");
  let passed = false;
  let preserveWorkspaceAfterUnconfirmedCommand = false;

  try {
    const { driver } = await prepareInstalledCreatorFixture(workspace);

    preserveWorkspaceAfterUnconfirmedCommand = true;

    const interactiveOutput = await runInteractiveCreator(driver, interactiveInitialDestination, {
      args: ["--host", "elysia", "--no-install"],
      initialScreen: {
        visible: [
          "Development runtime: Bun (supported by these starters).",
          "Deployment runtime is unavailable for the current browser/static starters.",
          "[x] Include Elysia server",
          "[ ] Install dependencies",
        ],
        selectedOption: "[x] Include Elysia server",
        notSelectedOptions: ["[ ] Install dependencies"],
      },
      actions: [
        {
          keys: " Edited",
          screenAfter: {
            visible: ["Edited", "[x] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[x] Include Elysia server",
            notSelectedOptions: ["[ ] Install dependencies"],
          },
        },
        {
          keys: "\t\u001b[B",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Install dependencies",
            notSelectedOptions: ["[x] Include Elysia server"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[x] Install dependencies"],
            selectedOption: "[x] Install dependencies",
            notSelectedOptions: ["[x] Include Elysia server"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Install dependencies",
            notSelectedOptions: ["[x] Include Elysia server"],
          },
        },
        {
          keys: "\u001b[A",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[x] Include Elysia server",
            notSelectedOptions: ["[ ] Install dependencies"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Include Elysia server",
            notSelectedOptions: ["[ ] Install dependencies"],
          },
        },
        {
          keys: "\u001b[B",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Install dependencies",
            notSelectedOptions: ["[ ] Include Elysia server"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[x] Install dependencies"],
            selectedOption: "[x] Install dependencies",
            notSelectedOptions: ["[ ] Include Elysia server"],
          },
        },
        {
          keys: "\u001b[A",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[x] Install dependencies"],
            selectedOption: "[ ] Include Elysia server",
            notSelectedOptions: ["[x] Install dependencies"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[x] Install dependencies"],
            selectedOption: "[x] Include Elysia server",
            notSelectedOptions: ["[x] Install dependencies"],
          },
        },
        {
          keys: "\u001b[B",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[x] Install dependencies"],
            selectedOption: "[x] Install dependencies",
            notSelectedOptions: ["[x] Include Elysia server"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[x] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Install dependencies",
            notSelectedOptions: ["[x] Include Elysia server"],
          },
        },
        { keys: "\u001b[Z" },
        { keys: "\r" },
      ],
    });

    preserveWorkspaceAfterUnconfirmedCommand = false;

    expect(interactiveOutput).toContain("Created interactive-frontend-edited");

    expect(interactiveOutput).toContain(
      "Created interactive-frontend-edited at " + resolve(interactiveApplication) + ".",
    );

    expect(interactiveOutput).toContain("Dependencies were not installed.");

    const interactiveManifest = JSON.parse(
      await readFile(join(interactiveApplication, "package.json"), "utf8"),
    ) as { name: string; dependencies: Record<string, string> };

    expect(interactiveManifest.name).toBe("interactive-frontend-edited");

    expect(interactiveManifest.dependencies["@hesperia/hosting"]).toBe("1.0.0-alpha.3");

    expect(interactiveManifest.dependencies["@elysia/eden"]).toBe("2.0.0-rc.1");

    expect(interactiveManifest.dependencies.elysia).toBe("2.0.0-rc.1");

    const interactiveSourceFiles = await readdir(join(interactiveApplication, "src"));

    expect(interactiveSourceFiles).toContain("server.ts");

    expect(interactiveSourceFiles).toContain("server-internals.ts");

    expect(interactiveSourceFiles).toContain("server-entry.ts");

    passed = true;
  } finally {
    if (
      !preserveWorkspaceAfterUnconfirmedCommand &&
      (passed || process.env.HESPERIA_PACKAGE_TEST_KEEP_TEMP_ON_FAILURE !== "1")
    ) {
      await rm(workspace, { recursive: true, force: true });
    } else {
      console.error("Retained failed creator fixture at " + workspace);
    }
  }
}, 240_000);

async function checkInstalledCreatorMetadata(
  workspace: string,
  driver: string,
  options: CapturedCommandOptions,
): Promise<void> {
  const command = (...args: string[]) => run(driver, options, "x", "create-hesperia", ...args);
  const help = await command("--help");

  expect(help.exitCode).toBe(0);
  expect(help.stdout).toContain("Usage: bun create hesperia <destination>");
  expect(help.stdout).toContain("--host <elysia|none>");
  expect(help.stdout).toContain("--no-install");
  expect(help.stdout).toContain("--development-runtime <bun|deployment>");
  expect(help.stdout).toContain("--version");

  const shortHelp = await command("-h");

  expect(shortHelp.exitCode).toBe(0);
  expect(shortHelp.stdout).toBe(help.stdout);

  const installed = JSON.parse(
    await readFile(join(driver, "node_modules/create-hesperia/package.json"), "utf8"),
  ) as { version: string };
  const source = JSON.parse(
    await readFile(join(packageRoot, "packages/create-hesperia/package.json"), "utf8"),
  ) as { version: string };
  const version = await command("--version");

  expect(installed.version).toBe(source.version);
  expect(version.exitCode).toBe(0);
  expect(version.stdout.trim()).toBe(installed.version);

  const mixed = await command("unexpected", "--version");

  expect(mixed.exitCode).toBe(1);
  expect(mixed.stdout).toBe("");
  expect(mixed.stderr).toContain("Unknown option: --version");
  expect(await readdir(workspace)).not.toContain("unexpected");
  expect(await readdir(driver)).not.toContain("unexpected");

  const invalid = await command("--json", "--host", "unknown");

  expect(invalid.exitCode).toBe(1);
  expect(readCreatorJson(invalid.stdout)).toStrictEqual({
    schemaVersion: 1,
    status: "failed",
    message:
      'Unknown host integration "unknown". Choose "elysia" or "none".\n' +
      "Usage: bun create hesperia <destination> [--no-install] [--host <elysia|none>] " +
      "[--development-runtime <bun|deployment>] [--interactive | --no-interactive] [--json]",
    retirement: "not-started",
  });
  expect(invalid.stderr).toContain('Unknown host integration "unknown"');
}

test("packed creator defaults to Elysia and builds a selectable no-host application", async () => {
  const chromeExecutablePath = process.env.HESPERIA_CHROME_EXECUTABLE_PATH;

  if (
    chromeExecutablePath !== undefined &&
    (!chromeExecutablePath || !isAbsolute(chromeExecutablePath))
  )
    throw new Error("HESPERIA_CHROME_EXECUTABLE_PATH must be a nonempty absolute path");

  const workspace = await mkdtemp(join(tmpdir(), "hesperia-create-installed-"));

  const application = join(workspace, "Generated Frontend");

  const targetlessApplication = join(workspace, "Targetless Frontend");

  const jsonApplication = join(workspace, "JSON Frontend");

  const noHostApplication = join(workspace, "Frontend Without Host");

  let passed = false;

  let preserveWorkspaceAfterUnconfirmedCommand = false;

  let server: IntegratedServer | undefined;

  let generatedEntry: GeneratedEntryServer | undefined;

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    const { driver, tarballs, aeoliaVersion, aeoliaSource, overrides, privateFixture } =
      await prepareInstalledCreatorFixture(workspace);

    await run(driver, "x", "create-hesperia", application, "--no-install");

    preserveWorkspaceAfterUnconfirmedCommand = true;

    const options: CapturedCommandOptions = {
      timeoutMs: 30_000,
      onUnconfirmedRetirement: () => {
        preserveWorkspaceAfterUnconfirmedCommand = true;
      },
    };

    await checkInstalledCreatorMetadata(workspace, driver, options);

    const jsonCommand = await run(
      driver,
      options,
      "x",
      "create-hesperia",
      jsonApplication,
      "--no-install",
      "--json",
      "--development-runtime",
      "bun",
    );

    if (jsonCommand.exitCode !== 0) {
      throw new Error(
        `Installed Creator JSON command exited with ${jsonCommand.exitCode}\n` +
          `stdout:\n${jsonCommand.stdout}\nstderr:\n${jsonCommand.stderr}`,
      );
    }

    let parsedJsonResult: unknown;

    try {
      parsedJsonResult = JSON.parse(jsonCommand.stdout);
    } catch (error) {
      throw new Error(
        `Installed Creator stdout was not one JSON result object.\n` +
          `stdout:\n${jsonCommand.stdout}\nstderr:\n${jsonCommand.stderr}`,
        { cause: error },
      );
    }

    if (
      typeof parsedJsonResult !== "object" ||
      parsedJsonResult === null ||
      Array.isArray(parsedJsonResult)
    ) {
      throw new Error("Installed Creator JSON stdout was not a result object.");
    }

    const jsonResult = parsedJsonResult as Record<string, unknown>;
    const requiredJsonKeys = [
      "installation",
      "packageName",
      "projectRoot",
      "retirement",
      "schemaVersion",
      "status",
    ];
    const hasCleanupReport = Object.prototype.hasOwnProperty.call(jsonResult, "cleanup");

    expect(hasCleanupReport).toBe(true);

    expect(Object.keys(jsonResult).sort()).toStrictEqual(
      [...requiredJsonKeys, ...(hasCleanupReport ? ["cleanup"] : [])].sort(),
    );

    expect(jsonResult.schemaVersion).toBe(1);

    expect(jsonResult.status).toBe("created");

    expect(jsonResult.projectRoot).toBe(resolve(jsonApplication));

    expect(jsonResult.packageName).toBe("json-frontend");

    expect(jsonResult.installation).toBe("skipped");

    expect(jsonResult.retirement).toBe("complete");

    if (hasCleanupReport) {
      const cleanup = jsonResult.cleanup;

      if (typeof cleanup !== "object" || cleanup === null || Array.isArray(cleanup)) {
        throw new Error("Installed Creator JSON cleanup report was not an object.");
      }

      const cleanupReport = cleanup as Record<string, unknown>;

      expect(
        Object.keys(cleanupReport).every((key) =>
          ["reason", "retainedPaths", "status"].includes(key),
        ),
      ).toBe(true);

      expect(cleanupReport.status).toBe("not-needed");

      expect(cleanupReport.retainedPaths).toStrictEqual([]);

      if (cleanupReport.reason !== undefined) expect(typeof cleanupReport.reason).toBe("string");
    }

    preserveWorkspaceAfterUnconfirmedCommand = false;

    const jsonManifest = JSON.parse(
      await readFile(join(jsonApplication, "package.json"), "utf8"),
    ) as { name?: unknown; dependencies?: Record<string, unknown> };

    expect(jsonManifest.name).toBe("json-frontend");
    expect(jsonManifest.dependencies?.aeolia).toBe(aeoliaVersion);

    const jsonConfiguration = await readFile(join(jsonApplication, "hesperia.config.ts"), "utf8");

    expect(jsonConfiguration).toContain('developmentRuntime: "bun"');
    expect(jsonConfiguration).toContain(
      'target: { version: 1, runtime: "browser", profile: "static" }',
    );

    const jsonAppSource = await readFile(join(jsonApplication, "app.tsx"), "utf8");

    expect(jsonAppSource).toContain("<title>json-frontend</title>");

    const jsonRouteSource = await readFile(join(jsonApplication, "src/routes/+page.tsx"), "utf8");

    expect(jsonRouteSource).toContain("Welcome to Hesperia");

    expect(await readdir(jsonApplication)).not.toContain("node_modules");

    preserveWorkspaceAfterUnconfirmedCommand = true;

    const noHostOutput = await runInteractiveCreator(driver, noHostApplication, {
      args: ["--host", "none", "--no-install"],
      initialScreen: {
        visible: [
          "Development runtime: Bun (supported by these starters).",
          "Deployment runtime is unavailable for the current browser/static starters.",
          "[ ] Include Elysia server",
          "[ ] Install dependencies",
        ],
        selectedOption: "[ ] Include Elysia server",
        notSelectedOptions: ["[ ] Install dependencies"],
      },
      actions: [
        {
          keys: "\t\u001b[B",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Install dependencies",
            notSelectedOptions: ["[ ] Include Elysia server"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[x] Install dependencies"],
            selectedOption: "[x] Install dependencies",
            notSelectedOptions: ["[ ] Include Elysia server"],
          },
        },
        {
          keys: " ",
          screenAfter: {
            visible: ["[ ] Include Elysia server", "[ ] Install dependencies"],
            selectedOption: "[ ] Install dependencies",
            notSelectedOptions: ["[ ] Include Elysia server"],
          },
        },
        { keys: "\t" },
        { keys: "\r" },
      ],
    });

    preserveWorkspaceAfterUnconfirmedCommand = false;

    expect(noHostOutput).toContain("Created frontend-without-host");

    expect(noHostOutput).toContain("Dependencies were not installed.");

    const cancelledApplication = join(workspace, "Cancelled Frontend");

    preserveWorkspaceAfterUnconfirmedCommand = true;

    const cancellationOutput = await runInteractiveCreator(driver, cancelledApplication, {
      args: ["--no-install"],
      initialScreen: {
        visible: ["[x] Include Elysia server", "[ ] Install dependencies"],
        selectedOption: "[x] Include Elysia server",
        notSelectedOptions: ["[ ] Install dependencies"],
      },
      actions: [{ keys: "\u001b" }],
      expectedExitCode: 130,
    });

    preserveWorkspaceAfterUnconfirmedCommand = false;

    expect(cancellationOutput).toContain("Creation cancelled.");
    expect(cancellationOutput).not.toContain("Created ");
    expect(await readdir(workspace)).not.toContain("Cancelled Frontend");

    const noHostManifestPath = join(noHostApplication, "package.json");

    const noHostManifest = JSON.parse(await readFile(noHostManifestPath, "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      overrides?: Record<string, string>;
    };

    expect(noHostManifest.dependencies).not.toHaveProperty("@hesperia/hosting");

    expect(noHostManifest.dependencies).not.toHaveProperty("@hesperia/elysia");

    expect(noHostManifest.dependencies).not.toHaveProperty("@elysia/eden");

    expect(noHostManifest.dependencies).not.toHaveProperty("elysia");

    const noHostSourceFiles = await readdir(join(noHostApplication, "src"));

    expect(noHostSourceFiles).not.toContain("server.ts");

    expect(noHostSourceFiles).not.toContain("server-internals.ts");

    expect(noHostSourceFiles).not.toContain("server-entry.ts");

    const appManifestPath = join(application, "package.json");

    const appManifest = JSON.parse(await readFile(appManifestPath, "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      overrides?: Record<string, string>;
    };

    const languageServerWorkspaceManifest = JSON.parse(
      await readFile(resolve(packageRoot, "packages/language-server/package.json"), "utf8"),
    ) as { version: string };

    expect(appManifest.devDependencies["@hesperia/language-server"]).toBe(
      languageServerWorkspaceManifest.version,
    );

    expect(appManifest.dependencies["@hesperia/hosting"]).toBe("1.0.0-alpha.3");

    expect(appManifest.dependencies["@hesperia/elysia"]).toBe("1.0.0-alpha.3");

    expect(appManifest.dependencies.elysia).toBe("2.0.0-rc.1");

    expect(appManifest.dependencies["@elysia/eden"]).toBe("2.0.0-rc.1");

    expect(appManifest.dependencies.aeolia).toBe(aeoliaVersion);
    expect(noHostManifest.dependencies.aeolia).toBe(aeoliaVersion);

    appManifest.dependencies.aeolia = aeoliaSource;

    appManifest.dependencies.hesperia = tarballs.hesperia;

    appManifest.devDependencies["@hesperia/tooling"] = tarballs.tooling;

    appManifest.devDependencies["@hesperia/language-server"] = tarballs.languageServer;

    appManifest.overrides = overrides;

    await writePackageManifest(appManifestPath, appManifest);

    noHostManifest.dependencies.aeolia = aeoliaSource;

    noHostManifest.dependencies.hesperia = tarballs.hesperia;

    noHostManifest.devDependencies["@hesperia/tooling"] = tarballs.tooling;

    noHostManifest.devDependencies["@hesperia/language-server"] = tarballs.languageServer;

    noHostManifest.overrides = overrides;

    await writePackageManifest(noHostManifestPath, noHostManifest);

    const awayRoute = join(application, "src/routes/away");

    await mkdir(awayRoute, { recursive: true });

    await copyFile(join(creatorFixtures, "away/+page.tsx"), join(awayRoute, "+page.tsx"));

    const notesRoute = join(application, "src/routes/notes");

    await mkdir(notesRoute, { recursive: true });

    await copyFile(join(creatorFixtures, "notes/+page.tsx"), join(notesRoute, "+page.tsx"));

    await cp(application, targetlessApplication, { recursive: true });

    await run(application, "install", "--ignore-scripts");

    const requireFromApplication = createRequire(appManifestPath);

    if (privateFixture)
      await assertPrivateFixturePayload(
        appManifestPath,
        appManifestPath,
        privateFixture,
        "@hesperia/elysia",
      );

    await run(
      application,
      resolve(requireFromApplication.resolve("oxfmt/package.json"), "../bin/oxfmt"),
      "src/routes/notes/+page.tsx",
    );

    expect(requireFromApplication.resolve("@hesperia/hosting")).toBe(
      resolve(application, "node_modules/@hesperia/hosting/dist/index.js"),
    );

    expect(requireFromApplication.resolve("@hesperia/elysia")).toBe(
      resolve(application, "node_modules/@hesperia/elysia/dist/index.js"),
    );

    expect(requireFromApplication.resolve("@hesperia/elysia/client")).toBe(
      resolve(application, "node_modules/@hesperia/elysia/dist/client.js"),
    );

    expect(requireFromApplication.resolve("@hesperia/language-server/bin")).toBe(
      resolve(application, "node_modules/@hesperia/language-server/dist/cli.js"),
    );

    const elysiaManifest = JSON.parse(
      await readFile(join(application, "node_modules/elysia/package.json"), "utf8"),
    ) as { version: string };

    const edenManifest = JSON.parse(
      await readFile(join(application, "node_modules/@elysia/eden/package.json"), "utf8"),
    ) as { version: string };

    expect(elysiaManifest.version).toBe("2.0.0-rc.1");

    expect(edenManifest.version).toBe("2.0.0-rc.1");

    const toolingManifest = JSON.parse(
      await readFile(join(application, "node_modules/@hesperia/tooling/package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };

    expect(toolingManifest.dependencies ?? {}).not.toHaveProperty("@hesperia/language-server");

    const languageServerManifest = JSON.parse(
      await readFile(
        join(application, "node_modules/@hesperia/language-server/package.json"),
        "utf8",
      ),
    ) as { bin: Record<string, string> };

    expect(languageServerManifest.bin).toStrictEqual({
      "hesperia-language-server": "./dist/cli.js",
    });

    expect(await run(application, "run", "check")).toContain("Hesperia checking passed");

    const configurationPath = join(targetlessApplication, "hesperia.config.ts");
    const configuration = await readFile(configurationPath, "utf8");
    const configuredTarget = '  target: { version: 1, runtime: "browser", profile: "static" },';
    const targetless = configuration.replace(configuredTarget, "");

    expect(targetless).not.toBe(configuration);
    expect(targetless).not.toContain(configuredTarget);

    await writeFile(configurationPath, targetless);

    await symlink(
      join(application, "node_modules"),
      join(targetlessApplication, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const targetlessBuildDirectory = join(targetlessApplication, ".hesperia", "build");

    await expect(stat(targetlessBuildDirectory)).rejects.toMatchObject({ code: "ENOENT" });

    const refused = await run(
      targetlessApplication,
      {
        timeoutMs: 30_000,
        onUnconfirmedRetirement: () => {
          preserveWorkspaceAfterUnconfirmedCommand = true;
        },
      },
      "run",
      "build",
    );
    const migration = refused.stdout + refused.stderr;

    expect(refused.exitCode).toBe(1);
    expect(migration).toContain(
      "missing-production-target: Production builds require an explicit target",
    );
    expect(migration).toContain("hesperia.config.ts or hesperia.config.json");
    expect(migration).toContain('{ version: 1, runtime: "browser", profile: "static" }');
    await expect(stat(targetlessBuildDirectory)).rejects.toMatchObject({ code: "ENOENT" });

    const buildRecordPath = join(application, ".hesperia/build/hesperia-build.json");

    await expect(stat(buildRecordPath)).rejects.toMatchObject({ code: "ENOENT" });

    expect(await run(application, "run", "build")).toContain("Built browser application");

    await run(noHostApplication, "install", "--ignore-scripts");

    const requireFromNoHostApplication = createRequire(noHostManifestPath);

    if (privateFixture)
      await assertPrivateFixturePayload(noHostManifestPath, noHostManifestPath, privateFixture);

    expect(() => requireFromNoHostApplication.resolve("@hesperia/elysia")).toThrow();

    expect(() => requireFromNoHostApplication.resolve("elysia")).toThrow();

    expect(() => requireFromNoHostApplication.resolve("@elysia/eden")).toThrow();

    expect(await run(noHostApplication, "run", "check")).toContain("Hesperia checking passed");

    expect(await run(noHostApplication, "run", "build")).toContain("Built browser application");

    const originalRecord = await readFile(buildRecordPath, "utf8");

    type TargetedBrowserRecord = {
      version: number;
      assetDirectory: string;
      control: {
        productionTarget: { descriptorIdentity: string; declaration: unknown };
        hosting: {
          mode: string;
          standaloneMountURL: string;
          startupAsset: string;
          assets: { path: string; sha256: string; contentType: string }[];
        };
      };
      deployment: { mountPathname: string };
    };
    const buildRecord = JSON.parse(originalRecord) as TargetedBrowserRecord;

    expect(buildRecord.version).toBe(4);
    expect(buildRecord.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/browser-static/1",
    );
    expect(buildRecord.control.productionTarget.declaration).toStrictEqual({
      version: 1,
      runtime: "browser",
      profile: "static",
    });
    expect(buildRecord.control.hosting.standaloneMountURL).toBe("/");
    expect(buildRecord.deployment.mountPathname).toBe("/");

    const rejectEditedRecord = async (
      edit: (record: TargetedBrowserRecord) => void,
      expectedFailure: string | RegExp,
    ): Promise<void> => {
      const record = JSON.parse(originalRecord) as TargetedBrowserRecord;

      edit(record);

      await writeFile(buildRecordPath, JSON.stringify(record, null, 2) + "\n");

      try {
        const result = await runExpectingFailure(application, process.env, "run", "start");

        expect(result.exitCode).not.toBe(0);

        if (typeof expectedFailure === "string") expect(result.output).toContain(expectedFailure);
        else expect(result.output).toMatch(expectedFailure);
      } finally {
        await writeFile(buildRecordPath, originalRecord);
      }
    };

    await rejectEditedRecord((record) => {
      record.control.hosting.mode = "development";
    }, "targeted hosting must use production mode");

    await rejectEditedRecord((record) => {
      record.control.hosting.assets[0]!.path = "/assets/../package.json";
    }, "asset path is not a safe canonical path");

    const startupAssetPath = buildRecord.control.hosting.startupAsset;

    if (!startupAssetPath.startsWith("/assets/"))
      throw new Error("Production build has no canonical startup asset");

    const startupFile = join(
      application,
      ".hesperia",
      "build",
      ...buildRecord.assetDirectory.split("/"),
      ...startupAssetPath.slice("/assets/".length).split("/"),
    );

    const startupBytes = await readFile(startupFile);

    await writeFile(startupFile, Buffer.concat([startupBytes, Buffer.from([0])]));

    try {
      const result = await runExpectingFailure(application, process.env, "run", "start");

      expect(result.exitCode).not.toBe(0);

      expect(result.output).toContain("asset digest mismatch");
    } finally {
      await writeFile(startupFile, startupBytes);
    }

    browser = await chromium.launch(browserLaunchOptions("chromium"));

    const page = await browser.newPage();

    const pageErrors: string[] = [];

    page.on("pageerror", (error) => pageErrors.push(error.message));

    server = await startIntegratedServer(application);

    const initialNotes = await fetch(new URL("/api/notes", server.url), {
      headers: { accept: "application/json" },
    });

    expect(initialNotes.status).toBe(200);

    expect(await initialNotes.json()).toStrictEqual([]);

    const createdNote = await fetch(new URL("/api/notes", server.url), {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ text: "created through the installed Elysia route" }),
    });

    expect(createdNote.status).toBe(200);

    expect(await createdNote.json()).toMatchObject({
      id: 1,
      text: "created through the installed Elysia route",
    });

    const notesAfterMutation = await fetch(new URL("/api/notes", server.url), {
      headers: { accept: "application/json" },
    });

    expect(await notesAfterMutation.json()).toStrictEqual([
      { id: 1, text: "created through the installed Elysia route" },
    ]);

    const rootAsset = await fetch(new URL("/_hesperia/startup.js", server.url));

    expect(rootAsset.status).toBe(200);

    expect(rootAsset.headers.get("content-type")).toContain("text/javascript");

    const servedStartupAsset = await fetch(
      new URL(`/_hesperia/assets/${startupAssetPath.slice("/assets/".length)}`, server.url),
    );

    expect(servedStartupAsset.status).toBe(200);

    expect(servedStartupAsset.headers.get("content-type")).toContain("javascript");

    expect(Buffer.from(await servedStartupAsset.arrayBuffer()).equals(startupBytes)).toBe(true);

    const missingManagedAsset = await fetch(new URL("/_hesperia/assets/missing.js", server.url), {
      headers: { accept: "application/javascript" },
    });

    expect(missingManagedAsset.status).toBe(404);

    expect(await missingManagedAsset.text()).toBe("");

    const headDocument = await fetch(new URL("/away", server.url), {
      method: "HEAD",
      headers: { accept: "text/html" },
    });

    expect(headDocument.status).toBe(200);

    expect(await headDocument.text()).toBe("");

    await page.goto(new URL("/away", server.url).href);

    await page.getByRole("heading", { name: "Test route", exact: true }).waitFor();

    expect(await page.locator("header a").getAttribute("href")).toBe("/");

    const rootURL = new URL("/", server.url).href;

    await page.locator("header a").click();

    await page.waitForURL(rootURL);

    await page.getByRole("heading", { name: "Welcome to Hesperia", exact: true }).waitFor();

    expect(page.url()).toBe(rootURL);

    expect(
      await page.locator("html").evaluate((node) => getComputedStyle(node).backgroundColor),
    ).toBe("rgb(16, 24, 39)");

    expect(await page.getByRole("button").textContent()).toContain("Count: 0");

    await page.getByRole("button").click();

    await page.waitForFunction(() =>
      document.querySelector("button")?.textContent?.includes("Count: 1"),
    );

    await page.goto(new URL("/notes", server.url).href);

    await page.waitForFunction(
      () =>
        document.querySelector("#notes")?.textContent ===
        "1:created through the installed Elysia route",
    );

    expect(await page.locator("#notes").textContent()).toContain(
      "created through the installed Elysia route",
    );

    await page.locator("#create-note").click();

    await page.waitForFunction(
      () =>
        document.querySelector("#created-note")?.textContent ===
        "2:created through installed browser adapter",
    );

    expect(await page.locator("#created-note").textContent()).toBe(
      "2:created through installed browser adapter",
    );

    await page.waitForFunction(
      () =>
        document.querySelector("#notes")?.textContent ===
        "1:created through the installed Elysia route|2:created through installed browser adapter",
    );

    await stopIntegratedServer(server);

    server = undefined;

    await copyFile(
      join(creatorFixtures, "hesperia.config.ts"),
      join(application, "hesperia.config.ts"),
    );

    expect(await run(application, "run", "check")).toContain("Hesperia checking passed");

    expect(await run(application, "run", "build")).toContain("Built browser application");

    const nestedRecord = JSON.parse(
      await readFile(buildRecordPath, "utf8"),
    ) as TargetedBrowserRecord;

    expect(nestedRecord.control.hosting.mode).toBe("production");

    expect(nestedRecord.control.hosting.standaloneMountURL).toBe("/dashboard");
    expect(nestedRecord.deployment.mountPathname).toBe("/dashboard");

    const nestedStartupAssetPath = nestedRecord.control.hosting.startupAsset;

    if (!nestedStartupAssetPath.startsWith("/assets/"))
      throw new Error("Nested production build has no canonical startup asset");

    const nestedStartupFile = join(
      application,
      ".hesperia",
      "build",
      ...nestedRecord.assetDirectory.split("/"),
      ...nestedStartupAssetPath.slice("/assets/".length).split("/"),
    );

    const nestedStartupBytes = await readFile(nestedStartupFile);

    server = await startIntegratedServer(application);

    const nestedWrapper = await fetch(new URL("/dashboard/_hesperia/startup.js", server.url));

    expect(nestedWrapper.status).toBe(200);

    const nestedStartupAsset = await fetch(
      new URL(
        `/dashboard/_hesperia/assets/${nestedStartupAssetPath.slice("/assets/".length)}`,
        server.url,
      ),
    );

    expect(nestedStartupAsset.status).toBe(200);

    expect(Buffer.from(await nestedStartupAsset.arrayBuffer()).equals(nestedStartupBytes)).toBe(
      true,
    );

    await page.goto(new URL("/dashboard/away", server.url).href);

    await page.getByRole("heading", { name: "Test route", exact: true }).waitFor();

    expect(await page.locator("header a").getAttribute("href")).toBe("/dashboard/");

    const nestedURL = new URL("/dashboard/", server.url).href;

    await page.locator("header a").click();

    await page.waitForURL(nestedURL);

    await page.getByRole("heading", { name: "Welcome to Hesperia", exact: true }).waitFor();

    expect(page.url()).toBe(nestedURL);

    expect(pageErrors).toStrictEqual([]);

    await stopIntegratedServer(server);

    server = undefined;

    generatedEntry = await startGeneratedEntry(application, driver);

    generatedEntry.send({ kind: "shutdown" });

    const shutdownStarted = await generatedEntry.waitForMessage("shutdown-started");

    expect(shutdownStarted.samePromise).toBe(true);

    const listenerStopped = await generatedEntry.waitForMessage("listener-stopped");

    expect(listenerStopped.serverCleared).toBe(true);

    generatedEntry.send({ kind: "probe-shutdown" });

    const shutdownProbe = await generatedEntry.waitForMessage("shutdown-probe");

    expect(shutdownProbe.settled).toBe(false);

    generatedEntry.send({ kind: "cancel-body" });

    const bodyCancelled = await generatedEntry.waitForMessage("body-cancelled");

    expect(bodyCancelled.shutdownWasSettled).toBe(false);

    const shutdownResult = await generatedEntry.waitForMessage("shutdown-result");

    expect(shutdownResult.status).toBe("fulfilled");

    generatedEntry.send({ kind: "disconnect" });

    const generatedEntryExit = await waitForGeneratedEntryExit(generatedEntry);

    if (generatedEntryExit !== 0) {
      const [stdout, stderr] = await Promise.all([
        generatedEntry.stdoutTask,
        generatedEntry.stderrTask,
      ]);

      throw new Error(
        `Generated Elysia entry exited with ${generatedEntryExit} after shutdown\n${stdout}\n${stderr}`,
      );
    }

    await waitForListenerClose(generatedEntry.url);

    generatedEntry = undefined;

    server = await startIntegratedServer(noHostApplication, "preview", "--port", "0");

    const noHostDocument = await fetch(server.url, {
      headers: { accept: "text/html" },
    });

    expect(noHostDocument.status).toBe(200);

    expect(noHostDocument.headers.get("content-type")).toContain("text/html");

    expect((await noHostDocument.text()).toLowerCase()).toContain("<html");

    const noHostStartup = await fetch(new URL("/_hesperia/startup.js", server.url));

    expect(noHostStartup.status).toBe(200);

    expect(noHostStartup.headers.get("content-type")).toContain("javascript");

    const noHostPage = await browser.newPage();

    const noHostPageErrors: string[] = [];

    noHostPage.on("pageerror", (error) => noHostPageErrors.push(error.message));

    await noHostPage.goto(server.url.href);

    await noHostPage.getByRole("heading", { name: "Welcome to Hesperia", exact: true }).waitFor();

    const noHostCounter = noHostPage.getByRole("button");

    expect(await noHostCounter.textContent()).toContain("Count: 0");

    await noHostCounter.click();

    await noHostPage.waitForFunction(() =>
      document.querySelector("button")?.textContent?.includes("Count: 1"),
    );

    expect(noHostPageErrors).toStrictEqual([]);

    await stopIntegratedServer(server);

    server = undefined;

    passed = true;
  } finally {
    if (server) await stopIntegratedServer(server);

    if (generatedEntry) await containGeneratedEntryFailure(generatedEntry);

    await browser?.close();

    if (
      !preserveWorkspaceAfterUnconfirmedCommand &&
      (passed || process.env.HESPERIA_PACKAGE_TEST_KEEP_TEMP_ON_FAILURE !== "1")
    ) {
      await rm(workspace, { recursive: true, force: true });
    } else {
      console.error(`Retained failed creator fixture at ${workspace}`);
    }
  }
}, 240_000);
