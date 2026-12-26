/**
 * @param {import("playwright").BrowserType[]} engines
 * @param {(engine: import("playwright").BrowserType) => Promise<string>} verify
 */
export async function verifyBrowsers(engines, verify) {
  const results = await Promise.allSettled(engines.map((engine) => verify(engine)));

  for (const result of results) {
    if (result.status === "rejected") throw result.reason;

    console.log(result.value);
  }
}
