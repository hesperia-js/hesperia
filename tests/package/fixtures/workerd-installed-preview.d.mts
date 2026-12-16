interface ProcessGeneration {
  readonly pid: number;
  readonly parentPid: number;
  readonly startTicks: string;
}

interface InstalledWorkerdPreviewReceipt {
  readonly cli: ProcessGeneration;
  readonly workerd: ProcessGeneration;
  readonly executable: string;
  readonly workerdSha256: string;
  readonly stage: string;
  readonly device: string;
  readonly inode: string;
  readonly config: string;
  readonly configSha256: string;
  readonly recordSha256: string;
  readonly registrations: readonly {
    readonly artifactPath: string;
    readonly moduleName: string;
    readonly filename: string;
  }[];
}

/**
 * Verify one ready installed CLI process, exercise its HTTP origin, and join normal shutdown.
 * The resident process owner supplies readiness and joins both original CLI output streams.
 */
export function verifyInstalledWorkerdPreview(options: {
  readonly applicationRoot: string;
  readonly installedModuleRoot: string;
  readonly preview: Bun.Subprocess<"ignore", "pipe", "pipe">;
  readonly origin: URL;
  readonly workerdSha256: string;
  readonly pipesJoined: Promise<unknown>;
  readonly retirementSignal: AbortSignal;
}): Promise<InstalledWorkerdPreviewReceipt>;
