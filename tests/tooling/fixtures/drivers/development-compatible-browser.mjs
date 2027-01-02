import { browserLaunchOptions } from "../../../support/browser-launch.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** @typedef {import("playwright").Browser} Browser */
/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").CDPSession} CDPSession */
/** @typedef {import("playwright").Request} Request */
/** @typedef {Record<string, unknown> & { protocolVersion: number, root: string, connection: string, sequence: number, kind: string }} ControlObservation */
/** @typedef {{ observation: ControlObservation, status: number, acknowledgement: unknown, requestBody: string, requestUrl: string }} ControlAckRow */
/** @typedef {{ observation: ControlObservation, requestBody: string, requestUrl: string }} ControlRequestRow */
/** @typedef {{ requestId: string, timestamp: number, eventName: string, eventId: string, data: string, message: Record<string, unknown> }} EventSourceMessageRow */
/** @typedef {{ browser: Browser, page: Page, name: string, errors: string[], control: ReturnType<typeof observeV6Control>, initialRoot: string, initialAssetAttemptId: string, initialPublication: unknown, initialTimeOrigin: number, suppressionObserver?: Awaited<ReturnType<typeof createChromiumSuppressionObserver>> }} BrowserEntry */

const [
  playwrightModuleUrl,
  applicationUrl,
  routePath,
  failedPageSource,
  recoveryPageSource,
  runtimePackageRoot,
  beforeCommitCandidatePageSource,
  beforeCommitSupersedingPageSource,
  afterCommitCandidatePageSource,
  afterCommitSupersedingPageSource,
  changedQueryPageSource,
  editedInitializerMark,
] = process.argv.slice(2);
const { chromium, firefox, webkit } = /** @type {typeof import("playwright")} */ (
  await import(playwrightModuleUrl)
);

assert.ok(editedInitializerMark, "The host fixture must supply the edited initializer mark");

/** @param {Page} page */
function countEditedInitializerMarks(page) {
  return page.evaluate(
    (name) => performance.getEntriesByName(name, "mark").length,
    editedInitializerMark,
  );
}

/** @type {BrowserEntry[]} */
const opened = [];
/** @type {Browser[]} */
const browsers = [];
/** @type {Array<() => void>} */
const releaseWaiters = [];
/** @type {Array<Awaited<ReturnType<typeof createChromiumSuppressionObserver>>>} */
const suppressionObservers = [];
let chromiumSuppressionProofCompleted = false;
let primaryFailure;
let hasPrimaryFailure = false;

/** @type {unknown[]} */
const cleanupFailures = [];

try {
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    browsers.push(browser);

    const page = await browser.newPage();
    const suppressionObserver =
      engine === chromium
        ? await createChromiumSuppressionObserver(page, runtimePackageRoot)
        : undefined;

    if (suppressionObserver) suppressionObservers.push(suppressionObserver);
    /** @type {string[]} */
    const errors = [];
    const control = observeV6Control(page);
    const managedEvents = page.waitForResponse((response) => {
      const url = new URL(response.url());

      return url.pathname.endsWith("/events") && url.searchParams.has("root");
    });
    const rootMounted = control.waitFor((row) => row.observation.kind === "root-mounted");
    const initialOwner = control.waitFor((row) => {
      const membership = row.observation.membership;

      return (
        row.observation.kind === "owner-register" &&
        row.observation.ownerKind === "owner" &&
        isRecord(membership) &&
        membership.kind === "initial"
      );
    });

    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(applicationUrl);

    const eventsResponse = await managedEvents;

    assert.equal(
      eventsResponse.status(),
      200,
      "The actual document opened its root-bound V6 EventSource",
    );

    const eventsUrl = new URL(eventsResponse.url());
    const eventsRoot = eventsUrl.searchParams.get("root");
    const mounted = await rootMounted;

    assertAcknowledged(mounted);
    assert.match(
      eventsRoot ?? "",
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    assert.equal(eventsRoot, mounted.observation.root);

    const registeredOwner = await initialOwner;
    const initialMembership = /** @type {Record<string, unknown>} */ (
      registeredOwner.observation.membership
    );
    const initialTimeOrigin = await page.evaluate(() => performance.timeOrigin);

    assertAcknowledged(registeredOwner);
    assert.equal(registeredOwner.observation.root, mounted.observation.root);
    assert.equal(initialMembership.assetAttemptId, mounted.observation.assetAttemptId);

    await page.waitForFunction(
      () =>
        document.querySelector("#count")?.textContent === "0" &&
        document.querySelector("#effect-log")?.textContent === "setup:1,",
    );

    await page.locator("#count").click();

    assert.equal(await page.locator("#count").textContent(), "1");

    await page.evaluate(() => {
      globalThis.compatibleReferences = {
        document,
        timeOrigin: performance.timeOrigin,
        html: document.documentElement,
        page: document.querySelector("#compatible-page"),
        count: document.querySelector("#count"),
        retained: document.querySelector("#retained"),
        effects: document.querySelector("#effect-log"),
      };
    });

    opened.push({
      browser,
      page,
      name: engine.name(),
      errors,
      control,
      initialRoot: mounted.observation.root,
      initialAssetAttemptId: mounted.observation.assetAttemptId,
      initialPublication: mounted.observation.installedPublication,
      initialTimeOrigin,
      suppressionObserver,
    });
  }

  const failedCandidates = await Promise.all(
    opened.map(async (entry) => {
      const importStarted = entry.control.waitFor(
        (row) =>
          row.observation.root === entry.initialRoot &&
          row.observation.kind === "import-started" &&
          row.observation.assetAttemptId !== entry.initialAssetAttemptId,
      );
      const rejectedImport = importStarted.then((started) =>
        entry.control.waitFor(
          (row) =>
            row.observation.root === entry.initialRoot &&
            row.observation.kind === "import-settled" &&
            row.observation.assetAttemptId === started.observation.assetAttemptId &&
            row.observation.importId === started.observation.importId &&
            row.observation.outcome === "rejected",
        ),
      );
      const failedOffer = entry.control.waitFor(
        (row) =>
          row.observation.root === entry.initialRoot &&
          row.observation.kind === "offer-result" &&
          row.observation.decision === "will-not-install" &&
          JSON.stringify(row.observation.base) === JSON.stringify(entry.initialPublication),
      );
      const reloadedRoot = entry.control.waitFor(
        (row) =>
          row.observation.kind === "root-mounted" && row.observation.root !== entry.initialRoot,
      );
      const reloadedOwner = entry.control.waitFor((row) => {
        const membership = row.observation.membership;

        return (
          row.observation.kind === "owner-register" &&
          row.observation.ownerKind === "owner" &&
          row.observation.root !== entry.initialRoot &&
          isRecord(membership) &&
          membership.kind === "initial"
        );
      });
      const resumeReload = deferred();
      /** @type {{ href?: string }} */
      const abortedImport = {};
      const application = new URL(applicationUrl);
      const applicationPath = application.pathname.replace(/\/+$/u, "") || "/";
      const isApplicationDocument = (url) =>
        url.origin === application.origin &&
        (url.pathname.replace(/\/+$/u, "") || "/") === applicationPath;
      const documentMatcher = isApplicationDocument;
      const documentHandler = async (route) => {
        await resumeReload.promise;
        await route.continue();
        await entry.page.unroute(documentMatcher, documentHandler);
      };
      const reloadRequest = entry.page.waitForRequest((request) => {
        const url = new URL(request.url());

        return request.isNavigationRequest() && isApplicationDocument(url);
      });
      const scriptMatcher = (url) => /\.(?:m?js)$/u.test(url.pathname);
      const scriptHandler = async (route) => {
        const started = await importStarted;
        const requestedUrl = new URL(route.request().url()).href;

        if (requestedUrl === new URL(String(started.observation.href)).href) {
          abortedImport.href = requestedUrl;
          await route.abort();
          await entry.page.unroute(scriptMatcher, scriptHandler);
        } else {
          await route.continue();
        }
      };

      releaseWaiters.push(() => resumeReload.resolve());
      await entry.page.route(documentMatcher, documentHandler);
      await entry.page.route(scriptMatcher, scriptHandler);

      return {
        entry,
        importStarted,
        rejectedImport,
        failedOffer,
        reloadedRoot,
        reloadedOwner,
        reloadRequest,
        abortedImport,
        resumeReload,
      };
    }),
  );

  const firstCandidateEntry = opened.find((entry) => entry.name === "chromium");

  assert.ok(firstCandidateEntry);
  const firstCandidateObserver = firstCandidateEntry.suppressionObserver;

  assert.ok(firstCandidateObserver);
  const firstCandidateEventCut = firstCandidateObserver.eventSourceRows.length;
  const firstCandidateEvent = firstCandidateObserver.waitForEventSourceMessage((row) => {
    const offered =
      row.message.type === "style-revision" && isRecord(row.message.hotUpdate)
        ? row.message.hotUpdate
        : row.message;

    return (
      firstCandidateObserver.eventSourceRows.indexOf(row) >= firstCandidateEventCut &&
      offered.root === firstCandidateEntry.initialRoot &&
      (offered.kind === "candidate" || offered.kind === "reload-only") &&
      JSON.stringify(offered.base) === JSON.stringify(firstCandidateEntry.initialPublication)
    );
  });

  await writeFile(routePath, failedPageSource);
  const firstCandidateEventRow = await firstCandidateEvent;
  const firstOffered =
    firstCandidateEventRow.message.type === "style-revision" &&
    isRecord(firstCandidateEventRow.message.hotUpdate)
      ? firstCandidateEventRow.message.hotUpdate
      : firstCandidateEventRow.message;

  assert.equal(
    firstOffered.kind,
    "candidate",
    "An actual reload-only fallback cannot qualify the managed Native or revoke path",
  );
  assert.equal(
    firstCandidateEventRow.message.type,
    "style-revision",
    "The actual managed candidate must arrive with its captured style plan in the supported envelope",
  );

  if (
    !isRecord(firstCandidateEventRow.message.plan) ||
    !isRecord(firstCandidateEventRow.message.hotUpdate)
  )
    throw new Error("The actual managed candidate lacks its style plan or nested V6 offer");

  assert.equal(firstCandidateEventRow.message.hotUpdate.root, firstCandidateEntry.initialRoot);

  const failedReceipts = await Promise.all(
    failedCandidates.map(async (candidate) => {
      const started = await candidate.importStarted;

      assertAcknowledged(started);
      assert.notEqual(started.observation.assetAttemptId, candidate.entry.initialAssetAttemptId);

      const [rejectedImport, failedOffer] = await Promise.all([
        candidate.rejectedImport,
        candidate.failedOffer,
      ]);

      assert.equal(typeof started.observation.href, "string");
      assert.equal(candidate.abortedImport.href, new URL(String(started.observation.href)).href);

      if (candidate.entry === firstCandidateEntry) {
        const browserLoaderSites = Array.isArray(firstOffered.nativeImportSites)
          ? firstOffered.nativeImportSites.filter(
              (site) => isRecord(site) && site.siteId === firstOffered.definitionsImportSiteId,
            )
          : [];

        assert.equal(browserLoaderSites.length, 1, "The served offer covers its browser loader");
        assert.equal(started.observation.siteId, firstOffered.definitionsImportSiteId);
        assert.equal(started.observation.assetAttemptId, firstOffered.offer);
        assert.equal(
          started.observation.href,
          new URL(String(browserLoaderSites[0].href), candidate.entry.page.url()).href,
        );
      }

      assertAcknowledged(rejectedImport);
      assertAcknowledged(failedOffer);
      assert.equal(rejectedImport.observation.assetAttemptId, started.observation.assetAttemptId);
      assert.equal(rejectedImport.observation.importId, started.observation.importId);
      assert.deepEqual(
        failedOffer.observation.installedPublication,
        candidate.entry.initialPublication,
      );
      assert.deepEqual(candidate.entry.control.failures, []);

      const candidateOwnerMemberships = candidate.entry.control.rows.filter((row) => {
        const observation = row.observation;
        const membership = observation.membership;

        return (
          observation.root === candidate.entry.initialRoot &&
          (observation.kind === "owner-register" || observation.kind === "owner-membership") &&
          observation.ownerKind === "owner" &&
          isRecord(membership) &&
          membership.kind === "offer" &&
          membership.offer === failedOffer.observation.offer
        );
      });

      assert.deepEqual(
        candidateOwnerMemberships,
        [],
        "A rejected definitions import did not admit a candidate component Owner",
      );
      await candidate.reloadRequest;

      const beforeReload = await candidate.entry.page.evaluate(() => ({
        sameDocument: document === globalThis.compatibleReferences?.document,
        sameTimeOrigin: performance.timeOrigin === globalThis.compatibleReferences?.timeOrigin,
        sameHtml: document.documentElement === globalThis.compatibleReferences?.html,
        samePage:
          document.querySelector("#compatible-page") === globalThis.compatibleReferences?.page,
        sameCountButton:
          document.querySelector("#count") === globalThis.compatibleReferences?.count,
        sameRetainedButton:
          document.querySelector("#retained") === globalThis.compatibleReferences?.retained,
        sameEffectOutput:
          document.querySelector("#effect-log") === globalThis.compatibleReferences?.effects,
        count: document.querySelector("#count")?.textContent,
        effects: document.querySelector("#effect-log")?.textContent,
      }));

      assert.deepEqual(
        beforeReload,
        {
          sameDocument: true,
          sameTimeOrigin: true,
          sameHtml: true,
          samePage: true,
          sameCountButton: true,
          sameRetainedButton: true,
          sameEffectOutput: true,
          count: "1",
          effects: "setup:1,",
        },
        "The old root remained installed while its real resynchronization navigation was held",
      );
      assert.deepEqual(candidate.entry.errors, []);

      candidate.resumeReload.resolve();

      const [reloadedRoot, reloadedOwner] = await Promise.all([
        candidate.reloadedRoot,
        candidate.reloadedOwner,
      ]);
      const initial = /** @type {Record<string, unknown>} */ (reloadedOwner.observation.membership);

      assertAcknowledged(reloadedRoot);
      assertAcknowledged(reloadedOwner);
      assert.notEqual(reloadedRoot.observation.root, candidate.entry.initialRoot);
      assert.equal(reloadedRoot.observation.assetAttemptId, started.observation.assetAttemptId);
      assert.deepEqual(
        reloadedRoot.observation.installedPublication,
        failedOffer.observation.candidate,
      );
      assert.equal(reloadedOwner.observation.root, reloadedRoot.observation.root);
      assert.equal(initial.assetAttemptId, reloadedRoot.observation.assetAttemptId);

      await candidate.entry.page.waitForFunction(
        () =>
          document.querySelector("#count")?.textContent === "0" &&
          document.querySelector("#effect-log")?.textContent === "setup:2,",
      );

      return { ...candidate, reloadedRoot, reloadedOwner };
    }),
  );

  const recoveryCandidates = [];
  /** @type {Map<BrowserEntry, ControlAckRow>} */
  const installedRecoveryOfferRows = new Map();

  for (const candidate of failedReceipts) {
    const { entry, reloadedRoot } = candidate;
    const candidateMembership = entry.control.waitFor((row) => {
      const membership = row.observation.membership;

      return (
        row.observation.root === reloadedRoot.observation.root &&
        row.observation.kind === "owner-membership" &&
        row.observation.ownerKind === "owner" &&
        isRecord(membership) &&
        membership.kind === "offer" &&
        JSON.stringify(membership.base) ===
          JSON.stringify(reloadedRoot.observation.installedPublication)
      );
    });
    const installedOffer = entry.control.waitFor(
      (row) =>
        row.observation.root === reloadedRoot.observation.root &&
        row.observation.kind === "offer-result" &&
        row.observation.decision === "installed" &&
        JSON.stringify(row.observation.base) ===
          JSON.stringify(reloadedRoot.observation.installedPublication),
    );

    await entry.page.locator("#count").click();

    assert.equal(await entry.page.locator("#count").textContent(), "2");

    await entry.page.evaluate(() => {
      globalThis.compatibleReferences = {
        document,
        timeOrigin: performance.timeOrigin,
        html: document.documentElement,
        page: document.querySelector("#compatible-page"),
        count: document.querySelector("#count"),
        retained: document.querySelector("#retained"),
        effects: document.querySelector("#effect-log"),
      };
    });

    assert.equal(await countEditedInitializerMarks(entry.page), 0, "No mark before the edit");
    recoveryCandidates.push({ candidate, candidateMembership, installedOffer });
  }

  const proofRecovery = recoveryCandidates.find(
    (recovery) => recovery.candidate.entry.name === "chromium",
  );

  assert.ok(proofRecovery);
  const proofEntry = proofRecovery.candidate.entry;
  const proofRoot = proofRecovery.candidate.reloadedRoot.observation.root;
  const proofPublication = proofRecovery.candidate.reloadedRoot.observation.installedPublication;
  const initializationContent = await proofEntry.page
    .locator('meta[name="hesperia-development-initialization"]')
    .getAttribute("content");

  assert.ok(
    initializationContent,
    "The reloaded document must carry its actual managed initialization",
  );
  const initialization = JSON.parse(initializationContent);

  assert.equal(initialization.kind, "compatible");
  assert.equal(initialization.root, proofRoot);
  assert.deepEqual(initialization.publication, proofPublication);
  const acceptedPageQuery = pageQueryEvidence(initialization.facts);
  const proofObserver = proofEntry.suppressionObserver;

  assert.ok(proofObserver);
  const proofEventCut = proofObserver.eventSourceRows.length;
  const recoveryOfferPromise = proofObserver.waitForEventSourceMessage((row) => {
    const offered =
      row.message.type === "style-revision" && isRecord(row.message.hotUpdate)
        ? row.message.hotUpdate
        : row.message;

    return (
      proofObserver.eventSourceRows.indexOf(row) >= proofEventCut &&
      offered.root === proofRoot &&
      (offered.kind === "candidate" || offered.kind === "reload-only") &&
      JSON.stringify(offered.base) === JSON.stringify(proofPublication)
    );
  });

  await writeFile(routePath, recoveryPageSource);
  const recoveryEvent = await recoveryOfferPromise;
  const recoveryOffer =
    recoveryEvent.message.type === "style-revision" && isRecord(recoveryEvent.message.hotUpdate)
      ? recoveryEvent.message.hotUpdate
      : recoveryEvent.message;

  assert.equal(
    recoveryOffer.kind,
    "candidate",
    "The unchanged Page query must produce a real V6 candidate",
  );
  const candidatePageQuery = pageQueryEvidence(recoveryOffer.facts);

  assert.deepEqual(
    candidatePageQuery,
    acceptedPageQuery,
    "The independently built Page query has unchanged inputs",
  );

  for (const recovery of recoveryCandidates) {
    const { candidate, candidateMembership, installedOffer } = recovery;
    const { entry, reloadedRoot } = candidate;

    const [candidateMembershipRow, installedOfferRow] = await Promise.all([
      candidateMembership,
      installedOffer,
    ]);
    const membership = /** @type {Record<string, unknown>} */ (
      candidateMembershipRow.observation.membership
    );
    const registeredOwnerIds = new Set(
      entry.control.rows.flatMap((row) => {
        const initial = row.observation.membership;

        return row.observation.root === reloadedRoot.observation.root &&
          row.observation.kind === "owner-register" &&
          row.observation.ownerKind === "owner" &&
          isRecord(initial) &&
          initial.kind === "initial"
          ? [row.observation.ownerId]
          : [];
      }),
    );

    assertAcknowledged(candidateMembershipRow);
    assertAcknowledged(installedOfferRow);
    installedRecoveryOfferRows.set(entry, installedOfferRow);
    assert.deepEqual(entry.control.failures, []);
    assert.ok(registeredOwnerIds.has(candidateMembershipRow.observation.ownerId));
    assert.equal(membership.offer, installedOfferRow.observation.offer);
    assert.deepEqual(membership.base, installedOfferRow.observation.base);
    assert.deepEqual(membership.candidate, installedOfferRow.observation.candidate);

    if (entry === proofEntry) {
      assert.equal(installedOfferRow.observation.offer, recoveryOffer.offer);
      assert.deepEqual(installedOfferRow.observation.base, recoveryOffer.base);
      assert.deepEqual(installedOfferRow.observation.candidate, recoveryOffer.candidate);

      const loaderStarts = entry.control.rows.filter(
        ({ observation }) =>
          observation.root === proofRoot &&
          observation.kind === "import-started" &&
          observation.assetAttemptId === recoveryOffer.offer &&
          observation.siteId === recoveryOffer.definitionsImportSiteId,
      );

      assert.equal(loaderStarts.length, 1, "The recovering offer started its covered import once");
      const [loaderStart] = loaderStarts;

      assert.ok(loaderStart);

      const loaderSettlements = entry.control.rows.filter(
        ({ observation }) =>
          observation.root === proofRoot &&
          observation.kind === "import-settled" &&
          observation.assetAttemptId === recoveryOffer.offer &&
          observation.importId === loaderStart.observation.importId,
      );

      assert.deepEqual(
        loaderSettlements.map(({ observation }) => observation.outcome),
        ["fulfilled"],
        "The installed offer retains the covered import's successful settlement",
      );
    }

    await entry.page.waitForFunction(
      () => document.querySelector("#effect-log")?.textContent === "setup:2,cleanup:2,setup:3,",
    );

    const retained = await entry.page.evaluate(() => ({
      sameDocument: document === globalThis.compatibleReferences?.document,
      sameTimeOrigin: performance.timeOrigin === globalThis.compatibleReferences?.timeOrigin,
      sameHtml: document.documentElement === globalThis.compatibleReferences?.html,
      samePage:
        document.querySelector("#compatible-page") === globalThis.compatibleReferences?.page,
      sameCountButton: document.querySelector("#count") === globalThis.compatibleReferences?.count,
      sameRetainedButton:
        document.querySelector("#retained") === globalThis.compatibleReferences?.retained,
      sameEffectOutput:
        document.querySelector("#effect-log") === globalThis.compatibleReferences?.effects,
    }));

    assert.deepEqual(retained, {
      sameDocument: true,
      sameTimeOrigin: true,
      sameHtml: true,
      samePage: true,
      sameCountButton: true,
      sameRetainedButton: true,
      sameEffectOutput: true,
    });

    assert.equal(
      await entry.page.locator("#count").textContent(),
      "2",
      "The existing state retains 2 after its initializer changes to 100",
    );

    await entry.page.locator("#count").click();

    assert.equal(
      await entry.page.locator("#count").textContent(),
      "5",
      "The installed inline handler uses +3",
    );

    await entry.page.locator("#retained").click();

    assert.equal(
      await entry.page.locator("#count").textContent(),
      "11",
      "The new reader returns the prior root's +6 callback",
    );
    await entry.page.waitForFunction(
      () => document.querySelector("#unknown")?.dataset.invoked === "true",
    );
    assert.equal(await entry.page.locator("#unknown").getAttribute("data-invoked"), "true");
    assert.equal(
      await entry.page.locator("#effect-log").textContent(),
      "setup:2,cleanup:2,setup:3,",
    );
    assert.deepEqual(entry.errors, []);

    if (entry.suppressionObserver) {
      await entry.suppressionObserver.arm({
        initialAttemptId: reloadedRoot.observation.assetAttemptId,
        candidateAttemptId: membership.assetAttemptId,
        controlRows: entry.control.rows,
      });
      await entry.page.locator("#retained").click({ modifiers: ["Shift"] });
      assert.equal(
        await entry.page.locator("#count").textContent(),
        "20",
        "The retained v2 callback and nested v3 handler both ran",
      );
      await entry.page.waitForFunction(
        () => document.querySelector("#unknown")?.dataset.invocationCount === "2",
      );
      assert.equal(await entry.page.locator("#unknown").getAttribute("data-invocation-count"), "2");
      await entry.suppressionObserver.finish();
      assert.deepEqual(entry.errors, []);
      chromiumSuppressionProofCompleted = true;
    }

    assert.equal(
      await countEditedInitializerMarks(entry.page),
      0,
      "The retained root must not execute the edited initializer",
    );
    console.log(
      entry.name + " V6 failed import, resync, later install, and nested Client dispatch verified",
    );
  }

  for (const [name, value] of [
    ["beforeCommitCandidatePageSource", beforeCommitCandidatePageSource],
    ["beforeCommitSupersedingPageSource", beforeCommitSupersedingPageSource],
    ["afterCommitCandidatePageSource", afterCommitCandidatePageSource],
    ["afterCommitSupersedingPageSource", afterCommitSupersedingPageSource],
  ])
    assert.equal(typeof value, "string", name + " must come from the real host fixture");

  const chromiumRecovery = recoveryCandidates.find(
    (recovery) => recovery.candidate.entry.name === "chromium",
  );

  assert.ok(chromiumRecovery, "The existing Chromium V6 owner must remain present");
  const chromiumEntry = chromiumRecovery.candidate.entry;
  const chromiumInstalledRecoveryOffer = installedRecoveryOfferRows.get(chromiumEntry);

  assert.ok(chromiumInstalledRecoveryOffer);

  const freshPage = await chromiumEntry.browser.newPage();

  try {
    const freshControl = observeV6Control(freshPage);

    await freshPage.goto(applicationUrl);

    const mounted = await freshControl.waitFor((row) => row.observation.kind === "root-mounted");

    assertAcknowledged(mounted);
    assert.notEqual(
      mounted.observation.root,
      chromiumRecovery.candidate.reloadedRoot.observation.root,
    );
    assert.deepEqual(
      mounted.observation.installedPublication,
      chromiumInstalledRecoveryOffer.observation.installedPublication,
    );

    await freshPage.waitForFunction(
      () =>
        document.querySelector("#count")?.textContent === "100" &&
        document.querySelector("#effect-log")?.textContent === "setup:3,",
    );
    assert.equal(
      await countEditedInitializerMarks(freshPage),
      1,
      "A fresh root must execute the edited initializer once",
    );
  } finally {
    await freshPage.close();
  }

  const eventSourceObserver = chromiumEntry.suppressionObserver;

  assert.ok(eventSourceObserver, "The existing Chromium CDP session must observe real SSE frames");
  await eventSourceObserver.retireSuppression();
  let currentRoot = chromiumRecovery.candidate.reloadedRoot.observation.root;
  let currentConnection = chromiumRecovery.candidate.reloadedRoot.observation.connection;
  let currentPublication = chromiumInstalledRecoveryOffer.observation.installedPublication;

  assert.equal(typeof currentRoot, "string");
  assert.equal(typeof currentConnection, "string");
  assert.equal(
    await chromiumEntry.page.locator("#effect-log").textContent(),
    "setup:2,cleanup:2,setup:3,",
    "The real v3 candidate must be installed before the revocation cases",
  );

  const application = new URL(applicationUrl);
  const applicationPath = application.pathname.replace(/\/+$/u, "") || "/";
  /** @param {URL} url */
  const isApplicationDocument = (url) =>
    url.origin === application.origin &&
    (url.pathname.replace(/\/+$/u, "") || "/") === applicationPath;
  /** @param {URL} url */
  const scriptMatcher = (url) => /\.(?:m?js)$/u.test(url.pathname);
  /** @param {Request} request */
  const documentRequestMatches = (request) =>
    request.isNavigationRequest() && isApplicationDocument(new URL(request.url()));

  await rememberRevocationPage(chromiumEntry.page);
  const beforeCommitPageState = await readRevocationPageState(chromiumEntry.page);
  const beforeImportRowCut = chromiumEntry.control.rows.length;
  const beforeImportStarted = chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= beforeImportRowCut &&
      row.observation.root === currentRoot &&
      row.observation.kind === "import-started" &&
      row.observation.assetAttemptId !== chromiumEntry.initialAssetAttemptId,
  );
  const releaseBeforeModule = deferred();
  const beforeModuleHeld = deferred();
  /** @type {string | undefined} */
  let heldBeforeModuleHref;
  /** @param {import("playwright").Route} route */
  const beforeModuleHandler = async (route) => {
    const started = await beforeImportStarted;
    const requestHref = new URL(route.request().url()).href;

    if (requestHref === new URL(String(started.observation.href)).href) {
      heldBeforeModuleHref = requestHref;
      beforeModuleHeld.resolve();
      await releaseBeforeModule.promise;
      await route.abort();
      await chromiumEntry.page.unroute(scriptMatcher, beforeModuleHandler);
    } else {
      await route.continue();
    }
  };

  releaseWaiters.push(() => releaseBeforeModule.resolve());
  await chromiumEntry.page.route(scriptMatcher, beforeModuleHandler);
  await writeFile(routePath, beforeCommitCandidatePageSource);

  const beforeStartedRow = await beforeImportStarted;

  assertAcknowledged(beforeStartedRow);
  await beforeModuleHeld.promise;
  assert.equal(
    heldBeforeModuleHref,
    new URL(String(beforeStartedRow.observation.href)).href,
    "The real candidate module request must be held before it can commit",
  );
  assert.deepEqual(
    await readRevocationPageState(chromiumEntry.page),
    {
      sameDocument: true,
      sameTimeOrigin: true,
      sameHtml: true,
      samePage: true,
      sameCount: true,
      sameEffects: true,
      count: beforeCommitPageState.count,
      effects: beforeCommitPageState.effects,
    },
    "The prior candidate remains installed while the actual module request is held",
  );

  const beforeDocumentRelease = deferred();
  const beforeDocumentHeld = deferred();
  const beforeNavigation = chromiumEntry.page.waitForRequest(documentRequestMatches);
  /** @param {import("playwright").Route} route */
  const beforeDocumentHandler = async (route) => {
    if (route.request().isNavigationRequest()) {
      beforeDocumentHeld.resolve();
      await beforeDocumentRelease.promise;
      await route.continue();
      await chromiumEntry.page.unroute(isApplicationDocument, beforeDocumentHandler);
    } else {
      await route.continue();
    }
  };

  releaseWaiters.push(() => beforeDocumentRelease.resolve());
  await chromiumEntry.page.route(isApplicationDocument, beforeDocumentHandler);

  const releaseFirstBeforeFenceRequest = deferred();
  const firstBeforeFenceRequestHeld = deferred();
  /** @type {string | undefined} */
  let firstBeforeFenceBody;
  /** @type {string | undefined} */
  let firstBeforeFenceUrl;
  /** @param {URL} url */
  const beforeControlMatcher = (url) => url.pathname.endsWith("/control");
  /** @param {import("playwright").Route} route */
  const beforeControlHandler = async (route) => {
    const request = route.request();
    const body = request.postData() ?? "";
    const observation = readControlObservationBody(body);

    if (
      observation?.root === currentRoot &&
      observation.kind === "offer-result" &&
      observation.decision === "will-not-install" &&
      Object.prototype.hasOwnProperty.call(observation, "fence") &&
      firstBeforeFenceBody === undefined
    ) {
      firstBeforeFenceBody = body;
      firstBeforeFenceUrl = request.url();
      firstBeforeFenceRequestHeld.resolve();
      await releaseFirstBeforeFenceRequest.promise;
      await route.abort();
      return;
    }

    await route.continue();
  };

  releaseWaiters.push(() => releaseFirstBeforeFenceRequest.resolve());
  await chromiumEntry.page.route(beforeControlMatcher, beforeControlHandler);
  const beforeControlRequestFailed = deferredRequest();
  const beforeEventSourceRequestFailed = deferredRequest();
  /** @param {Request} request */
  const beforeFailureListener = (request) => {
    const url = new URL(request.url());

    if (url.pathname.endsWith("/control") && request.postData() === firstBeforeFenceBody)
      beforeControlRequestFailed.resolve(request);

    if (url.pathname.endsWith("/events") && url.searchParams.get("root") === currentRoot)
      beforeEventSourceRequestFailed.resolve(request);
  };

  chromiumEntry.page.on("requestfailed", beforeFailureListener);

  const beforeEventStart = eventSourceObserver.eventSourceRows.length;
  const beforeFirstUpdateEvent = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      eventSourceObserver.eventSourceRows.indexOf(row) >= beforeEventStart &&
      row.message.root === currentRoot &&
      (row.message.kind === "revoke" || row.message.kind === "resynchronize"),
  );

  await writeFile(routePath, beforeCommitSupersedingPageSource);
  const beforeRevoke = await beforeFirstUpdateEvent;

  assert.equal(
    beforeRevoke.message.kind,
    "revoke",
    "The server must deliver the actual pending revoke before resynchronizing",
  );
  assert.equal(beforeRevoke.message.root, currentRoot);
  assert.equal(beforeRevoke.message.connection, currentConnection);

  if (
    typeof beforeRevoke.message.fence !== "number" ||
    !Number.isSafeInteger(beforeRevoke.message.fence) ||
    beforeRevoke.message.fence <= 0
  )
    throw new Error("The real pre-commit revoke must carry its positive fence");

  const beforeRejectedImport = chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === currentRoot &&
      row.observation.kind === "import-settled" &&
      row.observation.assetAttemptId === beforeStartedRow.observation.assetAttemptId &&
      row.observation.outcome === "rejected",
  );
  const beforeOriginalResult = chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === currentRoot &&
      row.observation.kind === "offer-result" &&
      row.observation.offer === beforeRevoke.message.offer &&
      row.observation.decision === "will-not-install" &&
      !Object.prototype.hasOwnProperty.call(row.observation, "fence"),
  );
  const beforeMembershipRetired = chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === currentRoot &&
      row.observation.kind === "membership-retired" &&
      row.observation.ownerKind === "compatible-controller" &&
      row.observation.assetAttemptId === beforeStartedRow.observation.assetAttemptId,
  );
  const beforeBootstrapRowCut = chromiumEntry.control.rows.length;
  const beforeNextRoot = chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= beforeBootstrapRowCut &&
      row.observation.kind === "root-mounted" &&
      row.observation.root !== currentRoot,
  );
  const beforeNextOwner = chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= beforeBootstrapRowCut &&
      row.observation.kind === "owner-register" &&
      row.observation.ownerKind === "owner" &&
      row.observation.root !== currentRoot &&
      isRecord(row.observation.membership) &&
      row.observation.membership.kind === "initial",
  );

  releaseBeforeModule.resolve();

  const beforeRejectedImportRow = await beforeRejectedImport;

  assertAcknowledged(beforeRejectedImportRow);
  assert.equal(beforeRejectedImportRow.observation.importId, beforeStartedRow.observation.importId);

  const beforeOriginalRow = await beforeOriginalResult;

  assertAcknowledged(beforeOriginalRow);
  assert.deepEqual(
    readControlObservationBody(beforeOriginalRow.requestBody),
    beforeOriginalRow.observation,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(beforeOriginalRow.observation, "fence"),
    false,
    "The genuine first result remains an immutable unfenced result",
  );
  assert.deepEqual(beforeOriginalRow.observation.base, beforeRevoke.message.base);
  assert.deepEqual(beforeOriginalRow.observation.candidate, beforeRevoke.message.candidate);
  assert.deepEqual(
    beforeOriginalRow.observation.installedPublication,
    beforeOriginalRow.observation.base,
  );

  await firstBeforeFenceRequestHeld.promise;

  if (typeof firstBeforeFenceBody !== "string" || typeof firstBeforeFenceUrl !== "string")
    throw new Error("The first real fenced result request was not held");

  const beforeHeldFenceObservation = readControlObservationBody(firstBeforeFenceBody);

  assert.ok(beforeHeldFenceObservation);
  assert.equal(beforeHeldFenceObservation.root, currentRoot);
  assert.equal(beforeHeldFenceObservation.connection, currentConnection);
  assert.equal(beforeHeldFenceObservation.kind, "offer-result");
  assert.equal(beforeHeldFenceObservation.offer, beforeOriginalRow.observation.offer);
  assert.equal(beforeHeldFenceObservation.decision, "will-not-install");
  assert.equal(beforeHeldFenceObservation.fence, beforeRevoke.message.fence);
  assert.deepEqual(beforeHeldFenceObservation.base, beforeOriginalRow.observation.base);
  assert.deepEqual(beforeHeldFenceObservation.candidate, beforeOriginalRow.observation.candidate);
  assert.deepEqual(
    beforeHeldFenceObservation.installedPublication,
    beforeOriginalRow.observation.installedPublication,
  );

  const beforeImportsAtFirstFence = chromiumEntry.control.rows.filter(
    (row) =>
      row.observation.root === currentRoot &&
      row.observation.kind === "import-started" &&
      row.observation.assetAttemptId === beforeStartedRow.observation.assetAttemptId,
  ).length;
  const beforeReplayedFenceRowPromise = chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === currentRoot &&
      row.observation.kind === "offer-result" &&
      row.observation.offer === beforeHeldFenceObservation.offer &&
      row.observation.fence === beforeRevoke.message.fence &&
      row.observation.sequence === beforeHeldFenceObservation.sequence &&
      row.observation.connection !== currentConnection,
  );
  const beforeReconnectEventStart = eventSourceObserver.eventSourceRows.length;
  const beforeReconnectResynchronizePromise = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      eventSourceObserver.eventSourceRows.indexOf(row) >= beforeReconnectEventStart &&
      row.message.root === currentRoot &&
      row.message.kind === "resynchronize" &&
      row.message.connection !== currentConnection,
  );
  const beforeDuplicateRevokePromise = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      eventSourceObserver.eventSourceRows.indexOf(row) >= beforeReconnectEventStart &&
      row.message.root === currentRoot &&
      row.message.kind === "revoke" &&
      row.message.offer === beforeRevoke.message.offer &&
      row.message.fence === beforeRevoke.message.fence &&
      row.message.connection !== currentConnection,
  );

  await chromiumEntry.page.context().setOffline(true);
  const disconnectedBeforeFence = await beforeEventSourceRequestFailed.promise;

  assert.ok(new URL(disconnectedBeforeFence.url()).pathname.endsWith("/events"));
  await chromiumEntry.page.context().setOffline(false);
  const [beforeReconnectResynchronizeRow, beforeDuplicateRevokeRow] = await Promise.all([
    beforeReconnectResynchronizePromise,
    beforeDuplicateRevokePromise,
  ]);

  assert.ok(
    eventSourceObserver.eventSourceRows.indexOf(beforeReconnectResynchronizeRow) <
      eventSourceObserver.eventSourceRows.indexOf(beforeDuplicateRevokeRow),
    "The new connection receives resynchronization and then the duplicate revoke",
  );
  assert.notEqual(beforeReconnectResynchronizeRow.message.connection, currentConnection);
  assert.equal(
    beforeReconnectResynchronizeRow.message.connection,
    beforeDuplicateRevokeRow.message.connection,
  );
  assert.equal(beforeDuplicateRevokeRow.message.offer, beforeRevoke.message.offer);
  assert.deepEqual(beforeDuplicateRevokeRow.message.base, beforeRevoke.message.base);
  assert.deepEqual(beforeDuplicateRevokeRow.message.candidate, beforeRevoke.message.candidate);
  assert.equal(beforeDuplicateRevokeRow.message.fence, beforeRevoke.message.fence);

  await beforeNavigation;
  await beforeDocumentHeld.promise;
  releaseFirstBeforeFenceRequest.resolve();
  const beforeFailedHeldFenceRequest = await beforeControlRequestFailed.promise;

  assert.equal(beforeFailedHeldFenceRequest.postData(), firstBeforeFenceBody);
  const beforeReplayedFenceRow = await beforeReplayedFenceRowPromise;

  assertAcknowledged(beforeReplayedFenceRow);
  assert.notEqual(beforeReplayedFenceRow.observation.connection, currentConnection);
  assert.equal(
    beforeReplayedFenceRow.observation.connection,
    beforeDuplicateRevokeRow.message.connection,
  );
  assert.equal(beforeReplayedFenceRow.observation.sequence, beforeHeldFenceObservation.sequence);
  assert.equal(beforeReplayedFenceRow.observation.offer, beforeHeldFenceObservation.offer);
  assert.equal(beforeReplayedFenceRow.observation.decision, beforeHeldFenceObservation.decision);
  assert.equal(beforeReplayedFenceRow.observation.fence, beforeHeldFenceObservation.fence);
  assert.deepEqual(beforeReplayedFenceRow.observation.base, beforeHeldFenceObservation.base);
  assert.deepEqual(
    beforeReplayedFenceRow.observation.candidate,
    beforeHeldFenceObservation.candidate,
  );
  assert.deepEqual(
    beforeReplayedFenceRow.observation.installedPublication,
    beforeHeldFenceObservation.installedPublication,
  );
  assert.equal(beforeReplayedFenceRow.requestUrl, firstBeforeFenceUrl);
  assert.equal(
    canonicalControlPostWithoutConnection(beforeReplayedFenceRow.requestBody),
    canonicalControlPostWithoutConnection(firstBeforeFenceBody),
    "The duplicate revoke reuses the retained result, changing only its connection",
  );
  assert.equal(
    chromiumEntry.control.rows.filter(
      (row) =>
        row.observation.root === currentRoot &&
        row.observation.kind === "import-started" &&
        row.observation.assetAttemptId === beforeStartedRow.observation.assetAttemptId,
    ).length,
    beforeImportsAtFirstFence,
    "A duplicate revoke performs no new candidate import",
  );

  const beforeOriginalRequestIndex = chromiumEntry.control.requests.findIndex(
    (request) => request.requestBody === beforeOriginalRow.requestBody,
  );
  const beforeHeldFenceRequestIndex = chromiumEntry.control.requests.findIndex(
    (request, index) =>
      index > beforeOriginalRequestIndex && request.requestBody === firstBeforeFenceBody,
  );
  const beforeReplayedFenceRequestIndex = chromiumEntry.control.requests.findIndex(
    (request, index) =>
      index > beforeHeldFenceRequestIndex &&
      request.requestBody === beforeReplayedFenceRow.requestBody,
  );

  assert.ok(
    beforeOriginalRequestIndex >= 0 &&
      beforeHeldFenceRequestIndex > beforeOriginalRequestIndex &&
      beforeReplayedFenceRequestIndex > beforeHeldFenceRequestIndex,
  );

  for (let index = beforeOriginalRequestIndex + 1; index <= beforeHeldFenceRequestIndex; index++) {
    const request = chromiumEntry.control.requests[index];
    const previous = chromiumEntry.control.requests[index - 1];

    assert.ok(request && previous);
    assert.equal(request.observation.root, currentRoot);
    assert.equal(request.observation.connection, currentConnection);
    assert.equal(request.observation.sequence, previous.observation.sequence + 1);
  }

  assert.equal(
    chromiumEntry.control.requests[beforeReplayedFenceRequestIndex].observation.sequence,
    chromiumEntry.control.requests[beforeHeldFenceRequestIndex].observation.sequence,
  );

  const beforeMembershipRetiredRow = await beforeMembershipRetired;

  assertAcknowledged(beforeMembershipRetiredRow);
  assert.equal(
    beforeMembershipRetiredRow.observation.assetAttemptId,
    beforeStartedRow.observation.assetAttemptId,
  );
  assert.deepEqual(
    chromiumEntry.control.rows.filter((row) => {
      const membership = row.observation.membership;

      return (
        row.observation.root === currentRoot &&
        row.observation.ownerKind === "owner" &&
        (row.observation.kind === "owner-register" ||
          row.observation.kind === "owner-membership") &&
        isRecord(membership) &&
        membership.kind === "offer" &&
        membership.offer === beforeRevoke.message.offer
      );
    }),
    [],
  );
  assert.deepEqual(chromiumEntry.control.failures, []);
  await chromiumEntry.page.unroute(beforeControlMatcher, beforeControlHandler);
  chromiumEntry.page.off("requestfailed", beforeFailureListener);

  await beforeNavigation;
  await beforeDocumentHeld.promise;
  assert.deepEqual(
    await readRevocationPageState(chromiumEntry.page),
    {
      sameDocument: true,
      sameTimeOrigin: true,
      sameHtml: true,
      samePage: true,
      sameCount: true,
      sameEffects: true,
      count: beforeCommitPageState.count,
      effects: beforeCommitPageState.effects,
    },
    "The old document remains installed while its real resynchronization navigation is held",
  );

  beforeDocumentRelease.resolve();
  const [beforeBootstrapRoot, beforeBootstrapOwner] = await Promise.all([
    beforeNextRoot,
    beforeNextOwner,
  ]);

  assertAcknowledged(beforeBootstrapRoot);
  assertAcknowledged(beforeBootstrapOwner);
  assert.notEqual(beforeBootstrapRoot.observation.root, currentRoot);
  assert.equal(beforeBootstrapOwner.observation.root, beforeBootstrapRoot.observation.root);
  assert.equal(
    beforeBootstrapRoot.observation.connection,
    beforeBootstrapOwner.observation.connection,
  );
  await chromiumEntry.page.waitForFunction(
    () => document.querySelector("#effect-log")?.textContent === "setup:5,",
  );
  currentRoot = beforeBootstrapRoot.observation.root;
  currentConnection = beforeBootstrapRoot.observation.connection;
  currentPublication = beforeBootstrapRoot.observation.installedPublication;

  const afterCommitRoot = currentRoot;
  const afterCommitConnection = currentConnection;
  const afterCommitPublication = currentPublication;
  const originalPostHeld = deferred();
  const releaseOriginalPost = deferred();
  const firstFenceAckLost = deferred();
  /** @type {string | undefined} */
  let heldOriginalBody;
  /** @type {string | undefined} */
  let heldOriginalUrl;
  /** @type {string | undefined} */
  let droppedFenceBody;
  /** @type {string | undefined} */
  let droppedFenceUrl;
  /** @type {{ status: number, acknowledgement: unknown, row?: ControlAckRow } | undefined} */
  let droppedFenceServerAck;
  /** @param {URL} url */
  const controlMatcher = (url) => url.pathname.endsWith("/control");
  /** @param {import("playwright").Route} route */
  const afterCommitControlHandler = async (route) => {
    const request = route.request();
    const body = request.postData() ?? "";
    const observation = readControlObservationBody(body);

    if (observation?.root === afterCommitRoot) {
      if (
        observation.kind === "offer-result" &&
        observation.decision === "installed" &&
        !Object.prototype.hasOwnProperty.call(observation, "fence") &&
        heldOriginalBody === undefined
      ) {
        heldOriginalBody = body;
        heldOriginalUrl = request.url();
        originalPostHeld.resolve();
        await releaseOriginalPost.promise;
        await route.continue();
        return;
      }

      if (
        observation.kind === "offer-result" &&
        Object.prototype.hasOwnProperty.call(observation, "fence") &&
        droppedFenceBody === undefined
      ) {
        droppedFenceBody = body;
        droppedFenceUrl = request.url();
        const response = await route.fetch();
        const acknowledgement = await response.json();
        const row = {
          observation,
          status: response.status(),
          acknowledgement,
          requestBody: body,
          requestUrl: request.url(),
        };

        droppedFenceServerAck = { status: response.status(), acknowledgement, row };
        assertAcknowledged(row);
        await route.abort();
        firstFenceAckLost.resolve();
        return;
      }
    }

    await route.continue();
  };

  releaseWaiters.push(() => releaseOriginalPost.resolve());
  await chromiumEntry.page.route(controlMatcher, afterCommitControlHandler);

  await writeFile(routePath, afterCommitCandidatePageSource);
  await originalPostHeld.promise;

  if (typeof heldOriginalBody !== "string" || typeof heldOriginalUrl !== "string")
    throw new Error("The real committed candidate result POST was not captured");

  const heldOriginalObservation = readControlObservationBody(heldOriginalBody);

  assert.ok(heldOriginalObservation);
  assert.equal(heldOriginalObservation.root, afterCommitRoot);
  assert.equal(heldOriginalObservation.connection, afterCommitConnection);
  assert.equal(heldOriginalObservation.kind, "offer-result");
  assert.equal(heldOriginalObservation.decision, "installed");
  assert.equal(
    Object.prototype.hasOwnProperty.call(heldOriginalObservation, "fence"),
    false,
    "The queued original POST must remain unfenced",
  );
  assert.deepEqual(heldOriginalObservation.base, afterCommitPublication);
  await chromiumEntry.page.waitForFunction(
    () => document.querySelector("#effect-log")?.textContent === "setup:5,cleanup:5,setup:6,",
  );
  const afterCommitPageState = await rememberRevocationPage(chromiumEntry.page);

  const afterDocumentRelease = deferred();
  const afterDocumentHeld = deferred();
  const afterNavigation = chromiumEntry.page.waitForRequest(documentRequestMatches);
  /** @param {import("playwright").Route} route */
  const afterDocumentHandler = async (route) => {
    if (route.request().isNavigationRequest()) {
      afterDocumentHeld.resolve();
      await afterDocumentRelease.promise;
      await route.continue();
      await chromiumEntry.page.unroute(isApplicationDocument, afterDocumentHandler);
    } else {
      await route.continue();
    }
  };

  releaseWaiters.push(() => afterDocumentRelease.resolve());
  await chromiumEntry.page.route(isApplicationDocument, afterDocumentHandler);

  const afterEventStart = eventSourceObserver.eventSourceRows.length;
  const afterFirstUpdateEvent = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      eventSourceObserver.eventSourceRows.indexOf(row) >= afterEventStart &&
      row.message.root === afterCommitRoot &&
      (row.message.kind === "revoke" || row.message.kind === "resynchronize"),
  );

  await writeFile(routePath, afterCommitSupersedingPageSource);
  const afterRevoke = await afterFirstUpdateEvent;

  assert.equal(
    afterRevoke.message.kind,
    "revoke",
    "The committed candidate's pending revoke must arrive before resynchronization",
  );
  assert.equal(afterRevoke.message.root, afterCommitRoot);
  assert.equal(afterRevoke.message.connection, afterCommitConnection);

  if (
    typeof afterRevoke.message.fence !== "number" ||
    !Number.isSafeInteger(afterRevoke.message.fence) ||
    afterRevoke.message.fence <= 0
  )
    throw new Error("The real after-commit revoke must carry its positive fence");

  assert.equal(afterRevoke.message.offer, heldOriginalObservation.offer);
  assert.deepEqual(afterRevoke.message.base, heldOriginalObservation.base);
  assert.deepEqual(afterRevoke.message.candidate, heldOriginalObservation.candidate);

  const originalPostResponse = chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === afterCommitRoot &&
      row.observation.sequence === heldOriginalObservation.sequence &&
      row.observation.kind === "offer-result",
  );
  const fenceReplayResponse = chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === afterCommitRoot &&
      row.observation.kind === "offer-result" &&
      row.observation.offer === heldOriginalObservation.offer &&
      row.observation.fence === afterRevoke.message.fence &&
      row.observation.connection !== afterCommitConnection,
  );
  const controlRequestFailed = deferredRequest();
  const eventSourceRequestFailed = deferredRequest();
  /** @param {Request} request */
  const requestFailureListener = (request) => {
    const url = new URL(request.url());

    if (url.pathname.endsWith("/control") && request.postData() === droppedFenceBody)
      controlRequestFailed.resolve(request);

    if (url.pathname.endsWith("/events")) eventSourceRequestFailed.resolve(request);
  };

  chromiumEntry.page.on("requestfailed", requestFailureListener);

  releaseOriginalPost.resolve();
  const [originalPostRow, droppedFenceAttemptRow] = await Promise.all([
    originalPostResponse,
    firstFenceAckLost.promise.then(async () => {
      if (!droppedFenceServerAck?.row)
        throw new Error("The real fenced POST did not receive its upstream server acknowledgement");

      return droppedFenceServerAck.row;
    }),
  ]);

  if (typeof droppedFenceUrl !== "string" || typeof droppedFenceBody !== "string")
    throw new Error("The actual forwarded fenced request was not captured");

  assertAcknowledged(originalPostRow);
  assert.equal(originalPostRow.requestBody, heldOriginalBody);
  assert.equal(originalPostRow.requestUrl, heldOriginalUrl);
  assertExactFencedResultPair(originalPostRow, droppedFenceAttemptRow, afterRevoke, "installed");

  const originalAttemptIndex = chromiumEntry.control.requests.findIndex(
    (attempt) => attempt.requestBody === heldOriginalBody,
  );
  const firstFenceAttemptIndex = chromiumEntry.control.requests.findIndex(
    (attempt, index) => index > originalAttemptIndex && attempt.requestBody === droppedFenceBody,
  );

  assert.ok(originalAttemptIndex >= 0 && firstFenceAttemptIndex > originalAttemptIndex);
  const firstFenceAttempts = chromiumEntry.control.requests.slice(
    originalAttemptIndex,
    firstFenceAttemptIndex + 1,
  );

  for (let index = 1; index < firstFenceAttempts.length; index++) {
    assert.equal(
      firstFenceAttempts[index].observation.sequence,
      firstFenceAttempts[index - 1].observation.sequence + 1,
      "Every actual intervening request remains in FIFO without a sequence burn",
    );
  }

  assert.equal(
    readControlObservationBody(heldOriginalBody)?.sequence,
    originalPostRow.observation.sequence,
  );

  if (!droppedFenceServerAck)
    throw new Error("The real fenced POST acknowledgement was not retained");

  assert.equal(droppedFenceServerAck.status, 200);

  await afterNavigation;
  await afterDocumentHeld.promise;
  assert.deepEqual(
    await readRevocationPageState(chromiumEntry.page),
    {
      sameDocument: true,
      sameTimeOrigin: true,
      sameHtml: true,
      samePage: true,
      sameCount: true,
      sameEffects: true,
      count: afterCommitPageState.count,
      effects: afterCommitPageState.effects,
    },
    "The committed candidate remains installed while its real resynchronization navigation is held",
  );

  const lostControlRequest = await controlRequestFailed.promise;

  assert.equal(lostControlRequest.postData(), droppedFenceBody);
  const lostEventSourceRequest = await (async () => {
    await chromiumEntry.page.context().setOffline(true);
    return eventSourceRequestFailed.promise;
  })();

  assert.ok(new URL(lostEventSourceRequest.url()).pathname.endsWith("/events"));
  const oldConnection = droppedFenceAttemptRow.observation.connection;
  const reconnectedEvent = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      row.message.root === afterCommitRoot &&
      row.message.kind === "resynchronize" &&
      row.message.connection !== oldConnection,
  );

  await chromiumEntry.page.context().setOffline(false);
  const reconnectedEventRow = await reconnectedEvent;
  const replayedFenceRow = await fenceReplayResponse;

  assertAcknowledged(replayedFenceRow);
  assert.notEqual(replayedFenceRow.observation.connection, oldConnection);
  assert.equal(replayedFenceRow.observation.sequence, droppedFenceAttemptRow.observation.sequence);
  assert.equal(reconnectedEventRow.message.connection, replayedFenceRow.observation.connection);
  assert.equal(reconnectedEventRow.message.root, afterCommitRoot);
  assert.equal(replayedFenceRow.requestUrl, droppedFenceUrl);

  assert.equal(
    canonicalControlPostWithoutConnection(replayedFenceRow.requestBody),
    canonicalControlPostWithoutConnection(droppedFenceBody),
    "Reconnect replays the exact retained observation bytes except for its new connection",
  );

  const replayAttemptIndex = chromiumEntry.control.requests.findIndex(
    (attempt, index) =>
      index > firstFenceAttemptIndex &&
      attempt.observation.sequence === droppedFenceAttemptRow.observation.sequence &&
      attempt.observation.connection === replayedFenceRow.observation.connection &&
      canonicalControlPostWithoutConnection(attempt.requestBody) ===
        canonicalControlPostWithoutConnection(droppedFenceBody),
  );

  assert.ok(replayAttemptIndex > firstFenceAttemptIndex);

  const staleResponse = await chromiumEntry.page.context().request.post(droppedFenceUrl, {
    data: droppedFenceBody,
    headers: { origin: new URL(droppedFenceUrl).origin },
  });

  await staleResponse.text();
  assert.equal(
    staleResponse.status(),
    400,
    "The captured real old-connection POST is rejected after the new connection is current",
  );
  assert.deepEqual(
    await readRevocationPageState(chromiumEntry.page),
    {
      sameDocument: true,
      sameTimeOrigin: true,
      sameHtml: true,
      samePage: true,
      sameCount: true,
      sameEffects: true,
      count: afterCommitPageState.count,
      effects: afterCommitPageState.effects,
    },
    "Rejecting the genuine stale POST leaves the current committed page intact",
  );
  assert.deepEqual(chromiumEntry.control.failures, []);
  chromiumEntry.page.off("requestfailed", requestFailureListener);
  await chromiumEntry.page.unroute(controlMatcher, afterCommitControlHandler);

  const afterBootstrapRowCut = chromiumEntry.control.rows.length;
  const afterNextRootPromise = chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= afterBootstrapRowCut &&
      row.observation.kind === "root-mounted" &&
      row.observation.root !== afterCommitRoot,
  );

  afterDocumentRelease.resolve();
  const afterNextRoot = await afterNextRootPromise;

  assertAcknowledged(afterNextRoot);
  await chromiumEntry.page.waitForFunction(
    () => document.querySelector("#effect-log")?.textContent === "setup:7,",
  );

  const unstartedRoot = afterNextRoot.observation.root;
  const unstartedOldConnection = afterNextRoot.observation.connection;
  const unstartedAcceptedPublication = afterNextRoot.observation.installedPublication;

  await rememberRevocationPage(chromiumEntry.page);
  const unstartedPageState = await readRevocationPageState(chromiumEntry.page);

  const onlineWitnessEntries = opened.filter((entry) => entry.name !== "chromium");

  assert.equal(onlineWitnessEntries.length, 2);
  const witnessStates = await Promise.all(
    onlineWitnessEntries.map(async (entry) => {
      await entry.page.waitForFunction(
        () => document.querySelector("#effect-log")?.textContent?.endsWith("setup:7,") === true,
      );
      const witnessPublicationRow = await entry.control.waitFor(
        (row) =>
          (row.observation.kind === "root-mounted" &&
            JSON.stringify(row.observation.installedPublication) ===
              JSON.stringify(unstartedAcceptedPublication)) ||
          (row.observation.kind === "offer-result" &&
            row.observation.decision === "installed" &&
            JSON.stringify(row.observation.installedPublication) ===
              JSON.stringify(unstartedAcceptedPublication)),
      );

      assertAcknowledged(witnessPublicationRow);
      const witnessRoot = witnessPublicationRow.observation.root;

      assert.deepEqual(
        witnessPublicationRow.observation.installedPublication,
        unstartedAcceptedPublication,
      );
      return {
        entry,
        root: witnessRoot,
        publication: unstartedAcceptedPublication,
      };
    }),
  );

  const disconnectedEventSource = deferredRequest();
  /** @param {Request} request */
  const offlineRequestFailureListener = (request) => {
    const url = new URL(request.url());

    if (url.pathname.endsWith("/events") && url.searchParams.get("root") === unstartedRoot)
      disconnectedEventSource.resolve(request);
  };

  chromiumEntry.page.on("requestfailed", offlineRequestFailureListener);
  const unstartedControlRequestCut = chromiumEntry.control.requests.length;

  await chromiumEntry.page.context().setOffline(true);
  const disconnectedRequest = await disconnectedEventSource.promise;

  assert.ok(new URL(disconnectedRequest.url()).pathname.endsWith("/events"));
  chromiumEntry.page.off("requestfailed", offlineRequestFailureListener);

  const witnessV4 = witnessStates.map((witness) => {
    const rowCut = witness.entry.control.rows.length;
    const row = witness.entry.control.waitFor(
      (candidate) =>
        witness.entry.control.rows.indexOf(candidate) >= rowCut &&
        candidate.observation.root === witness.root &&
        candidate.observation.kind === "offer-result" &&
        candidate.observation.decision === "installed" &&
        JSON.stringify(candidate.observation.base) === JSON.stringify(witness.publication),
    );

    return { ...witness, rowCut, row };
  });

  await writeFile(routePath, beforeCommitCandidatePageSource);
  const witnessV4Rows = await Promise.all(
    witnessV4.map(async (witness) => {
      const row = await witness.row;

      assertAcknowledged(row);
      assert.deepEqual(row.observation.base, witness.publication);
      await witness.entry.page.waitForFunction(
        () => document.querySelector("#effect-log")?.textContent?.endsWith("setup:4,") === true,
      );
      return { ...witness, row };
    }),
  );

  const witnessV5 = witnessV4Rows.map((witness) => {
    const rowCut = witness.entry.control.rows.length;
    const row = witness.entry.control.waitFor(
      (candidate) =>
        witness.entry.control.rows.indexOf(candidate) >= rowCut &&
        candidate.observation.root === witness.root &&
        candidate.observation.kind === "offer-result" &&
        candidate.observation.decision === "installed" &&
        JSON.stringify(candidate.observation.base) ===
          JSON.stringify(witness.row.observation.installedPublication),
    );

    return { ...witness, rowCut, nextRow: row };
  });

  await writeFile(routePath, beforeCommitSupersedingPageSource);
  const witnessV5Rows = await Promise.all(
    witnessV5.map(async (witness) => {
      const row = await witness.nextRow;

      assertAcknowledged(row);
      assert.deepEqual(row.observation.base, witness.row.observation.installedPublication);
      await witness.entry.page.waitForFunction(
        () => document.querySelector("#effect-log")?.textContent?.endsWith("setup:5,") === true,
      );
      return { ...witness, nextRow: row };
    }),
  );

  assert.equal(witnessV4Rows.length, 2);
  assert.equal(witnessV5Rows.length, 2);
  const [firstWitnessV4, secondWitnessV4] = witnessV4Rows;
  const [firstWitnessV5, secondWitnessV5] = witnessV5Rows;

  assert.ok(firstWitnessV4 && secondWitnessV4 && firstWitnessV5 && secondWitnessV5);
  assert.deepEqual(
    firstWitnessV4.row.observation.installedPublication,
    secondWitnessV4.row.observation.installedPublication,
  );
  assert.deepEqual(
    firstWitnessV5.nextRow.observation.installedPublication,
    secondWitnessV5.nextRow.observation.installedPublication,
  );

  const unstartedDocumentRelease = deferred();
  const unstartedDocumentHeld = deferred();
  const unstartedNavigation = chromiumEntry.page.waitForRequest(documentRequestMatches);
  /** @param {import("playwright").Route} route */
  const unstartedDocumentHandler = async (route) => {
    if (route.request().isNavigationRequest()) {
      unstartedDocumentHeld.resolve();
      await unstartedDocumentRelease.promise;
      await route.continue();
      await chromiumEntry.page.unroute(isApplicationDocument, unstartedDocumentHandler);
    } else {
      await route.continue();
    }
  };

  releaseWaiters.push(() => unstartedDocumentRelease.resolve());
  await chromiumEntry.page.route(isApplicationDocument, unstartedDocumentHandler);

  const unstartedEventStart = eventSourceObserver.eventSourceRows.length;
  const unstartedResynchronize = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      eventSourceObserver.eventSourceRows.indexOf(row) >= unstartedEventStart &&
      row.message.root === unstartedRoot &&
      row.message.kind === "resynchronize" &&
      row.message.connection !== unstartedOldConnection,
  );
  const unstartedRevoke = eventSourceObserver.waitForEventSourceMessage(
    (row) =>
      eventSourceObserver.eventSourceRows.indexOf(row) >= unstartedEventStart &&
      row.message.root === unstartedRoot &&
      row.message.kind === "revoke",
  );

  await chromiumEntry.page.context().setOffline(false);
  const [unstartedResynchronizeRow, unstartedRevokeRow] = await Promise.all([
    unstartedResynchronize,
    unstartedRevoke,
  ]);

  assert.ok(
    eventSourceObserver.eventSourceRows.indexOf(unstartedResynchronizeRow) <
      eventSourceObserver.eventSourceRows.indexOf(unstartedRevokeRow),
    "The real reconnect sends the current resynchronization before replaying the pending revoke",
  );
  assert.notEqual(unstartedResynchronizeRow.message.connection, unstartedOldConnection);
  assert.equal(unstartedResynchronizeRow.message.connection, unstartedRevokeRow.message.connection);
  assert.equal(unstartedRevokeRow.message.root, unstartedRoot);
  assert.deepEqual(
    unstartedResynchronizeRow.message.current,
    firstWitnessV5.nextRow.observation.installedPublication,
  );
  assert.deepEqual(unstartedRevokeRow.message.base, unstartedAcceptedPublication);
  assert.deepEqual(
    unstartedRevokeRow.message.candidate,
    firstWitnessV4.row.observation.installedPublication,
  );

  if (
    typeof unstartedRevokeRow.message.fence !== "number" ||
    !Number.isSafeInteger(unstartedRevokeRow.message.fence) ||
    unstartedRevokeRow.message.fence <= 0
  )
    throw new Error("The real unstarted revoke must carry its positive fence");

  const unstartedOriginalResult = await chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === unstartedRoot &&
      row.observation.kind === "offer-result" &&
      row.observation.offer === unstartedRevokeRow.message.offer &&
      row.observation.decision === "will-not-install" &&
      !Object.prototype.hasOwnProperty.call(row.observation, "fence"),
  );

  assertAcknowledged(unstartedOriginalResult);
  assert.deepEqual(unstartedOriginalResult.observation.base, unstartedAcceptedPublication);
  assert.deepEqual(
    unstartedOriginalResult.observation.installedPublication,
    unstartedAcceptedPublication,
  );
  const unstartedFencedResult = await chromiumEntry.control.waitFor(
    (row) =>
      row.observation.root === unstartedRoot &&
      row.observation.kind === "offer-result" &&
      row.observation.offer === unstartedOriginalResult.observation.offer &&
      row.observation.fence === unstartedRevokeRow.message.fence,
  );

  assertExactFencedResultPair(
    unstartedOriginalResult,
    unstartedFencedResult,
    unstartedRevokeRow,
    "will-not-install",
  );
  assertActualControlFifo(chromiumEntry.control, unstartedOriginalResult, unstartedFencedResult);

  const unstartedRows = chromiumEntry.control.requests.slice(unstartedControlRequestCut);

  assert.deepEqual(
    unstartedRows.filter(
      (row) =>
        row.observation.root === unstartedRoot &&
        row.observation.kind === "import-started" &&
        row.observation.assetAttemptId === unstartedRevokeRow.message.offer,
    ),
    [],
    "The revoked offline offer never started a candidate import",
  );
  assert.deepEqual(
    eventSourceObserver.eventSourceRows.filter((row) => {
      const offered =
        row.message.type === "style-revision" && isRecord(row.message.hotUpdate)
          ? row.message.hotUpdate
          : row.message;

      return (
        offered.root === unstartedRoot &&
        offered.offer === unstartedRevokeRow.message.offer &&
        (offered.kind === "candidate" || offered.kind === "reload-only")
      );
    }),
    [],
    "The offline root received no candidate frame for the permanently cut offer",
  );
  assert.deepEqual(
    unstartedRows.filter((row) => {
      const membership = row.observation.membership;

      return (
        row.observation.root === unstartedRoot &&
        (row.observation.kind === "owner-register" ||
          row.observation.kind === "owner-membership") &&
        isRecord(membership) &&
        membership.kind === "offer" &&
        membership.offer === unstartedRevokeRow.message.offer
      );
    }),
    [],
    "The revoked offline offer acquired no candidate Owner membership",
  );

  await unstartedNavigation;
  await unstartedDocumentHeld.promise;
  assert.deepEqual(
    await readRevocationPageState(chromiumEntry.page),
    {
      sameDocument: true,
      sameTimeOrigin: true,
      sameHtml: true,
      samePage: true,
      sameCount: true,
      sameEffects: true,
      count: unstartedPageState.count,
      effects: unstartedPageState.effects,
    },
    "The current v7 page and its effects remain alive until the genuine unstarted result is acknowledged",
  );
  assert.deepEqual(chromiumEntry.control.failures, []);
  const unstartedBootstrapRowCut = chromiumEntry.control.rows.length;
  const unstartedNextRootPromise = chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= unstartedBootstrapRowCut &&
      row.observation.kind === "root-mounted" &&
      row.observation.root !== unstartedRoot,
  );

  unstartedDocumentRelease.resolve();
  const unstartedNextRoot = await unstartedNextRootPromise;

  assertAcknowledged(unstartedNextRoot);
  await chromiumEntry.page.waitForFunction(
    () => document.querySelector("#effect-log")?.textContent === "setup:5,",
  );
  for (const witness of witnessV5Rows) assert.deepEqual(witness.entry.control.failures, []);
  chromiumEntry.page.off("requestfailed", offlineRequestFailureListener);

  assert.equal(typeof changedQueryPageSource, "string");
  const changedRoot = unstartedNextRoot.observation.root;
  const changedPublication = unstartedNextRoot.observation.installedPublication;
  const changedInitializationContent = await chromiumEntry.page
    .locator('meta[name="hesperia-development-initialization"]')
    .getAttribute("content");

  assert.ok(changedInitializationContent);
  const changedInitialization = JSON.parse(changedInitializationContent);

  assert.equal(changedInitialization.kind, "compatible");
  assert.equal(changedInitialization.root, changedRoot);
  assert.deepEqual(changedInitialization.publication, changedPublication);
  const unchangedPageQuery = pageQueryEvidence(changedInitialization.facts);
  const changedTimeOrigin = await chromiumEntry.page.evaluate(() => performance.timeOrigin);
  const retiredDocument = await eventSourceObserver.watchMainDocumentRetirement();

  assert.equal(retiredDocument.identity.root, changedRoot);
  assert.equal(retiredDocument.identity.timeOrigin, changedTimeOrigin);
  await chromiumEntry.page.locator("#count").click();
  assert.equal(await chromiumEntry.page.locator("#count").textContent(), "5");
  const changedControlCut = chromiumEntry.control.rows.length;
  const changedRequestCut = chromiumEntry.control.requests.length;
  const changedEventCut = eventSourceObserver.eventSourceRows.length;
  const changedOfferPromise = eventSourceObserver.waitForEventSourceMessage((row) => {
    const offered =
      row.message.type === "style-revision" && isRecord(row.message.hotUpdate)
        ? row.message.hotUpdate
        : row.message;

    return (
      eventSourceObserver.eventSourceRows.indexOf(row) >= changedEventCut &&
      offered.root === changedRoot &&
      (offered.kind === "candidate" || offered.kind === "reload-only") &&
      JSON.stringify(offered.base) === JSON.stringify(changedPublication)
    );
  });
  const changedNavigation = chromiumEntry.page.waitForRequest(documentRequestMatches);
  const changedNextRoot = chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= changedControlCut &&
      row.observation.kind === "root-mounted" &&
      row.observation.root !== changedRoot,
  );

  await writeFile(routePath, changedQueryPageSource);
  const changedEvent = await changedOfferPromise;
  const changedOffer =
    changedEvent.message.type === "style-revision" && isRecord(changedEvent.message.hotUpdate)
      ? changedEvent.message.hotUpdate
      : changedEvent.message;

  if (changedOffer.kind === "reload-only")
    throw new Error(
      "The changed query was refused before candidate issuance; no opaque pair was compared",
    );

  assert.equal(changedOffer.kind, "candidate");
  const changedPageQuery = pageQueryEvidence(changedOffer.facts);

  assert.equal(changedPageQuery.routeId, unchangedPageQuery.routeId);
  assert.equal(changedPageQuery.preservation, unchangedPageQuery.preservation);
  assert.notDeepEqual(changedPageQuery.mappedType, unchangedPageQuery.mappedType);
  const { decodeDevelopmentFacts, decodeDevelopmentUpdate } = await import(
    pathToFileURL(join(runtimePackageRoot, "dist/development/runtime/update-protocol.js")).href
  );
  const { compareUpdateFacts } = await import(
    pathToFileURL(join(runtimePackageRoot, "dist/development/runtime/compatible-facts.js")).href
  );
  const acceptedFacts = decodeDevelopmentFacts(changedInitialization.facts);
  const decodedOffer = decodeDevelopmentUpdate(changedOffer);

  assert.ok(acceptedFacts && decodedOffer?.kind === "candidate");
  const changedComparison = compareUpdateFacts(
    acceptedFacts,
    decodedOffer.facts,
    decodedOffer.confinement,
  );

  assert.equal(changedComparison.kind, "reload");
  assert.ok(changedComparison.categories.includes("unknown"));
  assert.ok(
    changedComparison.reasons.includes(
      "Component prop evidence is unproved: Unchanged type inputs differ",
    ),
  );
  const changedResult = await chromiumEntry.control.waitFor(
    (row) =>
      chromiumEntry.control.rows.indexOf(row) >= changedControlCut &&
      row.observation.root === changedRoot &&
      row.observation.kind === "offer-result" &&
      row.observation.offer === changedOffer.offer &&
      row.observation.decision === "will-not-install",
  );

  assertAcknowledged(changedResult);
  assert.deepEqual(changedResult.observation.base, changedOffer.base);
  assert.deepEqual(changedResult.observation.candidate, changedOffer.candidate);
  const [changedDocument, changedMounted, oldContextRetirement] = await Promise.all([
    changedNavigation,
    changedNextRoot,
    retiredDocument.retired,
  ]);

  assert.equal(changedDocument.isNavigationRequest(), true);
  assertAcknowledged(changedMounted);
  assert.notEqual(changedMounted.observation.root, changedRoot);
  assert.equal(oldContextRetirement.contextId, retiredDocument.contextId);
  assert.deepEqual(
    chromiumEntry.control.requests
      .slice(changedRequestCut)
      .filter(
        (row) =>
          row.observation.root === changedRoot &&
          row.observation.kind === "import-started" &&
          row.observation.assetAttemptId === changedOffer.offer,
      ),
    [],
    "The rejected offer must start no candidate import before the old document context retires",
  );
  assert.notEqual(
    await chromiumEntry.page.evaluate(() => performance.timeOrigin),
    changedTimeOrigin,
  );
  await chromiumEntry.page.waitForFunction(
    () => document.querySelector("#count")?.textContent === "0",
  );

  assert.equal(
    chromiumSuppressionProofCompleted,
    true,
    "Chromium completed the nested source-suppression observation",
  );
  console.log("chromium nested Owner source suppression phases verified");
  console.log(
    "chromium V6 before-commit revoke and after-commit queued fence acknowledgements verified",
  );
} catch (error) {
  primaryFailure = error;
  hasPrimaryFailure = true;
} finally {
  for (const release of releaseWaiters) release();

  for (const observer of suppressionObservers) {
    try {
      await observer.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  const browserResults = await Promise.allSettled(browsers.map((browser) => browser.close()));

  for (const result of browserResults) {
    if (result.status === "rejected") cleanupFailures.push(result.reason);
  }
}

if (cleanupFailures.length > 0) {
  if (hasPrimaryFailure) cleanupFailures.unshift(primaryFailure);
  throw new AggregateError(cleanupFailures, "Browser driver and owned CDP cleanup failed");
}

if (hasPrimaryFailure) throw primaryFailure;

/** @param {Page} page @param {string} packageRootInput */
async function createChromiumSuppressionObserver(page, packageRootInput) {
  const packageRoot = resolve(packageRootInput);
  const driverDirectory = dirname(fileURLToPath(import.meta.url));
  const expectedPackageRoot = resolve(driverDirectory, "../../../../packages/hesperia");

  assert.equal(
    packageRoot,
    expectedPackageRoot,
    "The Runtime input must come from this checked-out Hesperia package",
  );
  const packageManifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));

  assert.equal(packageManifest.name, "hesperia");
  assert.equal(
    packageManifest.exports?.["./runtime"]?.development?.import,
    "./dist/development/runtime/index.js",
    "The selected development Runtime entry must match the package export",
  );
  const expectedInputs = {
    retention: await readFile(
      join(packageRoot, "dist/development/runtime/development-retention.js"),
      "utf8",
    ),
    dom: await readFile(join(packageRoot, "dist/development/runtime/dom.js"), "utf8"),
    components: await readFile(join(packageRoot, "dist/development/runtime/components.js"), "utf8"),
  };
  const traceMapping = await import("@jridgewell/trace-mapping");
  const session = await page.context().newCDPSession(page);
  /** @type {EventSourceMessageRow[]} */
  const eventSourceRows = [];
  /** @type {Array<{ predicate: (row: EventSourceMessageRow) => boolean, resolve: (row: EventSourceMessageRow) => void }>} */
  const eventSourceWaiters = [];
  /** @type {Set<() => void>} */
  const documentRetirementCleanups = new Set();
  const scriptRows = new Map();
  const mappedScriptCache = new Map();
  const scriptResponses = new Map();
  const responseTasks = new Set();
  const responseFailures = [];
  const sourceDiagnostics = [];
  const pauseTasks = new Set();
  const pauseRows = [];
  const pendingDomEvents = [];
  const functionBreakpoints = new Map();
  const breakpointIds = new Set();
  const retainedHolders = [];
  const targetRows = [];
  let mainFrameId;
  let mainExecutionContextId;
  let armedExecutionContextId;
  let contextInvalid = false;
  let armed = false;
  let closed = false;
  let suppressionRetired = false;
  const pauseFailures = [];
  let activePause;
  let domBreakpointId;
  let runtimeBreakpointId;
  let continuationBreakpointId;
  let pageModules;
  let runtimeModules;
  let initialAttemptIdForProof;
  let candidateAttemptIdForProof;
  let controlRowsForProof;
  let unknownScopeHolder;
  let nestedKnownScopeHolder;
  let retainedScopeHolder;
  let postPopProof;
  let unknownContinuationObserved = false;
  const objectGroup = "hxc-chromium-suppression-proof";
  const pauseListener = (params) => {
    const pause = { token: {}, resumePromise: undefined };

    activePause = pause;
    const work = closed ? resumePause(pause) : inspectPause(params, pause);
    const task = Promise.resolve(work)
      .catch((error) => {
        pauseFailures.push(error);
      })
      .finally(() => {
        pauseTasks.delete(task);
      });

    pauseTasks.add(task);
  };
  const scriptListener = (params) => {
    scriptRows.set(params.scriptId, { ...params });
  };
  const contextCreatedListener = (params) => {
    const context = params.context;

    if (context.auxData?.frameId === mainFrameId && context.auxData?.isDefault === true)
      mainExecutionContextId = context.id;
  };
  const contextDestroyedListener = (params) => {
    if (armed && params.executionContextId === armedExecutionContextId) contextInvalid = true;
  };
  const contextsClearedListener = () => {
    if (armed) contextInvalid = true;
    mainExecutionContextId = undefined;
  };
  const responseListener = (response) => {
    if (closed || response.request().resourceType() !== "script") return;
    const url = response.url();
    const task = response
      .body()
      .then((bytes) => {
        const rows = scriptResponses.get(url) ?? [];

        rows.push({ bytes: new Uint8Array(bytes), status: response.status() });
        scriptResponses.set(url, rows);
      })
      .catch((error) => {
        responseFailures.push({ url, error });
        sourceDiagnostics.push({ url, error });
      })
      .finally(() => {
        responseTasks.delete(task);
      });

    responseTasks.add(task);
  };
  /** @param {{ requestId: string, timestamp: number, eventName: string, eventId: string, data: string }} params */
  const eventSourceMessageListener = (params) => {
    let value;

    try {
      value = JSON.parse(params.data);
    } catch {
      return;
    }

    if (!isRecord(value)) return;
    const row = {
      requestId: params.requestId,
      timestamp: params.timestamp,
      eventName: params.eventName,
      eventId: params.eventId,
      data: params.data,
      message: value,
    };

    eventSourceRows.push(row);

    for (const waiter of eventSourceWaiters.slice()) {
      if (!waiter.predicate(row)) continue;
      const index = eventSourceWaiters.indexOf(waiter);

      if (index >= 0) eventSourceWaiters.splice(index, 1);
      waiter.resolve(row);
    }
  };

  /** @param {(row: EventSourceMessageRow) => boolean} predicate @returns {Promise<EventSourceMessageRow>} */
  function waitForEventSourceMessage(predicate) {
    const existing = eventSourceRows.find(predicate);

    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => eventSourceWaiters.push({ predicate, resolve }));
  }

  session.on("Debugger.paused", pauseListener);
  session.on("Debugger.scriptParsed", scriptListener);
  session.on("Network.eventSourceMessageReceived", eventSourceMessageListener);
  session.on("Runtime.executionContextCreated", contextCreatedListener);
  session.on("Runtime.executionContextDestroyed", contextDestroyedListener);
  session.on("Runtime.executionContextsCleared", contextsClearedListener);
  page.on("response", responseListener);

  try {
    await session.send("Network.enable");
    await session.send("Page.enable");
    const tree = await session.send("Page.getFrameTree");

    mainFrameId = tree.frameTree.frame.id;
    await session.send("Runtime.enable");
    await session.send("Debugger.enable");
    return {
      arm,
      finish,
      retireSuppression,
      close,
      eventSourceRows,
      waitForEventSourceMessage,
      watchMainDocumentRetirement,
    };
  } catch (error) {
    page.off("response", responseListener);
    session.off("Network.eventSourceMessageReceived", eventSourceMessageListener);
    session.off("Debugger.paused", pauseListener);
    session.off("Debugger.scriptParsed", scriptListener);
    session.off("Runtime.executionContextCreated", contextCreatedListener);
    session.off("Runtime.executionContextDestroyed", contextDestroyedListener);
    session.off("Runtime.executionContextsCleared", contextsClearedListener);

    try {
      await session.detach();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Chromium observer setup and detach failed");
    }

    throw error;
  }

  async function arm(input) {
    if (armed || closed) throw new Error("The Chromium suppression observer is not armable");
    assert.equal(typeof input.initialAttemptId, "string");
    assert.equal(typeof input.candidateAttemptId, "string");
    assert.notEqual(input.initialAttemptId, input.candidateAttemptId);
    initialAttemptIdForProof = input.initialAttemptId;
    candidateAttemptIdForProof = input.candidateAttemptId;
    controlRowsForProof = input.controlRows;
    await settleScriptResponses();
    armedExecutionContextId = mainExecutionContextId;
    assert.equal(
      typeof armedExecutionContextId,
      "number",
      "The recovered document needs its actual default execution context",
    );
    const mainFrame = await session.send("Page.getFrameTree");

    assert.equal(
      mainFrame.frameTree.frame.id,
      mainFrameId,
      "The original main frame must remain current",
    );
    const actualScripts = await readMainFrameScripts();

    pageModules = selectPageModules(
      actualScripts,
      input.initialAttemptId,
      input.candidateAttemptId,
    );
    runtimeModules = selectRuntimeModules(actualScripts);
    const domBreakpoint = await setSourceBreakpoint(
      runtimeModules.dom,
      expectedInputs.dom,
      "if (currentHandler) invokeDevelopmentOwnerFunction(owner, currentHandler, node, [event]);",
    );
    const runtimeBreakpoint = await setSourceBreakpoint(
      runtimeModules.retention,
      expectedInputs.retention,
      "return nativeReflectApply(actualCallable, actualReceiver, Array.from(actualArguments))",
    );
    const continuationBreakpoint = await setSourceBreakpoint(
      pageModules.v2,
      inputPageSource("v2"),
      "detail.client.effect(() => {",
    );

    domBreakpointId = domBreakpoint.breakpointId;
    runtimeBreakpointId = runtimeBreakpoint.breakpointId;
    continuationBreakpointId = continuationBreakpoint.breakpointId;

    for (const id of [domBreakpointId, runtimeBreakpointId, continuationBreakpointId])
      breakpointIds.add(id);

    armed = true;
  }

  async function finish() {
    if (!armed || closed) throw new Error("The Chromium suppression observer was not armed");
    await Promise.all(pauseTasks);
    if (pauseFailures.length === 1) throw pauseFailures[0];

    if (pauseFailures.length > 1)
      throw new AggregateError([...pauseFailures], "Chromium pause inspections or resumes failed");

    assert.equal(
      contextInvalid,
      false,
      "The armed default execution context must survive through post-pop inspection",
    );
    assert.equal(mainExecutionContextId, armedExecutionContextId);
    assert.deepEqual(
      targetRows.map((row) => row.kind),
      ["retained", "unknown", "count"],
    );
    assert.deepEqual(
      pauseRows.map((row) => row.kind),
      ["retained", "unknown", "count"],
    );
    assert.equal(pendingDomEvents.length, 0);
    assert.equal(functionBreakpoints.size, 0);
    assert.equal(retainedHolders.filter((row) => row.kind === "reader" && !row.matched).length, 0);
    assert.equal(targetRows[0].suppressed, false);
    assert.equal(targetRows[1].suppressed, true);
    assert.equal(targetRows[2].suppressed, false);
    assert.equal(targetRows[0].scopeAssetAttemptId, initialAttemptIdForProof);
    assert.equal(targetRows[1].scopeAssetAttemptId, undefined);
    assert.equal(targetRows[2].scopeAssetAttemptId, candidateAttemptIdForProof);
    assert.deepEqual(
      targetRows.map((row) => row.sourceVersion),
      ["v2", "v2", "v3"],
    );
    assert.equal(targetRows[0].hasDefinition, true);
    assert.equal(targetRows[0].hasOriginBinding, true);
    assert.equal(targetRows[1].hasDefinition, false);
    assert.equal(targetRows[1].hasOriginBinding, false);
    assert.equal(targetRows[2].hasDefinition, true);
    assert.equal(targetRows[2].hasOriginBinding, true);

    for (const row of targetRows) {
      if (row.sourceAttemptId !== undefined)
        assert.equal(
          row.sourceAttemptId,
          row.sourceVersion === "v2" ? initialAttemptIdForProof : candidateAttemptIdForProof,
        );
    }

    assert.ok(
      unknownContinuationObserved,
      "The actual v2 unknown handler must resume after the nested known callback",
    );
    assert.ok(retainedScopeHolder && unknownScopeHolder && nestedKnownScopeHolder);
    const unknownAfter = JSON.parse(
      await callHolder(
        unknownScopeHolder,
        "function() { return JSON.stringify({ closed: this.scope.closed, suppressed: this.reader(this.owner) }); }",
      ),
    );
    const retainedAfter = JSON.parse(
      await callHolder(
        retainedScopeHolder,
        "function() { return JSON.stringify({ closed: this.scope.closed, suppressed: this.reader(this.owner) }); }",
      ),
    );
    const countAfter = JSON.parse(
      await callHolder(
        nestedKnownScopeHolder,
        "function() { return JSON.stringify({ closed: this.scope.closed, suppressed: this.reader(this.owner) }); }",
      ),
    );

    postPopProof = {
      unknownClosed: unknownAfter.closed,
      unknownSuppressed: unknownAfter.suppressed,
      retainedClosed: retainedAfter.closed,
      retainedSuppressed: retainedAfter.suppressed,
      countClosed: countAfter.closed,
      countSuppressed: countAfter.suppressed,
    };
    assert.equal(postPopProof.unknownClosed, true);
    assert.equal(postPopProof.unknownSuppressed, false);
    assert.equal(postPopProof.retainedClosed, true);
    assert.equal(postPopProof.countClosed, true);
    assert.equal(postPopProof.retainedSuppressed, false);
    assert.equal(postPopProof.countSuppressed, false);
    assert.equal(
      contextInvalid,
      false,
      "The same default context must remain current after remote post-pop inspection",
    );
    assert.deepEqual(
      responseFailures.filter((row) => isSelectedScriptUrl(row.url)),
      [],
    );
  }

  async function watchMainDocumentRetirement() {
    const contextId = mainExecutionContextId;

    assert.ok(
      typeof contextId === "number",
      "The live main document must have an observed default context",
    );
    let cleanup = () => {};
    /** @type {Promise<{ contextId: number, kind: "destroyed" | "cleared" }>} */
    const retired = new Promise((resolve) => {
      /** @param {"destroyed" | "cleared"} kind */
      const finish = (kind) => {
        cleanup();
        resolve({ contextId, kind });
      };
      /** @param {{ executionContextId: number }} event */
      const destroyed = (event) => {
        if (event.executionContextId === contextId) finish("destroyed");
      };
      const cleared = () => finish("cleared");

      cleanup = () => {
        session.off("Runtime.executionContextDestroyed", destroyed);
        session.off("Runtime.executionContextsCleared", cleared);
        documentRetirementCleanups.delete(cleanup);
      };
      documentRetirementCleanups.add(cleanup);
      session.on("Runtime.executionContextDestroyed", destroyed);
      session.on("Runtime.executionContextsCleared", cleared);
    });

    try {
      const read = await session.send("Runtime.evaluate", {
        contextId,
        expression: `JSON.stringify({root: JSON.parse(document.querySelector('meta[name="hesperia-development-initialization"]').content).root, timeOrigin: performance.timeOrigin})`,
        returnByValue: true,
      });

      assert.equal(read.exceptionDetails, undefined);
      assert.equal(typeof read.result.value, "string");
      assert.equal(
        mainExecutionContextId,
        contextId,
        "The observed main context must remain current while armed",
      );
      const identity = JSON.parse(read.result.value);

      return { contextId, identity, retired };
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  async function retireSuppression() {
    if (suppressionRetired || closed) return;
    const errors = [];

    try {
      await session.send("Debugger.setBreakpointsActive", { active: false });
    } catch (error) {
      errors.push(error);
    }

    if (activePause) {
      try {
        await resumePause(activePause);
      } catch (error) {
        errors.push(error);
      }
    }

    /** @type {string[]} */
    const breakpointsToRetry = [];

    for (const id of breakpointIds) {
      try {
        await session.send("Debugger.removeBreakpoint", { breakpointId: id });
      } catch (error) {
        errors.push(error);
        breakpointsToRetry.push(id);
      }
    }

    breakpointIds.clear();
    for (const id of breakpointsToRetry) breakpointIds.add(id);
    functionBreakpoints.clear();
    pendingDomEvents.length = 0;
    page.off("response", responseListener);
    session.off("Debugger.paused", pauseListener);
    session.off("Debugger.scriptParsed", scriptListener);
    while (responseTasks.size > 0) await Promise.all(responseTasks);
    armed = false;
    suppressionRetired = true;

    if (errors.length > 0)
      throw new AggregateError(errors, "Chromium suppression instrumentation retirement failed");
  }

  async function close() {
    if (closed) return;
    closed = true;
    page.off("response", responseListener);
    session.off("Network.eventSourceMessageReceived", eventSourceMessageListener);
    for (const cleanup of documentRetirementCleanups) cleanup();
    const errors = [];

    try {
      await session.send("Debugger.setBreakpointsActive", { active: false });
    } catch (error) {
      errors.push(error);
    }

    if (activePause) {
      try {
        await resumePause(activePause);
      } catch (error) {
        errors.push(error);
      }
    }

    while (pauseTasks.size > 0) {
      const currentTasks = [...pauseTasks];

      await Promise.all(currentTasks);

      if (activePause) {
        try {
          await resumePause(activePause);
        } catch (error) {
          errors.push(error);
        }
      }
    }

    for (const id of breakpointIds) {
      try {
        await session.send("Debugger.removeBreakpoint", { breakpointId: id });
      } catch (error) {
        errors.push(error);
      }
    }

    breakpointIds.clear();
    while (responseTasks.size > 0) await Promise.all(responseTasks);
    session.off("Debugger.paused", pauseListener);
    session.off("Debugger.scriptParsed", scriptListener);
    session.off("Runtime.executionContextCreated", contextCreatedListener);
    session.off("Runtime.executionContextDestroyed", contextDestroyedListener);
    session.off("Runtime.executionContextsCleared", contextsClearedListener);

    try {
      await session.send("Runtime.releaseObjectGroup", { objectGroup });
    } catch (error) {
      errors.push(error);
    }

    try {
      await session.detach();
    } catch (error) {
      errors.push(error);
    }

    errors.push(...pauseFailures);

    if (errors.length > 0)
      throw new AggregateError(errors, "Chromium suppression observation cleanup failed");
  }

  async function inspectPause(params, pause) {
    let inspectionError;
    let inspectionFailed = false;
    let resumeError;
    let resumeFailed = false;

    try {
      try {
        if (contextInvalid) throw new Error("The armed default execution context was destroyed");
        const hits = params.hitBreakpoints ?? [];

        if (domBreakpointId && hits.includes(domBreakpointId)) await inspectDomSelection(params);
        else if (runtimeBreakpointId && hits.includes(runtimeBreakpointId))
          await inspectRuntimeScope(params);
        else if (continuationBreakpointId && hits.includes(continuationBreakpointId))
          await inspectUnknownContinuation(params);
        else {
          const functionBreakpointId = hits.find((id) => functionBreakpoints.has(id));

          if (functionBreakpointId) await inspectFunctionCall(params, functionBreakpointId);
          else
            throw new Error("A Chromium pause did not match an owned source-qualified breakpoint");
        }
      } catch (error) {
        inspectionFailed = true;
        inspectionError = error;
      }
    } finally {
      try {
        await resumePause(pause);
      } catch (error) {
        resumeFailed = true;
        resumeError = error;
      }
    }

    if (inspectionFailed && resumeFailed)
      pauseFailures.push(
        new AggregateError(
          [inspectionError, resumeError],
          "Chromium inspection and resume both failed",
        ),
      );
    else if (inspectionFailed) pauseFailures.push(inspectionError);
    else if (resumeFailed) pauseFailures.push(resumeError);
  }

  async function resumePause(pause) {
    if (pause.resumePromise) return pause.resumePromise;
    if (activePause !== pause) return;
    pause.resumePromise = session.send("Debugger.resume").finally(() => {
      if (activePause === pause) activePause = undefined;
    });
    return pause.resumePromise;
  }

  async function inspectDomSelection(params) {
    const frame = params.callFrames[0];

    assert.ok(frame);
    const info = await evaluateByValue(
      frame.callFrameId,
      "JSON.stringify({ nodeId: node.id, eventType: event.type, shiftKey: event.shiftKey === true, detailShiftKey: event.detail?.shiftKey === true })",
    );
    const values = JSON.parse(info);

    if (!["retained", "unknown", "count"].includes(values.nodeId)) return;
    assert.equal(values.eventType, "click");
    if (values.nodeId === "retained") assert.equal(values.shiftKey, true);
    if (values.nodeId === "unknown") assert.equal(values.detailShiftKey, true);
    if (values.nodeId === "count") assert.equal(values.shiftKey, false);
    const holder = await evaluateObject(
      frame.callFrameId,
      "({ owner, node, event, currentHandler })",
    );
    const handler = await evaluateObject(frame.callFrameId, "currentHandler");

    assert.equal(handler.type, "function");
    assert.equal(typeof handler.objectId, "string");
    await matchReaderScope(holder, values);

    if (values.nodeId === "count" && unknownScopeHolder) {
      const restored = await callHolder(
        unknownScopeHolder,
        "function() { return this.reader(this.owner); }",
      );

      assert.equal(
        restored,
        true,
        "The nested reader scope must unwind before the real count handler is invoked",
      );
    }

    const call = await session.send("Debugger.setBreakpointOnFunctionCall", {
      objectId: handler.objectId,
    });

    breakpointIds.add(call.breakpointId);
    functionBreakpoints.set(call.breakpointId, {
      kind: values.nodeId,
      domHolder: holder,
      handler,
      values,
    });
    pendingDomEvents.push({
      kind: values.nodeId,
      domHolder: holder,
      handler,
      values,
      callBreakpointId: call.breakpointId,
    });
  }

  async function matchReaderScope(domHolder, values) {
    const candidates = retainedHolders.filter(
      (row) => row.kind === "reader" && !row.matched && row.nodeId === values.nodeId,
    );

    assert.equal(
      candidates.length,
      1,
      "Each actual event read must have one distinct compatibleReader scope",
    );
    const candidate = candidates[0];
    const relationJson = await callHolder(
      candidate.holder,
      "function(other) { return JSON.stringify({ sameOwner: this.owner === other.owner, sameNodeContext: this.eventContext.node === other.node, sameEvent: this.eventContext.event === other.event, readerReceiverIsNotNode: this.receiver !== other.node, noArguments: this.args.length === 0 }); }",
      [domHolder.objectId],
    );

    assert.deepEqual(JSON.parse(relationJson), {
      sameOwner: true,
      sameNodeContext: true,
      sameEvent: true,
      readerReceiverIsNotNode: true,
      noArguments: true,
    });
    candidate.matched = true;
  }

  async function inspectRuntimeScope(params) {
    const frame = params.callFrames[0];

    assert.ok(frame);
    const holder = await evaluateObject(
      frame.callFrameId,
      "({ scope, owner: scope.actualOwner, callable: actualCallable, scopeCallable: scope.actualCallable, receiver: actualReceiver, args: actualArguments, definition: scope.definition, originBinding: scope.originBinding, reader: isDevelopmentOwnerSourceSuppressed })",
    );
    const detailsJson = await callHolder(
      holder,
      "function() { return JSON.stringify({ suppressed: this.scope.sourceSuppressed, closed: this.scope.closed, callableMatches: this.callable === this.scopeCallable, hasDefinition: !!this.definition, definitionMatches: this.definition === this.scope.definition, hasOriginBinding: !!this.originBinding, originMatches: this.originBinding === this.scope.originBinding, assetAttemptId: this.scope.assetAttemptId }); }",
    );
    const details = JSON.parse(detailsJson);

    assert.equal(details.closed, false);
    assert.equal(
      details.callableMatches,
      true,
      "The native apply parameter must be the callable stored in the actual Runtime scope",
    );
    const dom = pendingDomEvents.pop();

    if (!dom) {
      await inspectReaderScope(params, holder, details);
      return;
    }

    const relationJson = await callHolder(
      holder,
      "function(other) { return JSON.stringify({ sameOwner: this.owner === other.owner, sameCallable: this.callable === other.currentHandler && this.callable === this.scopeCallable, sameReceiver: this.receiver === other.node, sameEvent: this.args[0] === other.event }); }",
      [dom.domHolder.objectId],
    );
    const relation = JSON.parse(relationJson);

    assert.deepEqual(relation, {
      sameOwner: true,
      sameCallable: true,
      sameReceiver: true,
      sameEvent: true,
    });
    const activeSuppression = await callHolder(
      holder,
      "function() { return this.reader(this.owner); }",
    );

    assert.equal(activeSuppression, details.suppressed);
    const call = functionBreakpoints.get(dom.callBreakpointId);

    assert.ok(call);
    call.scopeHolder = holder;
    call.expectedPageSource = dom.kind === "count" ? inputPageSource("v3") : inputPageSource("v2");
    call.scopeAssetAttemptId = details.assetAttemptId;
    call.expectedSourceAttemptId =
      dom.kind === "count" ? candidateAttemptIdForProof : initialAttemptIdForProof;
    call.sourceRange = sourceRangeForEventHandler(call.expectedPageSource, dom.kind);
    call.suppressed = details.suppressed;
    call.hasDefinition = details.hasDefinition;
    call.hasOriginBinding = details.hasOriginBinding;

    if (dom.kind === "retained") {
      assert.equal(details.suppressed, false);
      assert.equal(details.hasDefinition, true);
      assert.equal(details.definitionMatches, true);
      assert.equal(details.hasOriginBinding, true);
      assert.equal(details.originMatches, true);
      assert.equal(details.assetAttemptId, initialAttemptIdForProof);
      retainedScopeHolder = holder;
    }

    if (dom.kind === "unknown") {
      unknownScopeHolder = holder;
      assert.equal(details.suppressed, true);
      assert.equal(details.hasDefinition, false);
      assert.equal(details.definitionMatches, true);
      assert.equal(details.hasOriginBinding, false);
      assert.equal(details.originMatches, true);
      assert.equal(details.assetAttemptId, undefined);
    }

    if (dom.kind === "count") {
      nestedKnownScopeHolder = holder;
      assert.equal(details.suppressed, false);
      assert.equal(details.hasDefinition, true);
      assert.equal(details.definitionMatches, true);
      assert.equal(details.hasOriginBinding, true);
      assert.equal(details.originMatches, true);
      assert.equal(details.assetAttemptId, candidateAttemptIdForProof);
      assert.ok(unknownScopeHolder);
      const nestedJson = await callHolder(
        unknownScopeHolder,
        "function(other) { return JSON.stringify({ lowerClosed: this.scope.closed, lowerSourceSuppressed: this.scope.sourceSuppressed, nearestSuppressed: this.reader(this.owner), sameOwner: this.owner === other.owner }); }",
        [holder.objectId],
      );
      const nested = JSON.parse(nestedJson);

      assert.deepEqual(nested, {
        lowerClosed: false,
        lowerSourceSuppressed: true,
        nearestSuppressed: false,
        sameOwner: true,
      });
    }

    call.scopeChecked = true;
  }

  async function inspectReaderScope(params, holder, details) {
    const callNeedle = "return invokeDevelopmentOwnerFunction(owner, cell.current, cell, []);";
    const callStart = expectedInputs.components.indexOf(callNeedle);
    const callEnd = callStart + callNeedle.length;
    const scopeStart = expectedInputs.components.lastIndexOf("return () => {", callStart);

    assert.ok(
      callStart >= 0 && scopeStart >= 0,
      "The exact compatibleReader generated closure must exist in the selected Runtime input",
    );
    assert.equal(
      expectedInputs.components.indexOf(callNeedle, callStart + 1),
      -1,
      "The compatibleReader invocation must have one exact source location",
    );

    let readerFrame;

    for (const frame of params.callFrames.slice(1)) {
      if (frame.location.scriptId !== runtimeModules.components.script.scriptId) continue;
      const functionLocation = frame.functionLocation ?? frame.location;
      const functionSource = readFrameSourceLocation(functionLocation, runtimeModules.components);

      if (
        functionSource?.sourceName !== runtimeModules.components.sourceName ||
        functionSource.text !== expectedInputs.components
      )
        continue;

      if (functionSource.offset < scopeStart || functionSource.offset >= callEnd) continue;
      const currentSource = readFrameSourceLocation(frame.location, runtimeModules.components);

      assert.equal(
        currentSource?.sourceName,
        runtimeModules.components.sourceName,
        "The matched compatibleReader frame must retain its exact logical source row",
      );
      assert.equal(
        currentSource.text,
        expectedInputs.components,
        "The matched compatibleReader frame must retain the exact package source bytes",
      );
      assert.ok(
        currentSource.offset >= callStart && currentSource.offset < callEnd,
        "The compatibleReader pause must be at the exact call that invokes its current cell",
      );
      assert.equal(
        readerFrame,
        undefined,
        "Only one exact compatibleReader invocation may own this Runtime scope",
      );
      readerFrame = frame;
    }

    if (!readerFrame) return;

    const selectionNeedle = "currentEventHandler(readCurrent())";
    const selectionStart = expectedInputs.dom.indexOf(selectionNeedle);
    const selectionEnd = selectionStart + selectionNeedle.length;
    const listenerStart = expectedInputs.dom.indexOf("const handler = (event) => {");
    const listenerEnd = expectedInputs.dom.indexOf(
      "node.addEventListener(eventName, handler",
      listenerStart,
    );

    assert.ok(
      selectionStart >= 0 && listenerStart >= 0 && listenerEnd > listenerStart,
      "The selected Runtime DOM input must contain the actual current-reader call inside its native listener",
    );
    assert.equal(
      expectedInputs.dom.indexOf(selectionNeedle, selectionStart + 1),
      -1,
      "The actual current-reader callsite must be unique in the selected Runtime DOM input",
    );

    let domFrame;

    for (const frame of params.callFrames.slice(1)) {
      if (frame.location.scriptId !== runtimeModules.dom.script.scriptId) continue;
      const functionLocation = frame.functionLocation ?? frame.location;
      const functionSource = readFrameSourceLocation(functionLocation, runtimeModules.dom);

      if (
        functionSource?.sourceName !== runtimeModules.dom.sourceName ||
        functionSource.text !== expectedInputs.dom
      )
        continue;

      if (functionSource.offset < listenerStart || functionSource.offset >= listenerEnd) continue;
      const currentSource = readFrameSourceLocation(frame.location, runtimeModules.dom);

      if (
        currentSource?.sourceName !== runtimeModules.dom.sourceName ||
        currentSource.text !== expectedInputs.dom
      )
        continue;

      if (currentSource.offset < selectionStart || currentSource.offset >= selectionEnd) continue;
      domFrame = frame;
      break;
    }

    assert.ok(
      domFrame,
      "The nearest real DOM listener frame must be paused at this compatibleReader's readCurrent callsite",
    );
    const valuesJson = await evaluateByValue(
      domFrame.callFrameId,
      "JSON.stringify({ nodeId: node.id, eventName: event.type })",
    );
    const values = JSON.parse(valuesJson);

    if (!["retained", "unknown", "count"].includes(values.nodeId) || values.eventName !== "click")
      return;

    const eventHolder = await evaluateObject(domFrame.callFrameId, "({ owner, node, event })");
    const attached = await callHolder(
      holder,
      "function(other) { this.eventContext = other; return JSON.stringify({ sameOwner: this.owner === other.owner, readerReceiverIsNotNode: this.receiver !== other.node, noArguments: this.args.length === 0 }); }",
      [eventHolder.objectId],
    );

    assert.deepEqual(JSON.parse(attached), {
      sameOwner: true,
      readerReceiverIsNotNode: true,
      noArguments: true,
    });

    if (values.nodeId === "count" && unknownScopeHolder) {
      const nestedJson = await callHolder(
        unknownScopeHolder,
        "function() { return JSON.stringify({ closed: this.scope.closed, ownSourceSuppressed: this.scope.sourceSuppressed, nearestSuppressed: this.reader(this.owner) }); }",
      );

      assert.deepEqual(
        JSON.parse(nestedJson),
        { closed: false, ownSourceSuppressed: true, nearestSuppressed: false },
        "The exact compatible reader scope temporarily overrides the still-live unknown barrier",
      );
    }

    retainedHolders.push({
      kind: "reader",
      holder,
      eventContext: eventHolder,
      nodeId: values.nodeId,
      matched: false,
      details,
    });
  }

  async function inspectFunctionCall(params, breakpointId) {
    const call = functionBreakpoints.get(breakpointId);

    assert.ok(call);
    const frame = params.callFrames[0];

    assert.ok(frame);
    const location = frame.functionLocation ?? frame.location;
    const source = await resolveFunctionSource(
      location,
      call.expectedSourceAttemptId,
      call.expectedPageSource,
      call.sourceRange,
    );

    call.functionSource = source;
    assert.equal(
      call.scopeChecked,
      true,
      "The event-local function call must follow its authenticated Runtime scope",
    );
    targetRows.push({
      kind: call.kind,
      suppressed: call.suppressed,
      hasDefinition: call.hasDefinition,
      hasOriginBinding: call.hasOriginBinding,
      scopeAssetAttemptId: call.scopeAssetAttemptId,
      sourceVersion: source.version,
      sourceAttemptId: source.attemptId,
    });
    const currentHolderJson = await callHolder(
      call.scopeHolder,
      "function(other) { return JSON.stringify({ sameCallable: this.callable === other.currentHandler, sameOwner: this.owner === other.owner }); }",
      [call.domHolder.objectId],
    );

    assert.deepEqual(JSON.parse(currentHolderJson), { sameCallable: true, sameOwner: true });
    pauseRows.push({
      kind: call.kind,
      sourceVersion: source.version,
      sourceAttemptId: source.attemptId,
    });
    functionBreakpoints.delete(breakpointId);
    await session.send("Debugger.removeBreakpoint", { breakpointId });
    breakpointIds.delete(breakpointId);
  }

  async function inspectUnknownContinuation(params) {
    const frame = params.callFrames[0];

    assert.ok(frame);
    assert.ok(unknownScopeHolder);
    const source = await resolveOriginalPosition(
      frame.location,
      pageModules.v2,
      inputPageSource("v2"),
    );
    const expectedPosition = sourcePosition(inputPageSource("v2"), "detail.client.effect(() => {");

    if (source.attemptId !== undefined) assert.equal(source.attemptId, initialAttemptIdForProof);
    assert.equal(source.line, expectedPosition.line);
    assert.ok(
      source.column >= expectedPosition.column && source.column < expectedPosition.column + 40,
    );
    const stateJson = await callHolder(
      unknownScopeHolder,
      "function() { return JSON.stringify({ closed: this.scope.closed, suppressed: this.reader(this.owner) }); }",
    );

    assert.deepEqual(JSON.parse(stateJson), { closed: false, suppressed: true });
    unknownContinuationObserved = true;
  }

  async function settleScriptResponses() {
    await Promise.all(responseTasks);
  }

  async function readMainFrameScripts() {
    assert.equal(contextInvalid, false);
    const selected = [...scriptRows.values()].filter(
      (row) => row.executionContextId === armedExecutionContextId,
    );
    const loaded = [];
    const sameOrigin = new URL(page.url()).origin;
    const note = (url, kind, error) => sourceDiagnostics.push({ url, kind, error });

    for (const row of selected) {
      if (mappedScriptCache.has(row.scriptId)) {
        loaded.push(mappedScriptCache.get(row.scriptId));
        continue;
      }

      if (typeof row.sourceMapURL !== "string" || typeof row.url !== "string") continue;
      let sourceResult;

      try {
        sourceResult = await session.send("Debugger.getScriptSource", { scriptId: row.scriptId });
      } catch (error) {
        note(row.url, "script-source", error);
        continue;
      }

      const source = sourceResult.scriptSource;

      if (typeof row.hash !== "string") {
        note(
          row.url,
          "script-hash",
          new Error("The actual scriptParsed row has no native hash field"),
        );
        continue;
      }

      const responseRowsForUrl = scriptResponses.get(row.url) ?? [];
      const servedResponse = responseRowsForUrl.find(
        (response) =>
          response.status >= 200 && response.status < 300 && decodeUtf8(response.bytes) === source,
      );

      if (!servedResponse) {
        note(
          row.url,
          "script-response",
          new Error("No successful served script response exactly matches getScriptSource"),
        );
        continue;
      }

      const sourceSha256 = createHash("sha256").update(source, "utf8").digest("hex");
      const servedSha256 = createHash("sha256").update(servedResponse.bytes).digest("hex");

      if (sourceSha256 !== servedSha256) {
        note(
          row.url,
          "script-digest",
          new Error("The parsed UTF-8 source and served script bytes have different digests"),
        );
        continue;
      }

      let mapUrl;

      try {
        mapUrl = new URL(row.sourceMapURL, row.url);
      } catch (error) {
        note(row.url, "map-url", error);
        continue;
      }

      if (
        mapUrl.origin !== sameOrigin ||
        (mapUrl.protocol !== "http:" && mapUrl.protocol !== "https:")
      ) {
        note(
          row.url,
          "map-origin",
          new Error("The linked source map is not a same-origin HTTP response"),
        );
        continue;
      }

      let mapResponse;

      try {
        mapResponse = await page.context().request.get(mapUrl.href);
      } catch (error) {
        note(mapUrl.href, "map-response", error);
        continue;
      }

      if (mapResponse.status() !== 200) {
        note(
          mapUrl.href,
          "map-status",
          new Error("The linked source map returned status " + mapResponse.status()),
        );
        continue;
      }

      let traceMap;

      try {
        const mapValue = JSON.parse(await mapResponse.text());

        traceMap = new traceMapping.TraceMap(mapValue, mapUrl.href);
      } catch (error) {
        note(mapUrl.href, "map-decode", error);
        continue;
      }

      const record = {
        script: row,
        source,
        traceMap,
        mapUrl: mapUrl.href,
        nativeScriptHash: row.hash,
        servedScriptSha256: servedSha256,
        attemptId: undefined,
      };

      mappedScriptCache.set(row.scriptId, record);
      loaded.push(record);
    }

    return loaded;
  }

  function selectPageModules(scripts, initialAttemptId, candidateAttemptId) {
    const v2 = findUniqueMappedSource(
      scripts,
      inputPageSource("v2"),
      initialAttemptId,
      "recovered v2 page",
    );
    const v3 = findUniqueMappedSource(
      scripts,
      inputPageSource("v3"),
      candidateAttemptId,
      "installed v3 page",
    );

    return { v2, v3 };
  }

  function selectRuntimeModules(scripts) {
    return {
      retention: findUniqueMappedSource(
        scripts,
        expectedInputs.retention,
        undefined,
        "selected Runtime retention input",
      ),
      dom: findUniqueMappedSource(
        scripts,
        expectedInputs.dom,
        undefined,
        "selected Runtime DOM input",
      ),
      components: findUniqueMappedSource(
        scripts,
        expectedInputs.components,
        undefined,
        "selected Runtime component input",
      ),
    };
  }

  function findUniqueMappedSource(scripts, expectedText, attemptId, label) {
    const matches = [];

    for (const record of scripts) {
      const sourceIndexes = [];

      for (let index = 0; index < record.traceMap.sources.length; index++) {
        const source = record.traceMap.sources[index];

        if (traceMapping.sourceContentFor(record.traceMap, source) === expectedText)
          sourceIndexes.push(index);
      }

      if (sourceIndexes.length === 0) continue;
      assert.equal(sourceIndexes.length, 1, label + " must have exactly one source-content row");
      const sourceIndex = sourceIndexes[0];
      const sourceName = record.traceMap.resolvedSources[sourceIndex];

      assert.equal(typeof sourceName, "string");
      const actualAttemptId = readAttemptIdForScriptUrl(record.script.url, controlRowsForProof);

      if (attemptId === undefined || actualAttemptId === undefined || actualAttemptId === attemptId)
        matches.push({
          ...record,
          sourceName,
          sourceIndex,
          expectedText,
          attemptId: actualAttemptId,
        });
    }

    if (matches.length !== 1) {
      const cause = new AggregateError(
        sourceDiagnostics.map((row) => row.error),
        label + " source diagnostics",
      );

      throw new Error(
        label +
          " must uniquely match actual served code to the selected authored or package source bytes",
        { cause },
      );
    }

    return matches[0];
  }

  async function setSourceBreakpoint(record, sourceText, needle) {
    assert.equal(record.expectedText, sourceText);
    const original = sourcePosition(sourceText, needle);

    if (record === runtimeModules.retention) {
      const pushOffset = sourceText.indexOf("activeDevelopmentOwnerFactories.push(scope);");
      const applyOffset = sourceText.indexOf(needle);

      assert.ok(
        pushOffset >= 0 && applyOffset > pushOffset,
        "The Runtime breakpoint must follow the exact scope push in source order",
      );
    }

    if (record === runtimeModules.dom) {
      const selectionOffset = sourceText.indexOf(
        "const currentHandler = readCurrent ? currentEventHandler(readCurrent()) : initial?.handler;",
      );
      const invocationOffset = sourceText.indexOf(needle);

      assert.ok(
        selectionOffset >= 0 && invocationOffset > selectionOffset,
        "The DOM breakpoint must follow current-handler selection",
      );
    }

    if (record === pageModules.v2) {
      const nestedClickOffset = sourceText.indexOf(
        'detail.target.parentElement?.querySelector<HTMLButtonElement>("#count")?.click();',
      );
      const continuationOffset = sourceText.indexOf(needle);

      assert.ok(
        nestedClickOffset >= 0 && continuationOffset > nestedClickOffset,
        "The unknown continuation breakpoint must follow the nested click",
      );
    }

    const generated = traceMapping.generatedPositionFor(record.traceMap, {
      source: record.sourceName,
      line: original.line,
      column: original.column,
      bias: traceMapping.GREATEST_LOWER_BOUND,
    });

    assert.equal(typeof generated.line, "number");
    assert.equal(typeof generated.column, "number");
    const location = {
      scriptId: record.script.scriptId,
      lineNumber: generated.line - 1,
      columnNumber: generated.column,
    };
    const possible = await session.send("Debugger.getPossibleBreakpoints", {
      start: location,
      end: { ...location, columnNumber: location.columnNumber + Math.max(1, needle.length) },
      restrictToFunction: false,
    });

    assert.ok(
      possible.locations.some(
        (candidate) =>
          candidate.scriptId === location.scriptId &&
          candidate.lineNumber === location.lineNumber &&
          candidate.columnNumber === location.columnNumber,
      ),
      "The mapped source column must be an actual executable breakpoint boundary",
    );
    const result = await session.send("Debugger.setBreakpoint", { location });

    breakpointIds.add(result.breakpointId);
    assert.equal(result.actualLocation.scriptId, location.scriptId);
    assert.ok(
      possible.locations.some(
        (candidate) =>
          candidate.scriptId === result.actualLocation.scriptId &&
          candidate.lineNumber === result.actualLocation.lineNumber &&
          candidate.columnNumber === result.actualLocation.columnNumber,
      ),
      "The actual breakpoint location must be one of the bounded executable locations",
    );
    const reverse = traceMapping.originalPositionFor(record.traceMap, {
      line: result.actualLocation.lineNumber + 1,
      column: result.actualLocation.columnNumber,
      bias: traceMapping.GREATEST_LOWER_BOUND,
    });

    assert.equal(reverse.source, record.sourceName);
    assert.equal(reverse.line, original.line);
    assert.equal(typeof reverse.column, "number");
    assert.ok(
      reverse.column >= original.column && reverse.column <= original.column + needle.length,
      "The actual breakpoint must reverse-map into the selected source operation",
    );
    return result;
  }

  async function resolveFunctionSource(location, expectedAttemptId, expectedText, expectedRange) {
    const record =
      runtimeModules &&
      [runtimeModules.retention, runtimeModules.dom, pageModules?.v2, pageModules?.v3].find(
        (candidate) => candidate?.script.scriptId === location.scriptId,
      );
    let mapped = record;

    if (!mapped) {
      const all = await readMainFrameScripts();

      mapped = all.find((candidate) => candidate.script.scriptId === location.scriptId);
    }

    assert.ok(mapped, "The function-call frame must have an actual served linked source map");
    const sourceAttemptId = readAttemptIdForScriptUrl(mapped.script.url, controlRowsForProof);

    if (sourceAttemptId !== undefined) assert.equal(sourceAttemptId, expectedAttemptId);
    const original = traceMapping.originalPositionFor(mapped.traceMap, {
      line: location.lineNumber + 1,
      column: location.columnNumber,
      bias: traceMapping.GREATEST_LOWER_BOUND,
    });

    assert.equal(typeof original.source, "string");
    const text = traceMapping.sourceContentFor(mapped.traceMap, original.source);

    assert.equal(
      text,
      expectedText,
      "The actual call frame must map to the selected version source bytes",
    );
    const offset = offsetAt(text, original.line, original.column);

    assert.ok(
      offset >= expectedRange.start && offset < expectedRange.end,
      "The actual call frame must map inside the selected authored callable",
    );
    return {
      text,
      offset,
      line: original.line,
      column: original.column,
      scriptId: location.scriptId,
      attemptId: sourceAttemptId,
      version: expectedText === failedPageSource ? "v2" : "v3",
    };
  }

  function readFrameSourceLocation(location, record) {
    if (location.scriptId !== record.script.scriptId) return;
    const original = traceMapping.originalPositionFor(record.traceMap, {
      line: location.lineNumber + 1,
      column: location.columnNumber,
      bias: traceMapping.GREATEST_LOWER_BOUND,
    });

    if (
      typeof original.source !== "string" ||
      typeof original.line !== "number" ||
      typeof original.column !== "number"
    )
      return;

    const text = traceMapping.sourceContentFor(record.traceMap, original.source);

    if (typeof text !== "string") return;
    return {
      sourceName: original.source,
      text,
      line: original.line,
      column: original.column,
      offset: offsetAt(text, original.line, original.column),
    };
  }

  async function resolveOriginalPosition(location, record, expectedText) {
    assert.equal(location.scriptId, record.script.scriptId);
    const original = readFrameSourceLocation(location, record);

    assert.ok(original);
    assert.equal(original.sourceName, record.sourceName);
    assert.equal(original.text, expectedText);
    return {
      ...original,
      attemptId: readAttemptIdForScriptUrl(record.script.url, controlRowsForProof),
    };
  }

  async function evaluateObject(callFrameId, expression) {
    const result = await session.send("Debugger.evaluateOnCallFrame", {
      callFrameId,
      expression,
      objectGroup,
      returnByValue: false,
    });

    if (result.exceptionDetails)
      throw new Error("A paused source frame did not expose the selected local objects", {
        cause: result.exceptionDetails,
      });

    return result.result;
  }

  async function evaluateByValue(callFrameId, expression) {
    const result = await session.send("Debugger.evaluateOnCallFrame", {
      callFrameId,
      expression,
      returnByValue: true,
    });

    if (result.exceptionDetails)
      throw new Error("A paused source frame did not expose the selected local values", {
        cause: result.exceptionDetails,
      });

    return result.result.value;
  }

  async function callHolder(holder, functionDeclaration, objectIds = []) {
    assert.equal(contextInvalid, false);
    assert.equal(typeof holder.objectId, "string");
    const result = await session.send("Runtime.callFunctionOn", {
      objectId: holder.objectId,
      functionDeclaration,
      arguments: objectIds.map((objectId) => ({ objectId })),
      returnByValue: true,
      awaitPromise: false,
    });

    if (result.exceptionDetails)
      throw new Error("The retained same-world debugger holder could not be inspected", {
        cause: result.exceptionDetails,
      });

    return result.result.value;
  }

  function inputPageSource(version) {
    return version === "v2" ? failedPageSource : recoveryPageSource;
  }

  function readAttemptIdForScriptUrl(scriptUrl, rows) {
    const normalized = new URL(scriptUrl, page.url()).href;
    const matches = rows
      .map((row) => row.observation)
      .filter((observation) => {
        if (
          observation.kind !== "import-started" ||
          typeof observation.href !== "string" ||
          typeof observation.assetAttemptId !== "string"
        )
          return false;

        return new URL(observation.href, page.url()).href === normalized;
      });
    const ids = [...new Set(matches.map((row) => row.assetAttemptId))];

    assert.ok(ids.length <= 1, "An exact module URL must not join conflicting V6 import attempts");
    return ids[0];
  }

  function sourceRangeForEventHandler(source, kind) {
    let needle;
    let endNeedle;

    if (kind === "retained") {
      needle = "function retainedIncrement(event: Event)";
      endNeedle = "const retainedHandler";
    } else if (kind === "unknown") {
      needle = "function invokeUnknownHandler(event: Event)";
      endNeedle = "export default function Page(";
    } else {
      needle = "on:click={() => count.update(value => value + ";
      endNeedle = ">{count()}</button>";
    }

    const start = source.indexOf(needle);

    assert.ok(start >= 0);
    const end = source.indexOf(endNeedle, start + needle.length);

    assert.ok(end > start);
    return { start, end };
  }

  function offsetAt(source, line, column) {
    let offset = 0;

    for (let current = 1; current < line; current++) {
      const next = source.indexOf("\n", offset);

      assert.ok(next >= 0);
      offset = next + 1;
    }

    return offset + column;
  }

  function sourcePosition(source, needle) {
    const offset = source.indexOf(needle);

    assert.ok(offset >= 0, "The selected exact source operation must exist");
    assert.equal(
      source.indexOf(needle, offset + 1),
      -1,
      "The selected source operation must be unique in its exact input",
    );
    const prefix = source.slice(0, offset);
    const lastLine = prefix.lastIndexOf("\n");

    return { line: prefix.split("\n").length, column: offset - lastLine - 1 };
  }

  function decodeUtf8(bytes) {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }

  function isSelectedScriptUrl(url) {
    return [...scriptRows.values()].some(
      (row) => row.url === url && row.executionContextId === armedExecutionContextId,
    );
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value */
function pageQueryEvidence(value) {
  assert.ok(
    isRecord(value) && Array.isArray(value.compositions) && Array.isArray(value.components),
  );
  const pageRoles = value.compositions.flatMap((composition) => {
    assert.ok(isRecord(composition) && Array.isArray(composition.roles));
    return composition.roles
      .filter((role) => isRecord(role) && role.slot === "page")
      .map((role) => ({ routeId: composition.routeId, role }));
  });

  assert.equal(pageRoles.length, 1, "The nested fixture must have one actual Page role");
  const selected = pageRoles[0];

  assert.ok(isRecord(selected.role) && typeof selected.role.component === "string");
  const components = value.components.filter(
    (component) => isRecord(component) && component.preservation === selected.role.component,
  );

  assert.equal(components.length, 1, "The Page role must join one emitted component");
  const component = components[0];

  assert.ok(isRecord(component) && isRecord(component.props) && component.props.kind === "props");
  assert.ok(Array.isArray(component.props.entries));
  const entries = component.props.entries.filter(
    (entry) => isRecord(entry) && entry.name === "queryParams",
  );

  assert.equal(entries.length, 1, "The emitted Page must expose its mapped queryParams evidence");
  const entry = entries[0];

  assert.ok(isRecord(entry) && isRecord(entry.mappedType));
  assert.equal(entry.category, "plain");
  assert.equal(entry.mappedType.kind, "unchanged-inputs");
  assert.equal(entry.mappedType.schema, 1);
  assert.equal(entry.mappedType.algorithm, "closed-type-inputs-v1");
  assert.match(String(entry.mappedType.queryDigest), /^sha256-[0-9a-f]{64}$/u);
  assert.match(String(entry.mappedType.inputsDigest), /^sha256-[0-9a-f]{64}$/u);

  return {
    routeId: selected.routeId,
    preservation: selected.role.component,
    mappedType: entry.mappedType,
  };
}

/** @param {Page} page */
function observeV6Control(page) {
  /** @type {ControlAckRow[]} */
  const rows = [];
  /** @type {ControlRequestRow[]} */
  const requests = [];
  /** @type {unknown[]} */
  const failures = [];
  /** @type {WeakMap<import("playwright").Response, Promise<ControlAckRow | undefined>>} */
  const responseRows = new WeakMap();

  page.on("request", (request) => {
    const observation = readControlObservationRequest(request);

    if (!observation) return;
    requests.push({
      observation,
      requestBody: request.postData() ?? "",
      requestUrl: request.url(),
    });
  });
  page.on("response", (response) => {
    void readControlRow(response).catch((error) => failures.push(error));
  });

  return {
    rows,
    requests,
    failures,
    /** @param {(row: ControlAckRow) => boolean} predicate @returns {Promise<ControlAckRow>} */
    waitFor(predicate) {
      const existing = rows.find(predicate);

      if (existing) return Promise.resolve(existing);

      return page
        .waitForResponse(async (response) => {
          const row = await readControlRow(response);

          return row !== undefined && predicate(row);
        })
        .then(async (response) => {
          const row = await readControlRow(response);

          assert.ok(row);

          return row;
        });
    },
  };

  /** @param {import("playwright").Response} response @returns {Promise<ControlAckRow | undefined>} */
  function readControlRow(response) {
    const existing = responseRows.get(response);

    if (existing) return existing;

    const row = (async () => {
      const observation = readControlObservation(response);

      if (!observation) return;

      const request = response.request();
      const result = {
        observation,
        status: response.status(),
        acknowledgement: response.status() === 200 ? await response.json() : await response.text(),
        requestBody: request.postData() ?? "",
        requestUrl: response.url(),
      };

      rows.push(result);

      return result;
    })();

    responseRows.set(response, row);

    return row;
  }
}

/** @param {import("playwright").Request} request @returns {ControlObservation | undefined} */
function readControlObservationRequest(request) {
  const url = new URL(request.url());

  if (request.method() !== "POST" || !url.pathname.endsWith("/control")) return;
  return readControlObservationBody(request.postData());
}

/** @param {import("playwright").Response} response @returns {ControlObservation | undefined} */
function readControlObservation(response) {
  return readControlObservationRequest(response.request());
}

/** @param {string | null | undefined} body @returns {ControlObservation | undefined} */
function readControlObservationBody(body) {
  if (!body) return;

  /** @type {unknown} */
  let value;

  try {
    value = JSON.parse(body);
  } catch {
    return;
  }

  if (
    !isRecord(value) ||
    value.protocolVersion !== 6 ||
    typeof value.root !== "string" ||
    typeof value.connection !== "string" ||
    typeof value.sequence !== "number" ||
    typeof value.kind !== "string"
  )
    return;

  return /** @type {ControlObservation} */ (value);
}

/** @param {string} body @returns {string} */
function canonicalControlPostWithoutConnection(body) {
  const value = JSON.parse(body);

  if (!isRecord(value) || typeof value.connection !== "string")
    throw new Error("An actual V6 request must contain its connection");

  delete value.connection;
  return JSON.stringify(value);
}

/** @param {ControlAckRow} row */
function assertAcknowledged(row) {
  const observation = row.observation;

  assert.equal(
    row.status,
    200,
    "The managed server must acknowledge the actual V6 observation: " +
      JSON.stringify({
        status: row.status,
        requestUrl: row.requestUrl,
        requestBody: row.requestBody,
        response: row.acknowledgement,
      }),
  );
  assert.deepEqual(row.acknowledgement, {
    protocolVersion: 6,
    root: observation.root,
    connection: observation.connection,
    acknowledgedSequence: observation.sequence,
  });
}

/** @param {ReturnType<typeof observeV6Control>} control @param {ControlAckRow} first @param {ControlAckRow} last */
function assertActualControlFifo(control, first, last) {
  const start = control.requests.findIndex((request) => request.requestBody === first.requestBody);
  const end = control.requests.findIndex(
    (request, index) => index > start && request.requestBody === last.requestBody,
  );

  assert.ok(start >= 0 && end > start, "The original and fenced actual POSTs must remain distinct");

  for (let index = start; index <= end; index++) {
    const request = control.requests[index];

    assert.ok(request);
    if (index === start) continue;
    const previous = control.requests[index - 1];

    assert.ok(previous);
    assert.equal(request.observation.root, previous.observation.root);
    assert.equal(request.observation.connection, previous.observation.connection);
    assert.equal(
      request.observation.sequence,
      previous.observation.sequence + 1,
      "Actual request-start order preserves FIFO without a sequence burn",
    );
  }
}

/** @param {ControlAckRow} original @param {ControlAckRow} fenced @param {EventSourceMessageRow} revoke @param {"installed" | "will-not-install"} decision */
function assertExactFencedResultPair(original, fenced, revoke, decision) {
  assertAcknowledged(original);
  assertAcknowledged(fenced);
  const first = original.observation;
  const second = fenced.observation;
  const message = revoke.message;

  if (
    typeof message.fence !== "number" ||
    !Number.isSafeInteger(message.fence) ||
    message.fence <= 0
  )
    throw new Error("The actual revoke must carry a positive safe-integer fence");

  assert.equal(message.kind, "revoke");
  assert.equal(first.kind, "offer-result");
  assert.equal(second.kind, "offer-result");
  assert.equal(first.decision, decision);
  assert.equal(second.decision, decision);
  assert.equal(Object.prototype.hasOwnProperty.call(first, "fence"), false);
  assert.equal(second.fence, message.fence);
  assert.equal(first.root, message.root);
  assert.equal(first.connection, message.connection);
  assert.equal(first.offer, message.offer);
  assert.deepEqual(first.base, message.base);
  assert.deepEqual(first.candidate, message.candidate);
  assert.equal(second.root, first.root);
  assert.equal(second.connection, first.connection);
  assert.equal(second.offer, first.offer);
  assert.deepEqual(second.base, first.base);
  assert.deepEqual(second.candidate, first.candidate);
  assert.deepEqual(second.installedPublication, first.installedPublication);
}

/** @param {Page} page */
async function rememberRevocationPage(page) {
  await page.evaluate(() => {
    globalThis.revocationProofReferences = {
      document,
      timeOrigin: performance.timeOrigin,
      html: document.documentElement,
      page: document.querySelector("#compatible-page"),
      count: document.querySelector("#count"),
      effects: document.querySelector("#effect-log"),
    };
  });
  return page.evaluate(() => ({
    count: document.querySelector("#count")?.textContent ?? null,
    effects: document.querySelector("#effect-log")?.textContent ?? null,
  }));
}

/** @param {Page} page */
async function readRevocationPageState(page) {
  return page.evaluate(() => ({
    sameDocument: document === globalThis.revocationProofReferences?.document,
    sameTimeOrigin: performance.timeOrigin === globalThis.revocationProofReferences?.timeOrigin,
    sameHtml: document.documentElement === globalThis.revocationProofReferences?.html,
    samePage:
      document.querySelector("#compatible-page") === globalThis.revocationProofReferences?.page,
    sameCount: document.querySelector("#count") === globalThis.revocationProofReferences?.count,
    sameEffects:
      document.querySelector("#effect-log") === globalThis.revocationProofReferences?.effects,
    count: document.querySelector("#count")?.textContent ?? null,
    effects: document.querySelector("#effect-log")?.textContent ?? null,
  }));
}

/** @returns {{ promise: Promise<Request>, resolve: (request: Request) => void }} */
function deferredRequest() {
  /** @type {(request: Request) => void} */
  let resolve;
  /** @type {Promise<Request>} */
  const promise = new Promise((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

/** @returns {{ promise: Promise<void>, resolve: () => void }} */
function deferred() {
  /** @type {() => void} */
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}
