// Playwright runs this hook after the page tests and before stopping its web server.
export default async function finishBrowserCssCoverage(): Promise<void> {
  const runId = process.env.HESPERIA_BROWSER_COVERAGE_RUN_ID;
  const population = process.env.HESPERIA_BROWSER_COVERAGE_POPULATION;
  const port = Number(process.env.HESPERIA_BROWSER_PORT);

  if (!runId || !population || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Missing browser CSS coverage completion identity");

  const response = await fetch(`http://127.0.0.1:${port}/__coverage/browser-css-complete`, {
    method: "POST",
    redirect: "error",
    headers: {
      "x-hesperia-coverage-run": runId,
      "x-hesperia-coverage-population": population,
    },
  });
  const body = await response.text();

  if (response.status !== 204 || body !== "")
    throw new Error(`Browser CSS coverage completion failed (${response.status}): ${body}`);
}
