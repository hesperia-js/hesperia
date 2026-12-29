import { createGraph, createQuery, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";

const releaseEvent = "hesperia-template-first-commit-release";

const templateReady = createQuery({
  name: "browser.native-template.ready",
  key: (mode: "ordinary" | "first-commit") => mode,

  fetch: async (mode, { abortSignal }) => {
    abortSignal.throwIfAborted();

    if (mode === "ordinary") return true;

    await new Promise<void>((resolve, reject) => {
      function removeListeners(): void {
        window.removeEventListener(releaseEvent, release);
        abortSignal.removeEventListener("abort", abort);
      }

      function release(): void {
        removeListeners();
        resolve();
      }

      function abort(): void {
        removeListeners();
        reject(abortSignal.reason);
      }

      window.addEventListener(releaseEvent, release, { once: true });
      abortSignal.addEventListener("abort", abort, { once: true });
    });

    return true;
  },
});

const contract = defineContract({
  namespace: "browser.native-template",
  operations: { templateReady },
});
const graph = createGraph({ contract });

export const nativeTemplateApi = withAeolia(graph, contract);
export async function retireNativeTemplateGraph(): Promise<void> {
  // Component cleanup runs under the synchronous write fence.
  await Promise.resolve();

  return graph.retire();
}
