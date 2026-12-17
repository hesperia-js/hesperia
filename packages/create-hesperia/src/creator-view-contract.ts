import type { CreatorProgress, CreatorRequest } from "./creator.ts";
import type { CreatorOutputChunk } from "./installer.ts";

export type CreatorViewOperationStatus = "editing" | "running" | "created" | "cancelled" | "failed";

export type CreatorViewSessionStatus = "opening" | "open" | "closing" | "closed" | "failed";

export type CreatorViewRetirementStatus = "not-started" | "pending" | "retired" | "unknown";

export interface CreatorViewSnapshot {
  readonly request: CreatorRequest;
  readonly operation: CreatorViewOperationStatus;
  readonly session: CreatorViewSessionStatus;
  readonly retirement: CreatorViewRetirementStatus;
  readonly stopRequested: boolean;
  readonly progress: CreatorProgress | undefined;
  readonly message: string | undefined;
  readonly output: readonly CreatorOutputChunk[];
  readonly outputBytes: number;
  readonly outputTruncated: boolean;
}

export type CreatorViewPublisher = (snapshot: CreatorViewSnapshot) => void;

export interface CreatorViewProps {
  readonly initialSnapshot: CreatorViewSnapshot;

  /** Attach the controller's one live presentation publisher and return its detach action. */
  readonly attach: (publish: CreatorViewPublisher) => () => void;

  /** Publish an edited request while the controller is still accepting form changes. */
  readonly onRequestChange: (request: CreatorRequest) => void;

  /** Submit the current request once. */
  readonly onSubmit: () => void;
}
