import type { Component } from "hesperia";
import * as client from "hesperia/client";
import { component, defineComponent } from "hesperia/runtime";
import type { GraphQLResult, GraphQLResultError } from "@hesperia/graphql/client";
import {
  api,
  formatNativeCacheIssue,
  registerNativeCacheOwner,
  registerNativeCacheView,
  type NativeCacheConsumerName,
} from "./graphql-api.ts";

type PartialData = {
  readonly partial: { readonly ok: string; readonly broken: string | null };
};

type StateData = {
  readonly state: { readonly revision: number; readonly writes: readonly string[] };
};

type FailedWriteData = {
  readonly writeThenFail: { readonly value: string; readonly failure: string | null } | null;
};

type ConsumerProps = { readonly name: NativeCacheConsumerName };

type NativeSubscriptionMode = "events" | "reset" | "dispose";
type NativeSubscriptionPolicy = "none" | "all" | "ignore";
type NativeSubscriptionName = "first" | "second" | "all" | "ignore" | "lifecycle";
type NativeSubscriptionProps = {
  readonly name: NativeSubscriptionName;
  readonly id: string;
  readonly policy: NativeSubscriptionPolicy;
};

const subscriptionParameters = new URLSearchParams(globalThis.location.search);
const subscriptionModeParameter = subscriptionParameters.get("subscription-mode");

function readSubscriptionMode(value: string | null): NativeSubscriptionMode | undefined {
  if (value === null) return undefined;

  if (value === "events" || value === "reset" || value === "dispose") return value;

  throw new Error(`Unsupported browser GraphQL subscription mode: ${value}`);
}

const subscriptionMode = readSubscriptionMode(subscriptionModeParameter);
const incrementalModeParameter = subscriptionParameters.get("incremental-mode");

if (incrementalModeParameter !== null && incrementalModeParameter !== "progress")
  throw new Error(`Unsupported browser GraphQL incremental mode: ${incrementalModeParameter}`);

const lifecycleSubscriptionId =
  subscriptionParameters.get("subscription-id") ?? "browser-lifecycle";

function json(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function formatState(result: GraphQLResult<StateData> | undefined): string {
  const state = result?.data?.state;

  return json(state ?? null);
}

function formatPartial(result: GraphQLResult<PartialData> | undefined): string {
  return json(result?.data?.partial ?? null);
}

function formatError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);

  const result = (error as GraphQLResultError<FailedWriteData>).result;
  const messages = result?.errors?.map(({ message }) => message);

  return messages?.join(" | ") || error.message;
}

function formatInstanceId(result: GraphQLResult<PartialData> | undefined): string {
  const fixture = result?.extensions?.fixture;

  if (typeof fixture !== "object" || fixture === null || !("instanceId" in fixture))
    return "missing";

  return typeof fixture.instanceId === "string" ? fixture.instanceId : "missing";
}

function createNativeCacheConsumer(name: NativeCacheConsumerName) {
  return defineComponent((owner) => {
    registerNativeCacheOwner(name, owner);

    return component(owner, StateConsumer, { name });
  });
}

const FirstStateConsumer = createNativeCacheConsumer("first");
const SecondStateConsumer = createNativeCacheConsumer("second");
const nativeCacheEnabled =
  new URLSearchParams(globalThis.location.search).get("native-cache") === "true";

function formatSubscriptionError(error: unknown): string {
  if (error === undefined || error === null) return "none";

  return error instanceof Error ? `${error.name}:${error.message}` : String(error);
}

function NativeSubscriptionConsumer(props: Component.Props<NativeSubscriptionProps>) {
  const name = props.name();
  const id = props.id();
  const policy = props.policy();
  const feed =
    policy === "all"
      ? api.browserEventsAll({ id }, {})
      : policy === "ignore"
        ? api.browserEventsIgnore({ id }, {})
        : api.browserEventsNone({ id }, {});

  return (
    <section data-testid={`subscription-${name}`}>
      <output data-testid={`subscription-result-${name}`}>{json(feed.value() ?? null)}</output>
      <output data-testid={`subscription-status-${name}`}>{feed.status()}</output>
      <output data-testid={`subscription-error-${name}`}>
        {formatSubscriptionError(feed.error())}
      </output>
    </section>
  );
}

function createNativeSubscriptionConsumer(
  name: NativeSubscriptionName,
  id: string,
  policy: NativeSubscriptionPolicy,
) {
  return defineComponent((owner) =>
    component(owner, NativeSubscriptionConsumer, { name, id, policy }),
  );
}

const FirstSharedEventsConsumer = createNativeSubscriptionConsumer(
  "first",
  "browser-shared",
  "none",
);
const SecondSharedEventsConsumer = createNativeSubscriptionConsumer(
  "second",
  "browser-shared",
  "none",
);
const AllEventsConsumer = createNativeSubscriptionConsumer("all", "browser-all", "all");
const IgnoreEventsConsumer = createNativeSubscriptionConsumer("ignore", "browser-ignore", "ignore");
const LifecycleEventsConsumer = createNativeSubscriptionConsumer(
  "lifecycle",
  lifecycleSubscriptionId,
  "none",
);

function SubscriptionEventsJourney() {
  const showFirst = client.state(true);

  return (
    <main>
      <nav aria-label="Shared subscription consumers">
        <button data-testid="remove-subscription-owner" on:click={() => showFirst.set(false)}>
          Remove subscription owner
        </button>
        <button data-testid="restore-subscription-owner" on:click={() => showFirst.set(true)}>
          Restore subscription owner
        </button>
      </nav>
      {showFirst() ? <FirstSharedEventsConsumer /> : null}
      <SecondSharedEventsConsumer />
      <AllEventsConsumer />
      <IgnoreEventsConsumer />
    </main>
  );
}

function SubscriptionLifecycleJourney() {
  return (
    <main>
      <LifecycleEventsConsumer />
    </main>
  );
}

function IncrementalJourney() {
  const board = api.incrementalBoard({});
  const progress = board.project();

  return (
    <main>
      <output data-testid="incremental-query-status">{board.status()}</output>
      <output data-testid="incremental-query-pending">{board.pending() ? "true" : "false"}</output>
      <output data-testid="incremental-progress-status">{progress.status()}</output>
      <output data-testid="incremental-data-state">{progress.value()?.dataState ?? "none"}</output>
      <output data-testid="incremental-progress-value">{json(progress.value() ?? null)}</output>
      <output data-testid="incremental-result">{json(board.value() ?? null)}</output>
    </main>
  );
}

function StateConsumer(props: Component.Props<ConsumerProps>) {
  const name = props.name();
  const state = api.state({}, {});
  const nativeState = nativeCacheEnabled ? api.nativeState({ scope: "shared" }, {}) : undefined;
  const invalidInputStatus = nativeCacheEnabled ? client.state("not-run") : undefined;

  if (nativeState) registerNativeCacheView(name, nativeState);

  function revalidateNativeState(): void {
    void nativeState?.revalidate().catch(() => undefined);
  }

  function tryInvalidNativeInput(): void {
    if (!nativeState || !invalidInputStatus) return;

    const invalid = api.nativeState({ scope: "invalid" }, {});

    invalidInputStatus.set(invalid.status());
    void invalid.ready.catch(() => invalidInputStatus.set(invalid.status()));
  }

  return (
    <section data-testid={`consumer-${name}`}>
      <output data-testid={`state-${name}`}>{formatState(state.value())}</output>
      {nativeState ? (
        <>
          <output data-testid={`native-cache-${name}`}>{json(nativeState.value() ?? null)}</output>
          <output data-testid={`native-cache-issue-${name}`}>
            {formatNativeCacheIssue(nativeState.observationIssue())}
          </output>
          <output data-testid={`native-cache-pending-${name}`}>
            {nativeState.pending() ? "true" : "false"}
          </output>
        </>
      ) : null}
      {nativeState && name === "first" ? (
        <>
          <button data-testid="revalidate-native-cache" on:click={revalidateNativeState}>
            Revalidate native cache query
          </button>
          <button data-testid="try-invalid-native-input" on:click={tryInvalidNativeInput}>
            Try invalid native input
          </button>
          <output data-testid="invalid-native-input-status">{invalidInputStatus?.()}</output>
        </>
      ) : null}
    </section>
  );
}

export default function GraphQLNative() {
  if (incrementalModeParameter === "progress") return <IncrementalJourney />;

  if (subscriptionMode === "events") return <SubscriptionEventsJourney />;

  if (subscriptionMode === "reset" || subscriptionMode === "dispose")
    return <SubscriptionLifecycleJourney />;

  const showFirst = client.state(true);
  const currentMutation = client.state<"none" | "failed" | "successful">("none");
  const mutationResult = client.state("");
  const cancellationOutcome = client.state("idle");
  const failedTask = api.failedWrite();
  const successfulTask = api.successfulWrite();
  const gateTask = api.waitAtGate();
  const partial = api.partial({}, {});
  let gateController: AbortController | undefined;

  async function runFailedWrite(): Promise<void> {
    currentMutation.set("failed");
    mutationResult.set("");

    try {
      const result = await failedTask.run({ value: "browser-failed-write" });

      mutationResult.set(json(result));
    } catch (error) {
      const result = (error as GraphQLResultError<FailedWriteData>).result;

      mutationResult.set(json(result ?? { error: formatError(error) }));
    }
  }

  async function runSuccessfulWrite(): Promise<void> {
    currentMutation.set("successful");
    mutationResult.set("");

    try {
      const result = await successfulTask.run({ value: "browser-success" });

      mutationResult.set(json(result));
    } catch (error) {
      mutationResult.set(json({ error: formatError(error) }));
    }
  }

  async function runGateTask(): Promise<void> {
    gateController = new AbortController();
    cancellationOutcome.set("pending");

    try {
      await gateTask.run({ id: "browser-cancel" }, { abortSignal: gateController.signal });
      cancellationOutcome.set("resolved");
    } catch (error) {
      cancellationOutcome.set(`rejected:${error instanceof Error ? error.name : String(error)}`);
    }
  }

  function abortGateTask(): void {
    gateController?.abort(new DOMException("caller stopped", "AbortError"));
  }

  return (
    <main>
      <nav aria-label="Shared query consumers">
        <button data-testid="remove-first" on:click={() => showFirst.set(false)}>
          Remove first consumer
        </button>
        <button data-testid="restore-first" on:click={() => showFirst.set(true)}>
          Restore first consumer
        </button>
      </nav>
      {showFirst() ? (
        nativeCacheEnabled ? (
          <FirstStateConsumer />
        ) : (
          <StateConsumer name="first" />
        )
      ) : null}
      {nativeCacheEnabled ? <SecondStateConsumer /> : <StateConsumer name="second" />}
      <section aria-label="Native query execution result">
        <output data-testid="partial-data">{formatPartial(partial.value())}</output>
        <output data-testid="partial-errors">
          {partial.value()?.errors?.[0]?.message ?? "none"}
        </output>
        <output data-testid="partial-instance">{formatInstanceId(partial.value())}</output>
      </section>
      <section aria-label="Native mutation outcomes">
        <button data-testid="run-failed-write" on:click={runFailedWrite}>
          Fail native mutation
        </button>
        <output data-testid="mutation-status">
          {currentMutation() === "failed"
            ? failedTask.status()
            : currentMutation() === "successful"
              ? successfulTask.status()
              : "idle"}
        </output>
        <output data-testid="mutation-result">{mutationResult()}</output>
        <button data-testid="run-successful-write" on:click={runSuccessfulWrite}>
          Succeed native mutation
        </button>
      </section>
      <section aria-label="Caller cancellation">
        <button data-testid="start-abortable-task" on:click={runGateTask}>
          Start held mutation
        </button>
        <button data-testid="abort-abortable-task" on:click={abortGateTask}>
          Cancel held mutation
        </button>
        <output data-testid="cancellation-status">{gateTask.status()}</output>
        <output data-testid="cancellation-outcome">{cancellationOutcome()}</output>
        <output data-testid="cancellation-result">
          {gateTask.value() === undefined ? "none" : json(gateTask.value())}
        </output>
      </section>
    </main>
  );
}
