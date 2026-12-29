import { AsyncBoundary, client as authorClient } from "hesperia";
import { aliasFromCaptureApi, aliasFromStaticApi, perCallApi, validatedApi } from "./client";
import {
  alternateSearchInput,
  alternateSearchOutput,
  failingSaveOutput,
  heldSearchInput,
  heldSearchOutput,
  prototypeOutput,
  saveOutput,
  searchInput,
  searchOutput,
} from "./validation";
import type { NativeValidationHarness } from "./validation";

const runtime = globalThis as typeof globalThis & {
  __hesperiaR16Validation?: NativeValidationHarness;
};

class InheritedValidationOptions<Selection> {
  readonly #signal: AbortSignal | undefined;
  #signalReads = 0;
  readonly validation: Selection;

  constructor(signal: AbortSignal | undefined, validation: Selection) {
    this.#signal = signal;
    this.validation = validation;
  }

  get abortSignal(): AbortSignal | undefined {
    this.#signalReads += 1;

    return this.#signal;
  }

  get signalReads(): number {
    return this.#signalReads;
  }
}

async function AwaitedValidationProbe() {
  const current = runtime.__hesperiaR16Validation;

  if (!current) throw new Error("The compiled validation harness was not installed.");

  const view = validatedApi["query-array"].get(
    { terms: [" ash "] },
    {
      validation: { input: heldSearchInput },
    },
  );

  current.awaitedView = view;

  const read = await view;

  authorClient.effect(() => {
    current.awaitedActivated?.();
  });

  // prettier-ignore
  return <output id="validated-awaited">{read().joined}</output>;
}

export function ValidationAwaitCase() {
  // prettier-ignore
  return <AsyncBoundary fallback={<output id="validated-awaiting">validating</output>}>
      <AwaitedValidationProbe />
    </AsyncBoundary>;
}

export function ValidationProbe() {
  const joined = authorClient.state("pending");
  const samePair = authorClient.state("pending");
  const alternateOutput = authorClient.state("pending");
  const alternateInput = authorClient.state("pending");
  const userResult = authorClient.state("pending");
  const nullableResult = authorClient.state("pending");
  const heldOutput = authorClient.state("pending");
  const receipt = authorClient.state("pending");
  const failureStatus = authorClient.state("idle");
  const aliasResults = authorClient.state("pending");
  const prototypeResult = authorClient.state("pending");
  const save = validatedApi.save.post();
  const failingSave = validatedApi.save.post();

  let defaultQuery: { revalidate(): Promise<void> } | undefined;

  function startAliases(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const views = [
      aliasFromStaticApi.files.preview({ fileId: "notes" }).get(),
      aliasFromStaticApi.files({ version: "v1" }).preview({ fileId: "notes" }).get(),
      aliasFromCaptureApi.files.preview({ fileId: "notes" }).get(),
      aliasFromCaptureApi.files({ version: "v1" }).preview({ fileId: "notes" }).get(),
    ];

    const ready = Promise.all(views.map((view) => view.ready)).then((values) => {
      aliasResults.set(values.map((value) => value.label).join(";"));
    });

    current.aliasReady.push(ready);

    const prototypeView = perCallApi.hasOwnProperty.get(undefined, {
      validation: { output: prototypeOutput },
    });

    current.aliasReady.push(
      prototypeView.ready.then((value) => {
        prototypeResult.set(value.value);
      }),
    );
  }

  function startQueries(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const defaultView = validatedApi["query-array"].get({
      terms: [" cedar ", "maple"],
    });
    const samePairView = validatedApi["query-array"].get(
      { terms: [" cedar ", "maple"] },
      { validation: { input: searchInput, output: searchOutput } },
    );
    const alternateOutputView = validatedApi["query-array"].get(
      {
        terms: [" cedar ", "maple"],
      },
      { validation: { output: alternateSearchOutput } },
    );
    const alternateInputView = validatedApi["query-array"].get("cedar, maple", {
      validation: { input: alternateSearchInput },
    });
    const userView = validatedApi.users({ id: "42" }).get({
      query: { sort: " latest " },
      headers: { "x-tenant": "R16_VALIDATED_TENANT" },
    });
    const nullableView = validatedApi.nullable.get(undefined);

    defaultQuery = defaultView;

    const views = [
      defaultView,
      samePairView,
      alternateOutputView,
      alternateInputView,
      userView,
      nullableView,
    ];

    current.queryViews.push(...views);

    current.initialReady.push(
      defaultView.ready.then((value) => joined.set(`${value.joined}|${value.delivery}`)),
      samePairView.ready.then((value) => samePair.set(`${value.joined}|${value.delivery}`)),
      alternateOutputView.ready.then((value) =>
        alternateOutput.set(`${value.tokens.join("|")}|${value.delivery}`),
      ),
      alternateInputView.ready.then((value) =>
        alternateInput.set(`${value.joined}|${value.delivery}`),
      ),
      userView.ready.then((value) => userResult.set(value.display)),
      nullableView.ready.then((value) => nullableResult.set(String(value))),
    );
  }

  function startHeldOutput(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const view = validatedApi["query-array"].get(
      { terms: [" alder "] },
      {
        validation: { output: heldSearchOutput },
      },
    );

    current.queryViews.push(view);
    current.heldOutputRun = view.ready.then((value) => {
      const rendered = `${value.joined}|${value.delivery}`;

      heldOutput.set(rendered);

      return rendered;
    });
  }

  function startLateInput(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const options = Object.freeze(
      new InheritedValidationOptions(current.lateInputSignal, { input: heldSearchInput }),
    );

    current.lateInputOptions = options;

    const view = validatedApi["query-array"].get({ terms: [" late "] }, options);

    current.queryViews.push(view);
    current.lateInputResult = view.ready.then(
      () => ({ state: "resolved" as const }),
      (error: unknown) => ({ state: "rejected" as const, error }),
    );
    void current.lateInputResult.catch(() => undefined);
  }

  function startRevokedSchema(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    try {
      validatedApi["query-array"].get(
        { terms: ["revoked"] },
        {
          validation: {
            get input() {
              current.revokeOnSchemaInput?.();

              return searchInput;
            },
            get output() {
              current.revokedSchemaOutputReads = (current.revokedSchemaOutputReads ?? 0) + 1;

              return searchOutput;
            },
          },
        },
      );
    } catch (error) {
      current.revokedSchemaError = error;
    }
  }

  function startProxyInput(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const options = new Proxy(
      { abortSignal: current.proxyBackingSignal, validation: { input: heldSearchInput } },
      {
        get(target, property, receiver) {
          return property === "abortSignal"
            ? current.proxyInputSignal
            : Reflect.get(target, property, receiver);
        },
      },
    );
    const view = validatedApi["query-array"].get({ terms: ["proxy"] }, options);

    current.queryViews.push(view);
    current.proxyInputResult = view.ready.then(
      () => ({ state: "resolved" as const }),
      (error: unknown) => ({ state: "rejected" as const, error }),
    );
  }

  function startProxySeed(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const exposed = {
      version: "omitted",
      fileId: "proxy-seed",
      title: "exposed seed",
      path: "/files/preview/proxy-seed",
    };
    const options = new Proxy(
      { initial: { ...exposed, title: "backing seed" }, validation: {} },
      {
        get(target, property, receiver) {
          return property === "initial" ? exposed : Reflect.get(target, property, receiver);
        },
      },
    );
    const view = perCallApi.files.preview({ fileId: "proxy-seed" }).get(undefined, options);

    current.proxySeedValue = view.value()?.title;
    current.proxySeedReady = view.ready;
  }

  function startSave(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const options = Object.freeze(
      new InheritedValidationOptions(current.saveSignal, { output: saveOutput }),
    );

    current.saveOptions = options;

    const run = save.run(
      {
        body: { name: " validated tea ", optimistic: "validated body" },
        query: { source: "button" },
        headers: { "x-save": "save-validated" },
      },
      options,
    );

    current.saveRun = run;
    current.saveRunSettled = false;
    current.saveRunPublished = Promise.resolve(run).then(
      (value) => {
        receipt.set(value.receipt);
        current.publishedReceipt = value.receipt;
        current.saveRunSettled = true;
      },
      () => {
        current.saveRunSettled = true;
      },
    );
  }

  function startFailingSave(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    const run = failingSave.run(
      {
        body: { name: " rejected tea ", optimistic: "failure body" },
        query: { source: "failure" },
        headers: { "x-save": "save-failure" },
      },
      { validation: { output: failingSaveOutput } },
    );

    current.saveFailureRun = Promise.resolve(run).then(
      () => {
        current.saveFailureStatus = failingSave.status();
        failureStatus.set(current.saveFailureStatus);

        return { state: "resolved" as const };
      },
      (error: unknown) => {
        current.saveFailureStatus = failingSave.status();
        failureStatus.set(current.saveFailureStatus);

        return { state: "rejected" as const, error };
      },
    );
  }

  function revalidateSearch(): void {
    const current = runtime.__hesperiaR16Validation;

    if (!current) throw new Error("The compiled validation harness was not installed.");

    if (!defaultQuery) throw new Error("Start the configured queries before revalidation.");

    const run = defaultQuery.revalidate();

    current.searchRevalidateRun = Promise.resolve(run).then(
      () => undefined,
      () => undefined,
    );
  }

  // prettier-ignore
  return <section>
      <output id="validated-array">{joined()}</output>
      <output id="validated-same-pair">{samePair()}</output>
      <output id="validated-alternate-output">{alternateOutput()}</output>
      <output id="validated-alternate-input">{alternateInput()}</output>
      <output id="validated-user">{userResult()}</output>
      <output id="validated-nullable">{nullableResult()}</output>
      <output id="validated-held-output">{heldOutput()}</output>
      <output id="validated-receipt">{receipt()}</output>
      <output id="validated-failure-status">{failureStatus()}</output>
      <output id="validated-aliases">{aliasResults()}</output>
      <output id="validated-prototype-route">{prototypeResult()}</output>
      <button data-validation-aliases on:click={startAliases}>Read both optional aliases</button>
      <button data-validation-start on:click={startQueries}>Start validated requests</button>
      <button data-validation-held-output on:click={startHeldOutput}>Start held output</button>
      <button data-validation-late-input on:click={startLateInput}>Start cancellable input</button>
      <button data-validation-revoked-schema on:click={startRevokedSchema}>Revoke during schema selection</button>
      <button data-validation-proxy-input on:click={startProxyInput}>Start proxy signal input</button>
      <button data-validation-proxy-seed on:click={startProxySeed}>Read proxy seed</button>
      <button data-validation-save on:click={startSave}>Start validated mutation</button>
      <button data-validation-save-failure on:click={startFailingSave}>Reject result validation</button>
      <button data-validation-revalidate on:click={revalidateSearch}>Revalidate and reject output</button>
    </section>;
}
