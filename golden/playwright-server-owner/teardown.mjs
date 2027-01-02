import { stopGoldenServer } from "./owner.mjs";

export default async function globalTeardown() {
  await stopGoldenServer();
}
