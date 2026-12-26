import type { InputRenderable, KeyEvent, SelectRenderable } from "@opentui/core";
import * as client from "hesperia/client";
import type { ComponentProps } from "hesperia/runtime";
import type { CreatorProgress, CreatorRequest } from "./creator.ts";
import type { CreatorOutputChunk } from "./installer.ts";
import type { CreatorViewProps, CreatorViewSnapshot } from "./creator-view-contract.ts";

function progressText(progress: CreatorProgress | undefined): string {
  if (progress === undefined) return "";

  if (progress.kind === "scaffold") {
    return `Writing project files: ${progress.completedFiles} of ${progress.totalFiles}`;
  }

  if (progress.kind === "created") {
    return `Created ${progress.packageName} at ${progress.projectRoot}`;
  }

  return progress.status === "started" ? "Installing dependencies" : "Dependencies installed";
}

function outputForChannel(
  chunks: readonly CreatorOutputChunk[],
  channel: "stdout" | "stderr",
): string {
  const selected = chunks.filter((chunk) => chunk.channel === channel);
  const byteLength = selected.reduce((total, chunk) => total + chunk.bytes.byteLength, 0);
  const bytes = new Uint8Array(byteLength);
  let offset = 0;

  for (const chunk of selected) {
    bytes.set(chunk.bytes, offset);
    offset += chunk.bytes.byteLength;
  }

  return new TextDecoder().decode(bytes);
}

function checklistOptions(request: CreatorRequest) {
  return [
    {
      key: "host",
      label: `${request.hostIntegration === "elysia" ? "[x]" : "[ ]"} Include Elysia server`,
    },
    {
      key: "install",
      label: `${request.install ? "[x]" : "[ ]"} Install dependencies`,
    },
  ];
}

function operationText(snapshot: CreatorViewSnapshot): string {
  if (snapshot.message !== undefined) return snapshot.message;

  switch (snapshot.operation) {
    case "editing":
      return "Choose a destination and project options to create the application.";
    case "running":
      return progressText(snapshot.progress) || "Creating project";
    case "created":
      return progressText(snapshot.progress) || "Project created";
    case "cancelled":
      return "Creation cancelled";
    case "failed":
      return "Creation failed";
  }
}

export default function CreatorView(props: ComponentProps<CreatorViewProps>) {
  const snapshot = client.state(props.initialSnapshot());
  const draftRequest = client.state(snapshot().request);
  const destinationInput = client.unsafeBind<InputRenderable>();
  const checklistSelect = client.unsafeBind<SelectRenderable>();
  const checklistCursor = client.state(0);
  const detach = props.attach((nextSnapshot) => {
    snapshot.set(nextSnapshot);
    draftRequest.set(nextSnapshot.request);
  });

  client.cleanup(detach);

  client.effect(() => {
    destinationInput()?.focus();
  });

  function publishRequest(nextRequest: CreatorRequest): void {
    draftRequest.set(nextRequest);
    props.onRequestChange(nextRequest);
  }

  function focusAdjacentControl(event: KeyEvent, current: "destination" | "checklist"): void {
    if (event.name !== "tab") return;

    const next = current === "destination" ? checklistSelect() : destinationInput();

    if (!next) return;

    event.preventDefault();

    next.focus();
  }

  function toggleChecklistItem(event: KeyEvent): void {
    focusAdjacentControl(event, "checklist");

    if (
      event.name !== "space" ||
      event.ctrl ||
      event.meta ||
      event.shift ||
      event.option ||
      event.super ||
      event.hyper
    )
      return;

    event.preventDefault();

    const request = draftRequest();
    const index = checklistCursor();

    if (index === 0) {
      publishRequest({
        ...request,
        hostIntegration: request.hostIntegration === "elysia" ? "none" : "elysia",
      });
    } else if (index === 1) {
      publishRequest({ ...request, install: !request.install });
    }
  }

  return (
    <box flexDirection="column" gap={1}>
      <text content="Create a Hesperia application" />
      {snapshot().operation === "editing" ? (
        <box flexDirection="column" gap={1}>
          <text content="Destination" />
          <input
            bind={destinationInput}
            value={draftRequest().destination}
            maxLength={32_767}
            placeholder="Application path"
            on:input={(destination) => publishRequest({ ...draftRequest(), destination })}
            on:enter={(destination) => {
              publishRequest({ ...draftRequest(), destination });
              props.onSubmit();
            }}
            on:keydown={(event) => focusAdjacentControl(event, "destination")}
          />
          <text content="Development runtime: Bun (supported by these starters)." />
          <text
            content={
              "Deployment runtime is unavailable for the current " + "browser/static starters."
            }
          />
          <text content="Project options" />
          <select
            bind={checklistSelect}
            height={4}
            options={checklistOptions(draftRequest())}
            selectedIndex={checklistCursor()}
            on:selectionChanged={(event) => {
              if (event.index >= 0 && event.index < 2) checklistCursor.set(event.index);
            }}
            on:keydown={(event) => toggleChecklistItem(event)}
          />
          <text content="Use arrows to move and Space to toggle. Use Tab or Shift+Tab to move between fields. Press Enter in Destination to create." />
          <text content="Press Escape or Ctrl+C to cancel." />
        </box>
      ) : (
        <box flexDirection="column" gap={1}>
          <text content={operationText(snapshot())} />
          {snapshot().stopRequested ? <text content="Stopping creation" /> : null}
          {snapshot().retirement === "pending" ? (
            <text content="Cleanup is still pending; the installer may still be running or writing output." />
          ) : null}
          {snapshot().retirement === "unknown" ? (
            <text content="Cleanup could not be confirmed." />
          ) : null}
          {snapshot().outputTruncated ? (
            <text
              content={`Recent installer output (${snapshot().outputBytes} bytes retained; earlier output truncated)`}
            />
          ) : (
            <text content={`Installer output (${snapshot().outputBytes} bytes retained)`} />
          )}
          <text content={`stdout\n${outputForChannel(snapshot().output, "stdout")}`} />
          <text content={`stderr\n${outputForChannel(snapshot().output, "stderr")}`} />
          <text content="Press Escape or Ctrl+C to cancel." />
        </box>
      )}
    </box>
  );
}
