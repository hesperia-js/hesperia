import { failGoldenSetup, startGoldenServer, stopGoldenServer } from "./owner.mjs";

export default async function globalSetup() {
  try {
    await startGoldenServer();
  } catch (cause) {
    await failGoldenSetup(cause);
  }

  return async function globalSetupTeardown() {
    await stopGoldenServer();
  };
}
