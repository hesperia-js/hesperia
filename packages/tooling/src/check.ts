import { checkProjectTools } from "./oxc-check.ts";
import {
  checkProject,
  checkProjectCommand,
  ProjectError,
  readProject,
  readProjectLintEngine,
  type ProjectDiagnostic,
} from "./project.ts";
import type { ProjectLintEngine } from "./configuration.ts";

/** Check output reported in execution order, without terminal formatting. */
export type CheckReport =
  | { readonly kind: "diagnostics"; readonly items: readonly ProjectDiagnostic[] }
  | { readonly kind: "tool"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

/**
 * Run the Compiler, selected linter, and formatter.
 * Fixes run before compiler checking so the compiler sees the corrected sources.
 */
export async function checkApplication(
  root: string,
  options: { readonly fix: boolean; readonly report: (report: CheckReport) => void },
): Promise<{ readonly failed: boolean }> {
  let failed = false;
  let engine: ProjectLintEngine | undefined;
  const { fix, report } = options;

  const reportFailure = (error: unknown): void => {
    report({ kind: "error", message: error instanceof Error ? error.message : String(error) });

    if (error instanceof ProjectError) report({ kind: "diagnostics", items: error.diagnostics });

    failed = true;
  };

  const checkTools = async (): Promise<void> => {
    try {
      const result = await checkProjectTools(root, await readProject(root), { fix, engine });

      if (result.eslint)
        report({
          kind: "tool",
          message: `ESLint ${result.eslint.version} (Node.js ${result.eslint.nodeVersion})`,
        });

      if (result.oxlint) report({ kind: "tool", message: `Oxlint ${result.oxlint}` });

      if (result.oxfmt) report({ kind: "tool", message: `Oxfmt ${result.oxfmt}` });

      report({ kind: "diagnostics", items: result.diagnostics });

      failed ||= result.failed;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);

      reportFailure(`Project tooling check failed: ${detail}`);
    }
  };

  if (fix) {
    try {
      engine = await readProjectLintEngine(root);
    } catch (error) {
      reportFailure(error);
    }

    await checkTools();
  }

  try {
    let diagnostics: readonly ProjectDiagnostic[];

    if (fix) {
      diagnostics = await checkProject(root);
    } else {
      const result = await checkProjectCommand(root);

      engine = result.engine;
      diagnostics = result.diagnostics;

      if (result.error !== undefined) reportFailure(result.error);
    }

    report({ kind: "diagnostics", items: diagnostics });

    failed ||= diagnostics.some((item) => item.severity === "error");
  } catch (error) {
    reportFailure(error);
  }

  if (!fix) await checkTools();

  return { failed };
}
