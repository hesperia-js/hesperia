import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export const productionProtocolTestPath = "tests/tooling/project-worker.test.ts";

export const productionProtocolModes = [
  "abort",
  "truncate",
  "abort-corrupt",
  "project-error",
  "invalid-diagnostic",
  "extra-frame",
  "binary-outside-assets",
  "raw-sender",
] as const;

export type ProductionProtocolMode = (typeof productionProtocolModes)[number];

export const productionProtocolEarlyExitConfig = "process.exit(23);\nexport default {};\n";

export interface ProductionProtocolReceipt {
  readonly mode: ProductionProtocolMode;
  readonly parentPid: number;
  readonly childPid: number;
  exitCode?: number;
  terminationObserved: boolean;
}

interface Control {
  readonly kind: ProductionProtocolMode | "early-exit";
  readonly directory: string;
  readonly source: string;
}

interface LaunchControl extends Control {
  readonly argv: readonly string[];
}

const launches = new WeakMap<readonly string[], LaunchControl>();

/** Enroll one exact spawn from the authored production-protocol test. */
export function registerProductionProtocolControl(argv: readonly string[], control: Control): void {
  if (launches.has(argv)) throw new Error("Production protocol test launch was already enrolled");

  launches.set(argv, { ...control, argv: [...argv] });
}

interface LaunchOptions {
  readonly cwd?: unknown;
  readonly stdin?: unknown;
  readonly stdout?: unknown;
  readonly stderr?: unknown;
  readonly ipc?: unknown;
  readonly onDisconnect?: unknown;
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

export function consumeProductionProtocolControl(
  argv: readonly string[],
  options: LaunchOptions | undefined,
  workerPath: string,
): Control["kind"] | "invalid" | undefined {
  const control = launches.get(argv);

  if (!control) return undefined;

  launches.delete(argv);

  const entry = argv.at(-1);
  const earlyExit = control.kind === "early-exit";
  const fixture = earlyExit ? "hesperia.config.ts" : "worker.mjs";
  const filename = join(control.directory, fixture);

  if (
    (!earlyExit && !productionProtocolModes.includes(control.kind)) ||
    !entry ||
    !isAbsolute(entry) ||
    !isAbsolute(control.directory) ||
    argv[0] !== process.execPath ||
    argv.at(-2) !== "--conditions=production" ||
    argv.length !== control.argv.length ||
    argv.some((argument, index) => argument !== control.argv[index]) ||
    typeof options?.cwd !== "string" ||
    !isAbsolute(options.cwd) ||
    canonicalPath(options.cwd) !== canonicalPath(control.directory) ||
    options.stdin !== "pipe" ||
    options.stdout !== "pipe" ||
    options.stderr !== "pipe" ||
    typeof options.ipc !== "function" ||
    typeof options.onDisconnect !== "function" ||
    (earlyExit
      ? canonicalPath(entry) !== canonicalPath(workerPath) ||
        control.source !== productionProtocolEarlyExitConfig
      : canonicalPath(entry) !== canonicalPath(filename))
  ) {
    return "invalid";
  }

  try {
    if (
      lstatSync(filename).isFile() &&
      canonicalPath(realpathSync(filename)) ===
        canonicalPath(join(realpathSync(control.directory), fixture)) &&
      readFileSync(filename, "utf8") === control.source
    ) {
      return control.kind;
    }
  } catch {}

  return "invalid";
}
