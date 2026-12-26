import { afterAll } from "bun:test";
import type { Browser, BrowserType } from "playwright";

export function routingContexts(engine: BrowserType) {
  let launch: Promise<Browser> | undefined;

  function reset() {
    launch = undefined;
  }

  afterAll(async () => {
    const browser = await launch;
    await browser?.close();
  });

  return async () => {
    launch ??= engine.launch().then(
      (browser) => {
        browser.once("disconnected", reset);
        return browser;
      },
      (error: unknown) => {
        reset();
        throw error;
      },
    );

    const browser = await launch;
    const context = await browser.newContext();

    try {
      return { context, page: await context.newPage(), browserVersion: browser.version() };
    } catch (error) {
      await context.close();
      throw error;
    }
  };
}
