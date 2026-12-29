/** Whether the process should show the top-level command help. */
export function isHelpRequest(arguments_: readonly string[]): boolean {
  const name = arguments_[0];

  return !name || name === "--help" || name === "help";
}

export const usage =
  "hesperia init\nhesperia check [--fix]\nhesperia build\nhesperia dev [--port <number>]\nhesperia preview [--port <number>]";

/** Enforce Hesperia's existing strict command grammar before Citty dispatches. */
export function validateCommandArguments(arguments_: readonly string[]): void {
  const [name, ...args] = arguments_;

  if (!name || name === "--help" || name === "help") return;

  switch (name) {
    case "init":
    case "build":
      if (args.length) throw new Error(`Usage: hesperia ${name}`);

      return;
    case "check": {
      const fix = args.length === 1 && args[0] === "--fix";

      if (args.length && !fix) throw new Error("Usage: hesperia check [--fix]");

      return;
    }
    case "dev":
    case "preview": {
      if (args.length === 0) return;

      if (args.length !== 2 || args[0] !== "--port" || !/^\d+$/u.test(args[1]!))
        throw new Error(`Usage: hesperia ${name} [--port <number>]`);

      const port = Number(args[1]);

      if (port > 65535) throw new Error("Port must be between 0 and 65535");

      return;
    }
    default:
      throw new Error(`Unknown Hesperia command: ${name}`);
  }
}
