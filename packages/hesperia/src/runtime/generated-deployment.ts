import { isWithinMount, normalizeMountPath } from "../routing/navigation-url.ts";
import { readResolvedGeneratedAssets, type ResolvedGeneratedAssets } from "./generated-assets.ts";
import { RenderFault, type Owner, type RuntimeServices } from "./owner.ts";
import { readClosedClosureBindingsV1, type ClosedClosureBindingsV1 } from "./closure-evidence.ts";

const NativeURL = URL;
const parseJSON = JSON.parse;
const rootBindings = new WeakMap<Owner<RuntimeServices>, ResolvedGeneratedAssets>();

/**
 * @internal Install the generated startup's fixed binding before authored root work.
 * @param root Actual application root created by this startup.
 * @param binding Canonical immutable deployment snapshot used by generated module loading.
 * @returns Nothing; repeated equal installation preserves the original snapshot.
 * @throws {RenderFault} For a non-root Owner or conflicting binding.
 */
export function installRootGeneratedAssets(
  root: Owner<RuntimeServices>,
  binding: ResolvedGeneratedAssets,
): void {
  root.assertActive();

  if (root.parent)
    throw new RenderFault(
      "generated-assets",
      "A deployment binding belongs to the application root",
    );

  const current = rootBindings.get(root);

  if (current) {
    if (!sameGeneratedAssets(current, binding))
      throw new RenderFault(
        "generated-assets",
        "The application root already has another deployment binding",
      );

    return;
  }

  rootBindings.set(root, binding);

  root.onRelease(() => rootBindings.delete(root));
}

/**
 * @internal Read only the binding installed by the actual startup on this root.
 * @param root The exact application root retained by the development bridge.
 * @returns Its fixed deployment binding, or undefined for an unmanaged or released root.
 */
export function rootGeneratedAssets(
  root: Owner<RuntimeServices>,
): ResolvedGeneratedAssets | undefined {
  return rootBindings.get(root);
}

/** Deployment data carried by the actual external resume entry in this document. */
export interface FilesystemResumeDeploymentV2 {
  /** Response namespace shared by the native script and resume carrier. */
  readonly responseIdentity: string;
  /** Canonical application mount, independent of the generated-resource directory. */
  readonly mountPath: string;
  /** Complete immutable generated-resource binding selected by the host. */
  readonly generatedAssets: ResolvedGeneratedAssets;
  /** Actual server/resume module-graph pair bound to this deployment entry. */
  readonly closureBindings: ClosedClosureBindingsV1;
}

/** @internal Deployment record version required by closure-bound filesystem startup. */
export type FilesystemResumeDeployment = FilesystemResumeDeploymentV2;

/**
 * @internal Resolve an already-checked logical generated asset under a fixed deployment binding.
 * @param documentOrigin Actual document origin, used only for an origin-relative root.
 * @param binding Complete binding already snapshotted by the shared resolved-data reader.
 * @param asset Canonical managed `/assets/` key emitted by the compiler.
 * @returns The native asset URL, without consulting document.baseURI.
 * @throws {RenderFault} If the logical key escapes its generated-resource directory.
 */
export function generatedAssetURL(
  documentOrigin: string,
  binding: ResolvedGeneratedAssets,
  asset: string,
): URL {
  const root =
    binding.root.kind === "path"
      ? new NativeURL(binding.root.pathname, documentOrigin)
      : new NativeURL(binding.root.href);

  if (!asset.startsWith("/assets/") || asset.endsWith("/") || /[?#\\]/u.test(asset))
    throw new RenderFault(
      "generated-assets",
      "A generated asset requires its canonical managed key",
    );

  const key = new NativeURL(asset, "https://hesperia.invalid");

  if (key.pathname !== asset)
    throw new RenderFault("generated-assets", "A generated asset key must already be canonical");

  const resolved = new NativeURL(asset.slice(1), root);

  if (!resolved.href.startsWith(root.href) || resolved.search || resolved.hash)
    throw new RenderFault(
      "generated-assets",
      "The generated asset escaped its deployment directory",
    );

  return resolved;
}

/**
 * @internal Compare complete canonical deployment bindings without applying defaults.
 * @param left Binding used by the actual mounted startup.
 * @param right Binding retained in the candidate's resolved policy evidence.
 * @returns Whether the directory identity and both native module modes match exactly.
 */
export function sameGeneratedAssets(
  left: ResolvedGeneratedAssets,
  right: ResolvedGeneratedAssets,
): boolean {
  return (
    left.moduleCredentials === right.moduleCredentials &&
    left.credentials === right.credentials &&
    (left.root.kind === "path"
      ? right.root.kind === "path" && left.root.pathname === right.root.pathname
      : right.root.kind === "url" && left.root.href === right.root.href)
  );
}

/**
 * @internal Read the sole inert deployment record on the actual external resume module script.
 * @param window Window whose current document and origin own the application.
 * @param entryURL Actual executing module URL supplied by import.meta.url.
 * @param resumeAsset Checked logical asset key from the paired render plan.
 * @returns A frozen deployment snapshot; response identity is joined to the carrier by bootstrap.
 * @throws {RenderFault} Synchronously for missing, malformed, ambiguous or conflicting script data.
 * Does not load authored modules or establish native fetch or deployment construction proof.
 */
export function readFilesystemResumeDeployment(
  window: Window,
  entryURL: string,
  resumeAsset: string,
): FilesystemResumeDeploymentV2 {
  const scripts = window.document.querySelectorAll<HTMLScriptElement>(
    'script[type="module"][data-hesperia-resume-entry]',
  );

  if (scripts.length !== 1)
    throw new RenderFault(
      "resume-deployment",
      "The document needs one marked external resume entry",
    );

  const script = scripts[0]!;
  const namespace = script.getAttribute("data-hesperia-resume-entry");
  const text = script.getAttribute("data-hesperia-resume-deployment");
  const src = script.getAttribute("src");
  let value: unknown;

  try {
    value = text === null ? undefined : parseJSON(text);
  } catch {
    throw new RenderFault(
      "resume-deployment",
      "The resume entry deployment record is invalid JSON",
    );
  }

  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new RenderFault("resume-deployment", "The resume entry has no deployment record");

  const fields = Object.keys(value);
  const expected = [
    "version",
    "responseIdentity",
    "mountPath",
    "generatedAssets",
    "closureBindings",
  ];
  const record = value as Record<string, unknown>;
  const generatedAssets = readResolvedGeneratedAssets(record.generatedAssets);
  const closureBindings = readClosedClosureBindingsV1(record.closureBindings);

  if (
    fields.length !== expected.length ||
    fields.some((key) => !expected.includes(key)) ||
    record.version !== 2 ||
    typeof record.responseIdentity !== "string" ||
    !record.responseIdentity ||
    record.responseIdentity !== namespace ||
    typeof record.mountPath !== "string" ||
    !generatedAssets ||
    !closureBindings
  )
    throw new RenderFault(
      "resume-deployment",
      "The resume entry deployment record is incomplete or inconsistent",
    );

  const mountPath = normalizeMountPath(record.mountPath);

  if (mountPath !== record.mountPath || !isWithinMount(window.location.pathname, mountPath))
    throw new RenderFault(
      "resume-deployment",
      "The resume entry does not identify the current document mount",
    );

  if (!src || (src.startsWith("/") ? src.startsWith("//") : !/^https?:\/\//u.test(src)))
    throw new RenderFault(
      "resume-deployment",
      "The resume entry needs its selected absolute or origin-relative URL",
    );

  let actual: URL;
  let selected: URL;

  try {
    actual = new NativeURL(entryURL);
    selected = new NativeURL(src, window.location.origin);
  } catch {
    throw new RenderFault("resume-deployment", "The resume entry URL is invalid");
  }

  const expectedEntry = generatedAssetURL(window.location.origin, generatedAssets, resumeAsset);

  if (
    actual.href !== selected.href ||
    actual.href !== expectedEntry.href ||
    actual.search ||
    actual.hash ||
    script.getAttribute("crossorigin") !== generatedAssets.moduleCredentials
  )
    throw new RenderFault(
      "resume-deployment",
      "The executing resume module conflicts with its deployment binding",
    );

  return Object.freeze({
    responseIdentity: record.responseIdentity,
    mountPath,
    generatedAssets,
    closureBindings,
  });
}
