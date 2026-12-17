import type { ServerErrorProjector } from "./server-error-contract.ts";

export const projectServerError: ServerErrorProjector = (_cause) => ({
  status: 500,
  message: "Internal Server Error",
});
