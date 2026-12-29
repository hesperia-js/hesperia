/** Execution path admitted for one Creator invocation. */
export type CreatorCliMode = "interactive" | "terminal-free";

/** Host choices accepted by the Creator command grammar. */
export type CreatorCliHostIntegration = "elysia" | "none";

/** Development runtime choices accepted for the generated application. */
export type CreatorCliDevelopmentRuntime = "bun" | "deployment";

/** Usage text shared by the neutral entry and argument errors. */
export const creatorCliUsage =
  "Usage: bun create hesperia <destination> [--no-install] " +
  "[--host <elysia|none>] [--development-runtime <bun|deployment>] " +
  "[--interactive | --no-interactive] [--json]";

const unavailableDevelopmentRuntimeMessage =
  'The deployment runtime is unavailable for this starter. Choose "bun".';

/** Complete help output that can be printed before loading the command implementation. */
export const creatorCliHelp = [
  creatorCliUsage,
  "",
  "Options:",
  "  --no-install          Skip dependency installation after creating the application",
  "  --host <elysia|none>  Host integration: elysia or none",
  "  --development-runtime <bun|deployment>  Runtime for the generated application",
  "  --interactive         Open the interactive creator",
  "  --no-interactive      Require a complete request and use terminal-free output",
  "  --json                Write one final result object to stdout",
  "  -h, --help            Show available options",
  "  --version             Show the package version",
].join("\n");

/** Parsed and mode-resolved command input returned only after grammar admission. */
export interface CreatorCliExecutionArguments {
  readonly kind: "run";
  readonly rawArgs: readonly string[];
  readonly destination: string | undefined;
  readonly hostIntegration: CreatorCliHostIntegration | undefined;
  readonly developmentRuntime: CreatorCliDevelopmentRuntime;
  readonly install: boolean;
  readonly json: boolean;
  readonly interactivePreference: boolean | undefined;
  readonly mode: CreatorCliMode;
}

/** Neutral-entry context passed to the admitted implementation exactly once. */
export interface CreatorCliMainInput {
  readonly rawArgs: readonly string[];
  readonly destination: string | undefined;
  readonly hostIntegration: CreatorCliHostIntegration | undefined;
  readonly developmentRuntime: CreatorCliDevelopmentRuntime;
  readonly install: boolean;
  readonly json: boolean;
  readonly mode: CreatorCliMode;
  readonly interactivePreference: boolean | undefined;
  readonly signal: AbortSignal;
  readonly stdin: NodeJS.ReadStream;
  readonly stdout: NodeJS.WriteStream;
}

/** Stable final-result JSON shape. Unknown optional values are omitted. */
export interface CreatorCliJsonResult {
  readonly schemaVersion: 1;
  readonly status: "created" | "failed" | "cancelled";
  readonly projectRoot?: string;
  readonly packageName?: string;
  readonly installation?: "installed" | "skipped";
  readonly message?: string;
  readonly cleanup?: {
    readonly status: "not-needed" | "complete" | "retained";
    readonly retainedPaths: readonly string[];
    readonly reason?: string;
  };
  readonly retirement: "not-started" | "complete" | "incomplete";
}

/** Metadata, rejected input, or a validated execution request. */
export type CreatorCliPreflight =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "invalid"; readonly message: string; readonly json: boolean }
  | CreatorCliExecutionArguments;

/**
 * Validate Creator command input before loading the command implementation.
 *
 * The mode decision keeps an omitted interaction preference distinct from an
 * explicit false value. JSON mode is always terminal-free.
 *
 * @param rawArgs Application arguments after the runtime executable and script.
 * @param hasInteractiveTerminal Whether the caller has usable terminal streams.
 * @returns Metadata, an input error, or one validated execution mode.
 */
export function preflightCreatorArguments(
  rawArgs: readonly string[],
  hasInteractiveTerminal: boolean,
): CreatorCliPreflight {
  const args = [...rawArgs];
  const jsonRequested = args.includes("--json");

  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return { kind: "help" };
  }

  if (args.length === 1 && args[0] === "--version") {
    return { kind: "version" };
  }

  let destination: string | undefined;
  let hostIntegration: CreatorCliHostIntegration | undefined;
  let developmentRuntime: CreatorCliDevelopmentRuntime = "bun";
  let install = true;
  let interactiveSeen = false;
  let noninteractiveSeen = false;

  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;

    if (argument === "--no-install") {
      install = false;
      continue;
    }

    if (argument === "--interactive") {
      interactiveSeen = true;
      continue;
    }

    if (argument === "--no-interactive") {
      noninteractiveSeen = true;
      continue;
    }

    if (argument === "--json") {
      continue;
    }

    if (argument === "--host") {
      const value = args[index + 1];

      if (value === undefined || value.startsWith("-")) {
        return {
          kind: "invalid",
          message: `Option --host requires a value: choose "elysia" or "none".\n${creatorCliUsage}`,
          json: jsonRequested,
        };
      }

      if (value !== "elysia" && value !== "none") {
        return {
          kind: "invalid",
          message: `Unknown host integration "${value}". Choose "elysia" or "none".\n${creatorCliUsage}`,
          json: jsonRequested,
        };
      }

      hostIntegration = value;
      index++;
      continue;
    }

    if (argument === "--development-runtime") {
      const value = args[index + 1];

      if (value === undefined || value.startsWith("-")) {
        return {
          kind: "invalid",
          message:
            'Option --development-runtime requires a value: choose "bun" or "deployment".\n' +
            creatorCliUsage,
          json: jsonRequested,
        };
      }

      if (value !== "bun" && value !== "deployment") {
        return {
          kind: "invalid",
          message: 'Unknown development runtime. Choose "bun" or "deployment".\n' + creatorCliUsage,
          json: jsonRequested,
        };
      }

      developmentRuntime = value;
      index++;
      continue;
    }

    if (argument.startsWith("-")) {
      return {
        kind: "invalid",
        message: `Unknown option: ${argument}\n${creatorCliUsage}`,
        json: jsonRequested,
      };
    }

    if (destination !== undefined) {
      return {
        kind: "invalid",
        message: `Expected one destination.\n${creatorCliUsage}`,
        json: jsonRequested,
      };
    }

    if (argument.length === 0) {
      return {
        kind: "invalid",
        message: `Destination cannot be empty.\n${creatorCliUsage}`,
        json: jsonRequested,
      };
    }

    destination = argument;
  }

  if (interactiveSeen && noninteractiveSeen) {
    return {
      kind: "invalid",
      message: "Options --interactive and --no-interactive cannot be combined.",
      json: jsonRequested,
    };
  }

  if (jsonRequested && interactiveSeen) {
    return {
      kind: "invalid",
      message: "Options --json and --interactive cannot be combined.",
      json: true,
    };
  }

  if (jsonRequested && destination === undefined) {
    return {
      kind: "invalid",
      message: `JSON mode requires a destination.\n${creatorCliUsage}`,
      json: true,
    };
  }

  const interactivePreference = interactiveSeen ? true : noninteractiveSeen ? false : undefined;

  if (interactivePreference === true && !hasInteractiveTerminal) {
    return {
      kind: "invalid",
      message: "Interactive mode requires usable stdin and stdout terminal streams.",
      json: jsonRequested,
    };
  }

  const mode: CreatorCliMode = jsonRequested
    ? "terminal-free"
    : interactivePreference === true
      ? "interactive"
      : interactivePreference === false ||
          (destination !== undefined && hostIntegration !== undefined)
        ? "terminal-free"
        : hasInteractiveTerminal
          ? "interactive"
          : "terminal-free";

  if (mode === "terminal-free" && destination === undefined) {
    return { kind: "invalid", message: creatorCliUsage, json: jsonRequested };
  }

  if (developmentRuntime === "deployment") {
    return {
      kind: "invalid",
      message: unavailableDevelopmentRuntimeMessage,
      json: jsonRequested,
    };
  }

  return Object.freeze({
    kind: "run",
    rawArgs: Object.freeze(args),
    destination,
    hostIntegration,
    developmentRuntime,
    install,
    json: jsonRequested,
    interactivePreference,
    mode,
  });
}
