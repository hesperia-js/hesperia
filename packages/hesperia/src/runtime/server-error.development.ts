import type { ServerErrorProjector } from "./server-error-contract.ts";

export const projectServerError: ServerErrorProjector = (cause) => {
  const projection = { status: 500, message: "Internal Server Error" } as const;

  if ((typeof cause === "object" && cause !== null) || typeof cause === "function") {
    try {
      const stack = (cause as { readonly stack?: unknown }).stack;

      if (typeof stack === "string") return { ...projection, stack };
    } catch {
      return projection;
    }
  }

  return projection;
};
