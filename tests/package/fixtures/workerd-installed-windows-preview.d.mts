export function verifyInstalledWindowsWorkerdPreview(
  input: {
    readonly application: string;
    readonly installedModules: string;
    readonly cli: string;
    readonly workerdExecutable: string;
    readonly workerdSha256: string;
  },
  deadline: number,
): Promise<void>;
